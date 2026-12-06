/**
 * Catalog writes for one ingested item: product identity resolution, offer
 * upsert, price-history append and image provenance.
 *
 * Matching is identity-first and deliberately conservative: an item joins an
 * existing product only through a global identity (GTIN, MPN, part number,
 * model). Title similarity never joins here — that is the matcher's job, and a
 * wrong match is worse than a missing one.
 */
import { createHash } from "node:crypto";
import type { CatalogDb } from "@/lib/catalog/db";
import { slugify } from "@/lib/catalog/slug";
import {
  kwd3,
  type IdentityKind,
  type ProductIdentity,
  type RawProduct,
  type WarrantyType,
} from "@/lib/retailers/types";

export interface StoreOptions {
  retailerId: string;
  runId: string;
}

export interface StoreOutcome {
  productId: string;
  offerId: string;
  productCreated: boolean;
  productMatched: boolean;
  offerCreated: boolean;
  priceChanged: boolean;
  stockChanged: boolean;
  imagesSeen: number;
}

const GLOBAL_PRIORITY: IdentityKind[] = ["gtin", "mpn", "part_number", "model"];

/** Normalize an upstream identity; returns null when the value cannot be trusted. */
export function normalizeIdentity(kind: IdentityKind, value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (kind === "gtin") {
    const digits = trimmed.replace(/[^0-9]/g, "");
    return [8, 12, 13, 14].includes(digits.length) ? digits : null;
  }
  const normalized = trimmed.toUpperCase().replace(/\s+/g, " ");
  return normalized.length > 0 && normalized.length <= 64 ? normalized : null;
}

/** Stable catalog slug: readable title plus a short hash so two same-titled products never collide. */
export function productSlug(title: string, identityKey: string): string {
  const base = slugify(title) || "product";
  const hash = createHash("sha1").update(identityKey).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

interface NormalizedIdentity {
  kind: IdentityKind;
  value: string;
  normalized: string;
  scope: "global" | "retailer";
}

function normalizeIdentities(identities: ProductIdentity[]): NormalizedIdentity[] {
  const seen = new Set<string>();
  const out: NormalizedIdentity[] = [];
  for (const identity of identities) {
    const normalized = normalizeIdentity(identity.kind, identity.value);
    if (!normalized) continue;
    const key = `${identity.scope}:${identity.kind}:${normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: identity.kind, value: identity.value.trim(), normalized, scope: identity.scope });
  }
  return out;
}

async function resolveCategory(db: CatalogDb, slug: string | undefined): Promise<string | null> {
  if (!slug) return null;
  const { rows } = await db.query<{ id: string }>("select id from categories where slug = $1", [slug]);
  return rows[0]?.id ?? null;
}

/** Find an existing product that owns one of these global identities, strongest kind first. */
async function findProductByIdentity(db: CatalogDb, identities: NormalizedIdentity[]): Promise<string | null> {
  const globals = identities.filter((identity) => identity.scope === "global");
  if (globals.length === 0) return null;
  const kinds = globals.map((identity) => identity.kind);
  const values = globals.map((identity) => identity.normalized);
  const { rows } = await db.query<{ kind: string; normalized: string; product_id: string }>(
    `select pi.kind, pi.normalized, pi.product_id
       from product_identities pi
       join unnest($1::text[], $2::text[]) as v(kind, normalized)
         on pi.kind = v.kind and pi.normalized = v.normalized
      where pi.retailer_id is null`,
    [kinds, values],
  );
  if (rows.length === 0) return null;
  const byKind = new Map(rows.map((row) => [`${row.kind}:${row.normalized}`, row.product_id]));
  for (const kind of GLOBAL_PRIORITY) {
    for (const identity of globals) {
      if (identity.kind !== kind) continue;
      const productId = byKind.get(`${kind}:${identity.normalized}`);
      if (productId) return productId;
    }
  }
  return rows[0]?.product_id ?? null;
}

/**
 * Resolve (or create) the catalog product for this item, then attach every
 * identity. Returns the product id and whether this run created it.
 */
async function resolveProduct(
  db: CatalogDb,
  retailerId: string,
  raw: RawProduct,
): Promise<{ productId: string; created: boolean; matched: boolean }> {
  const identities = normalizeIdentities(raw.identities);
  const existing = await findProductByIdentity(db, identities);
  if (existing) {
    const owner = await attachIdentities(db, existing, retailerId, identities);
    return { productId: owner, created: false, matched: true };
  }

  const identityKey =
    identities.find((identity) => identity.scope === "global" && identity.kind === "gtin")?.normalized ??
    identities.find((identity) => identity.scope === "global")?.normalized ??
    raw.externalId;
  const slug = productSlug(raw.title, `${retailerId}:${identityKey}`);
  const categoryId = await resolveCategory(db, raw.categorySlug);
  const { rows } = await db.query<{ id: string }>(
    `insert into products (slug, title_en, brand, category_id, attributes)
     values ($1, $2, $3, $4, $5::jsonb)
     on conflict (slug) do nothing
     returning id`,
    [slug, raw.title, raw.brand ?? null, categoryId, JSON.stringify(raw.attributes ?? {})],
  );
  let productId = rows[0]?.id;
  let created = true;
  if (!productId) {
    // The slug already existed (another retailer created it first): use it.
    const found = await db.query<{ id: string }>("select id from products where slug = $1", [slug]);
    productId = found.rows[0]?.id;
    created = false;
  }
  if (!productId) throw new Error(`could not create product for ${raw.externalId}`);

  const attached = await attachIdentities(db, productId, retailerId, identities);
  if (attached !== productId) {
    // A concurrent ingest claimed one of these identities: it owns the SKU, so drop our empty product.
    await db.query("delete from products where id = $1", [productId]);
    await attachIdentities(db, attached, retailerId, identities);
    return { productId: attached, created: false, matched: true };
  }
  return { productId, created, matched: false };
}

/**
 * Attach identities, adopting the owner when a global identity is already
 * claimed (a concurrent ingest got there first). Returns the product that now
 * owns the item, which may differ from the input on adoption.
 */
async function attachIdentities(
  db: CatalogDb,
  productId: string,
  retailerId: string,
  identities: NormalizedIdentity[],
): Promise<string> {
  for (const identity of identities) {
    if (identity.scope === "global") {
      const inserted = await db.query<{ product_id: string }>(
        `insert into product_identities (product_id, kind, value, normalized)
         values ($1, $2, $3, $4)
         on conflict (kind, normalized) where retailer_id is null do nothing
         returning product_id`,
        [productId, identity.kind, identity.value, identity.normalized],
      );
      if (inserted.rows.length === 0) {
        const owner = await db.query<{ product_id: string }>(
          "select product_id from product_identities where retailer_id is null and kind = $1 and normalized = $2",
          [identity.kind, identity.normalized],
        );
        const ownerId = owner.rows[0]?.product_id;
        if (ownerId && ownerId !== productId) {
          // Identity-first: the other product owns this SKU, so this item belongs to it.
          productId = ownerId;
        }
      }
    } else {
      await db.query(
        `insert into product_identities (product_id, retailer_id, kind, value, normalized)
         values ($1, $2, $3, $4, $5)
         on conflict (retailer_id, kind, normalized) where retailer_id is not null do nothing`,
        [productId, retailerId, identity.kind, identity.value, identity.normalized],
      );
    }
  }
  return productId;
}

function paymentMethods(values: string[] | undefined): string[] {
  if (!values) return [];
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return [...new Set(cleaned)].slice(0, 12);
}

const WARRANTY_TYPES = new Set<WarrantyType>(["official", "international", "grey_import", "unknown"]);

/**
 * Store one ingested item: resolve the product, upsert its offer, append a
 * price observation when the price or stock changed, and record the source
 * payload and images. Runs in one transaction.
 */
export async function storeRawProduct(
  db: CatalogDb,
  options: StoreOptions,
  raw: RawProduct,
): Promise<StoreOutcome> {
  const price = kwd3(raw.priceKwd);
  const wasPrice = raw.wasPriceKwd ? kwd3(raw.wasPriceKwd) : null;
  const wasPriceValid = wasPrice != null && Number(wasPrice) > Number(price) ? wasPrice : null;
  const deliveryFee = raw.deliveryFeeKwd ? kwd3(raw.deliveryFeeKwd) : null;
  const warranty: WarrantyType =
    raw.warrantyType && WARRANTY_TYPES.has(raw.warrantyType) ? raw.warrantyType : "unknown";
  const observedAt = raw.fetchedAt.toISOString();

  return db.transaction(async (tx) => {
    const { productId, created, matched } = await resolveProduct(tx, options.retailerId, raw);

    const existing = await tx.query<{
      id: string;
      product_id: string;
      price_kwd: string;
      was_price_kwd: string | null;
      in_stock: boolean;
    }>(
      `select id, product_id, price_kwd::text, was_price_kwd::text, in_stock
         from offers where retailer_id = $1 and external_id = $2`,
      [options.retailerId, raw.externalId],
    );
    const prior = existing.rows[0];
    const priceChanged = prior ? prior.price_kwd !== price : true;
    const stockChanged = prior ? prior.in_stock !== raw.inStock : true;

    let offerId: string;
    let offerCreated = false;
    if (prior) {
      offerId = prior.id;
      await tx.query(
        `update offers
            set product_id = $2, source_url = $3, price_kwd = $4, was_price_kwd = $5,
                in_stock = $6, delivery_fee_kwd = $7, delivery_eta = $8,
                payment_methods = $9, warranty_type = $10, fetched_at = $11,
                run_id = $12, last_seen_at = now(), updated_at = now()
          where id = $1`,
        [
          offerId,
          productId,
          raw.sourceUrl,
          price,
          wasPriceValid,
          raw.inStock,
          deliveryFee,
          raw.deliveryEta ?? null,
          paymentMethods(raw.paymentMethods),
          warranty,
          observedAt,
          options.runId,
        ],
      );
    } else {
      const inserted = await tx.query<{ id: string }>(
        `insert into offers
           (retailer_id, product_id, external_id, source_url, price_kwd, was_price_kwd,
            in_stock, delivery_fee_kwd, delivery_eta, payment_methods, warranty_type,
            fetched_at, run_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         returning id`,
        [
          options.retailerId,
          productId,
          raw.externalId,
          raw.sourceUrl,
          price,
          wasPriceValid,
          raw.inStock,
          deliveryFee,
          raw.deliveryEta ?? null,
          paymentMethods(raw.paymentMethods),
          warranty,
          observedAt,
          options.runId,
        ],
      );
      offerId = inserted.rows[0].id;
      offerCreated = true;
    }

    if (offerCreated || priceChanged || stockChanged) {
      await tx.query(
        `insert into price_history
           (offer_id, product_id, retailer_id, price_kwd, was_price_kwd, in_stock, observed_at, run_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (offer_id, observed_at) do nothing`,
        [offerId, productId, options.retailerId, price, wasPriceValid, raw.inStock, observedAt, options.runId],
      );
      await tx.query(
        `insert into raw_offers (retailer_id, run_id, external_id, source_url, payload, fetched_at)
         values ($1, $2, $3, $4, $5::jsonb, $6)`,
        [options.retailerId, options.runId, raw.externalId, raw.sourceUrl, JSON.stringify(raw), observedAt],
      );
    }

    for (const [position, url] of raw.imageUrls.entries()) {
      await tx.query(
        `insert into images (product_id, retailer_id, source_url, position)
         values ($1, $2, $3, $4)
         on conflict (product_id, source_url) do update
           set retailer_id = excluded.retailer_id, position = excluded.position`,
        [productId, options.retailerId, url, position],
      );
    }

    return {
      productId,
      offerId,
      productCreated: created,
      productMatched: matched,
      offerCreated,
      priceChanged: !offerCreated && priceChanged,
      stockChanged: !offerCreated && stockChanged,
      imagesSeen: raw.imageUrls.length,
    };
  });
}

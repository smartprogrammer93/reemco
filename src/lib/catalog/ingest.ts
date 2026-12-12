/**
 * Catalog writes for one ingested item: product resolution, offer upsert,
 * price-history append and image provenance.
 *
 * Resolution is Matcher v2 (`src/lib/match/resolve.ts`): stored identities
 * first, then normalized attributes through the category and price guards,
 * LLM adjudication for ambiguous pairs and a review queue for the joins it
 * cannot prove. A wrong match is worse than a missing one.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { assessProductPrice, queuePriceOutlierReview } from "@/lib/catalog/price-guard";
import { enrichCreatedProduct, gtinOf, type RetailerContext } from "@/lib/enrich/store";
import { sourcePathOf } from "@/lib/enrich/source-map";
import type { Adjudicator } from "@/lib/match/adjudicate";
import { axesOf } from "@/lib/match/attributes";
import { resolveCatalogProduct, type ResolveVia } from "@/lib/match/resolve";
import { refreshProductStats } from "@/lib/catalog/product-stats";
import { markSuspectOffers } from "@/lib/catalog/suspect";
import { variantMatchTitle, variantUnconfirmedOf } from "@/lib/retailers/variants";
import {
  kwd3,
  type RawProduct,
  type WarrantyType,
} from "@/lib/retailers/types";

export { normalizeIdentity } from "@/lib/match/identity";
export { productSlug } from "@/lib/catalog/slug";

export interface StoreOptions {
  retailerId: string;
  runId: string;
  /** The retailer's slug and display name; the enrichment rules map its own
   *  category tree and reject a seller name used as a brand. */
  retailer?: RetailerContext;
  /** Injectable for tests; the worker leaves it unset so the env-configured
   *  local model is used when one is available. */
  adjudicator?: Adjudicator | null;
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
  /** How the product was resolved; recorded by the worker for the run log. */
  resolvedVia?: ResolveVia;
  reviewQueued?: boolean;
}

function paymentMethods(values: string[] | undefined): string[] {
  if (!values) return [];
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return [...new Set(cleaned)].slice(0, 12);
}

const WARRANTY_TYPES = new Set<WarrantyType>(["official", "international", "grey_import", "unknown"]);

/** The catalog's price column is numeric(12,3), so this is its ceiling. */
export const MAX_PRICE_KWD = 999_999_999.999;

/**
 * Clamp a KWD amount the catalog cannot store. Wibi publishes a 12-digit
 * compare-at amount on its call-for-price workstations; storing it overflowed
 * numeric(12,3) and failed the whole delta. The true amount stays in the raw
 * payload, and an over-limit observation is withheld, never published.
 */
export function storableKwd(value: string): { value: string; overflow: boolean } {
  const amount = Number(value);
  if (Number.isFinite(amount) && amount > MAX_PRICE_KWD) {
    return { value: "999999999.999", overflow: true };
  }
  return { value, overflow: false };
}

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
  const rawPrice = storableKwd(kwd3(raw.priceKwd));
  const price = rawPrice.value;
  const rawWasPrice = raw.wasPriceKwd ? storableKwd(kwd3(raw.wasPriceKwd)) : null;
  const wasPrice = rawWasPrice && !rawWasPrice.overflow ? rawWasPrice.value : null;
  const wasPriceValid = wasPrice != null && Number(wasPrice) > Number(price) ? wasPrice : null;
  const deliveryFee = raw.deliveryFeeKwd ? kwd3(raw.deliveryFeeKwd) : null;
  const warranty: WarrantyType =
    raw.warrantyType && WARRANTY_TYPES.has(raw.warrantyType) ? raw.warrantyType : "unknown";
  const observedAt = raw.fetchedAt.toISOString();
  const axes = JSON.stringify(axesOf(variantMatchTitle(raw), raw.brand));
  const variantUnconfirmed = variantUnconfirmedOf(raw);

  return db.transaction(async (tx) => {
    const resolved = await resolveCatalogProduct(
      tx,
      { retailerId: options.retailerId, runId: options.runId, adjudicator: options.adjudicator },
      raw,
    );
    let productId = resolved.productId;
    const created = resolved.created;
    const matched = resolved.matched;

    // A new product gets its category, accessory flag, brand and shopper title
    // here, from the source's own tree and the item's title. Products that
    // already existed keep their decision; a rules revision re-runs them
    // through the worker's backfill, not through an ingest write.
    if (created) {
      await enrichCreatedProduct(tx, productId, {
        title: raw.title,
        brandField: raw.brand,
        gtin: gtinOf(raw.identities),
        sourceCategory: sourcePathOf({ categorySlug: raw.categorySlug, attributes: raw.attributes }),
        retailer: options.retailer ?? null,
      });
    }

    const existing = await tx.query<{
      id: string;
      product_id: string;
      price_kwd: string;
      was_price_kwd: string | null;
      in_stock: boolean;
      stock_unknown: boolean;
      price_available: boolean;
      price_reviewed_at: Date | string | null;
    }>(
      `select id, product_id, price_kwd::text, was_price_kwd::text, in_stock, stock_unknown,
              price_available, price_reviewed_at
         from offers where retailer_id = $1 and external_id = $2`,
      [options.retailerId, raw.externalId],
    );
    const prior = existing.rows[0];

    // An unknown stock observation (a listing card with no availability state)
    // must never erase a state a refresh already read. The offer keeps the
    // known state and the new price; only an offer that has never had a signal
    // stays unknown.
    const observedStockUnknown = raw.stockUnknown === true;
    const keepKnownStock = observedStockUnknown && prior != null && !prior.stock_unknown;
    const stockUnknown = keepKnownStock ? false : observedStockUnknown;
    const inStock = keepKnownStock ? prior.in_stock : raw.inStock;

    // REEA-1846 — a placeholder amount is stored, but never published. When
    // the store did not declare a sentinel, the catalog's own other-store and
    // category evidence decides whether the amount is plausible. A price a
    // human already confirmed at this same amount is not re-flagged.
    let priceAvailable = raw.priceAvailable !== false && !rawPrice.overflow;
    let priceNote: string | null = priceAvailable ? null : (raw.priceNote ?? "placeholder");
    let reviewQueued = resolved.reviewQueued === true;
    const priorReviewed = prior?.price_reviewed_at != null && prior.price_kwd === price;
    if (priceAvailable && !priorReviewed) {
      const verdict = await assessProductPrice(tx, {
        productId,
        retailerId: options.retailerId,
        priceKwd: price,
      });
      if (!verdict.available) {
        priceAvailable = false;
        priceNote = verdict.note;
        reviewQueued =
          (await queuePriceOutlierReview(tx, {
            productId,
            retailerId: options.retailerId,
            runId: options.runId,
            title: raw.title,
            verdict,
          })) || reviewQueued;
      }
    }

    const priceChanged = prior ? prior.price_kwd !== price : true;
    const stockChanged = prior ? prior.in_stock !== inStock : true;
    const stockUnknownChanged = prior ? prior.stock_unknown !== stockUnknown : true;
    const availabilityChanged = prior ? prior.price_available !== priceAvailable : true;

    // Serialise with the twin-merge repair: it locks both product rows in its
    // transaction, so this lock either precedes the merge (its offer is then
    // moved) or follows it (the status re-check below catches the archive).
    await tx.query("select id from products where id = $1 for update", [productId]);

    let offerId: string;
    let offerCreated = false;
    if (prior) {
      offerId = prior.id;
      await tx.query(
        `update offers
            set product_id = $2, source_url = $3, price_kwd = $4, was_price_kwd = $5,
                in_stock = $6, stock_unknown = $7, delivery_fee_kwd = $8, delivery_eta = $9,
                payment_methods = $10, warranty_type = $11, fetched_at = $12,
                run_id = $13, axes = $14::jsonb, price_available = $15, price_note = $16,
                variant_unconfirmed = $17, last_seen_at = now(), updated_at = now()
          where id = $1`,
        [
          offerId,
          productId,
          raw.sourceUrl,
          price,
          wasPriceValid,
          inStock,
          stockUnknown,
          deliveryFee,
          raw.deliveryEta ?? null,
          paymentMethods(raw.paymentMethods),
          warranty,
          observedAt,
          options.runId,
          axes,
          priceAvailable,
          priceNote,
          variantUnconfirmed,
        ],
      );
    } else {
      const inserted = await tx.query<{ id: string }>(
        `insert into offers
           (retailer_id, product_id, external_id, source_url, price_kwd, was_price_kwd,
            in_stock, stock_unknown, delivery_fee_kwd, delivery_eta, payment_methods, warranty_type,
            fetched_at, run_id, axes, price_available, price_note, variant_unconfirmed)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, $17, $18)
         returning id`,
        [
          options.retailerId,
          productId,
          raw.externalId,
          raw.sourceUrl,
          price,
          wasPriceValid,
          inStock,
          stockUnknown,
          deliveryFee,
          raw.deliveryEta ?? null,
          paymentMethods(raw.paymentMethods),
          warranty,
          observedAt,
          options.runId,
          axes,
          priceAvailable,
          priceNote,
          variantUnconfirmed,
        ],
      );
      offerId = inserted.rows[0].id;
      offerCreated = true;
    }

    // A concurrent repair may have archived the row between resolve and this
    // write. Re-check after the write and, when it did, resolve again against
    // the live catalog (which now holds the surviving owner) and move the
    // offer there, so it is never stranded on an archived product.
    const stillActive = await tx.query<{ status: string }>(
      "select status from products where id = $1",
      [productId],
    );
    if (stillActive.rows[0]?.status !== "active") {
      const again = await resolveCatalogProduct(
        tx,
        { retailerId: options.retailerId, runId: options.runId, adjudicator: options.adjudicator },
        raw,
      );
      if (again.productId !== productId) {
        productId = again.productId;
        await tx.query("update offers set product_id = $1, updated_at = now() where id = $2", [
          productId,
          offerId,
        ]);
      }
    }

    // A placeholder observation is not a price point: it is stored on the
    // offer, but price history only receives buyable amounts.
    if (
      priceAvailable &&
      (offerCreated || priceChanged || stockChanged || availabilityChanged)
    ) {
      await tx.query(
        `insert into price_history
           (offer_id, product_id, retailer_id, price_kwd, was_price_kwd, in_stock, observed_at, run_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (offer_id, observed_at) do nothing`,
        [offerId, productId, options.retailerId, price, wasPriceValid, inStock, observedAt, options.runId],
      );
    }
    if (offerCreated || priceChanged || stockChanged || stockUnknownChanged || availabilityChanged) {
      await tx.query(
        `insert into raw_offers (retailer_id, run_id, external_id, source_url, payload, fetched_at)
         values ($1, $2, $3, $4, $5::jsonb, $6)`,
        [options.retailerId, options.runId, raw.externalId, raw.sourceUrl, JSON.stringify(raw), observedAt],
      );
    }

    // One row per retailer's own photo URL: `on conflict do nothing` keeps the
    // upsert idempotent under both the old (product_id, source_url) key and the
    // per-retailer key, so a deploy never has to wait for the other build.
    for (const [position, url] of raw.imageUrls.entries()) {
      await tx.query(
        `insert into images (product_id, retailer_id, source_url, position)
         values ($1, $2, $3, $4)
         on conflict do nothing`,
        [productId, options.retailerId, url, position],
      );
    }

    // The shopper surfaces rank by store coverage and lowest fresh price; keep
    // the derived aggregate in the same transaction as the offer it describes.
    // REEA-1891 — a merge moves the offer to a new product; the product it
    // left keeps a stale store_count/lowest_total and a home card with no
    // offer behind it. Refresh both, and the empty one's row is dropped.
    // The best-price guard reads the same rows; score it before the stats so
    // the aggregate cannot count an offer the guard will reject.
    await markSuspectOffers(
      tx,
      prior && prior.product_id !== productId ? [productId, prior.product_id] : [productId],
    );
    await refreshProductStats(
      tx,
      prior && prior.product_id !== productId ? [productId, prior.product_id] : [productId],
    );

    return {
      productId,
      offerId,
      productCreated: created,
      productMatched: matched,
      offerCreated,
      priceChanged: !offerCreated && priceChanged,
      stockChanged: !offerCreated && stockChanged,
      imagesSeen: raw.imageUrls.length,
      resolvedVia: resolved.via,
      reviewQueued,
    };
  });
}

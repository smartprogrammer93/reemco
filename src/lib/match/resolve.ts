/**
 * Matcher v2 — catalog resolution (Recovery Plan §3.3 items 1-6).
 *
 * One ingested item resolves to one catalog product, in this order:
 *
 *  1. stored identities (GTIN/EAN/UPC, MPN, model number, part number) — a
 *     shared global identity IS the product, no title similarity involved;
 *  2. a decided title alias (`aliases`), so a spelling is decided once;
 *  3. normalized attributes: brand + model family + storage + colour + region
 *     + condition, through the category guard (a seasoning packet never joins
 *     an air fryer) and the price-sanity guard (an offer far below the card
 *     median is reviewed, never treated as the product's price);
 *  4. LLM adjudication for ambiguous pairs, cached in `aliases`;
 *  5. a review-queue row when the matcher cannot prove the join.
 *
 * A variant (same family, different storage/colour/capacity) keeps its own
 * product row and is linked to the family head through `products.family_id`,
 * so one card can offer a selector instead of six near-identical cards.
 *
 * Everything runs in the ingest worker's transaction — never from a page
 * request — and reads only the catalog's own stored titles/identities.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { productSlug } from "@/lib/catalog/slug";
import {
  canonicalFields,
  isKnownBrand,
  mergeCompatible,
} from "@/lib/collect/canonical-product";
import { PRICE_PLAUSIBILITY_RATIO } from "@/lib/collect/price-plausibility";
import { medianOf } from "@/lib/collect/price-sanity";
import type { RawProduct } from "@/lib/retailers/types";
import {
  createLocalAdjudicator,
  pairCacheKey,
  type Adjudicator,
} from "./adjudicate";
import {
  identityScore,
  isVariantOf,
  matchAttributes,
  sameCategory,
  type MatchAttributes,
} from "./attributes";
import { extractIdentities, type MatchIdentity } from "./identity";
import { matchableTitle, titleAliasKey } from "./normalize";
import { enqueueReview } from "./review";

export interface ResolveOptions {
  retailerId: string;
  runId: string;
  /** Injectable for tests; defaults to the env-configured local model. */
  adjudicator?: Adjudicator | null;
}

export type ResolveVia = "identity" | "alias" | "attributes" | "llm" | "created";

export interface ResolveOutcome {
  productId: string;
  created: boolean;
  matched: boolean;
  via: ResolveVia;
  reviewQueued: boolean;
  familyId: string | null;
}

const GLOBAL_PRIORITY = ["gtin", "mpn", "part_number", "model"];

/** Find an existing product that owns one of these global identities, strongest kind first. */
async function findProductByIdentity(
  db: CatalogDb,
  identities: MatchIdentity[],
): Promise<string | null> {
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
 * Attach identities, adopting the owner when a global identity is already
 * claimed (a concurrent ingest got there first). Returns the product that now
 * owns the item, which may differ from the input on adoption.
 */
async function attachIdentities(
  db: CatalogDb,
  productId: string,
  retailerId: string,
  identities: MatchIdentity[],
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

async function resolveCategory(db: CatalogDb, slug: string | undefined): Promise<string | null> {
  if (!slug) return null;
  const { rows } = await db.query<{ id: string }>("select id from categories where slug = $1", [slug]);
  return rows[0]?.id ?? null;
}

async function findProductByAlias(db: CatalogDb, title: string): Promise<string | null> {
  const { rows } = await db.query<{ product_id: string }>(
    `select a.product_id from aliases a
       join products p on p.id = a.product_id and p.status = 'active'
      where a.kind = 'title' and a.normalized = $1
      limit 1`,
    [titleAliasKey(title)],
  );
  return rows[0]?.product_id ?? null;
}

async function findPairDecision(
  db: CatalogDb,
  title: string,
  candidateTitle: string,
): Promise<string | null> {
  const { rows } = await db.query<{ product_id: string }>(
    `select a.product_id from aliases a
       join products p on p.id = a.product_id and p.status = 'active'
      where a.kind = 'llm' and a.normalized = $1
      limit 1`,
    [pairCacheKey(title, candidateTitle)],
  );
  return rows[0]?.product_id ?? null;
}

async function writeAlias(
  db: CatalogDb,
  kind: "title" | "llm",
  alias: string,
  normalized: string,
  productId: string,
  confidence: number,
  decidedBy: "matcher" | "llm",
): Promise<void> {
  await db.query(
    `insert into aliases (kind, alias, normalized, product_id, confidence, decided_by)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (kind, normalized) do update
       set product_id = excluded.product_id,
           confidence = excluded.confidence,
           decided_by = excluded.decided_by
      where coalesce(aliases.confidence, 0) < excluded.confidence`,
    [kind, alias.slice(0, 900), normalized.slice(0, 900), productId, confidence, decidedBy],
  );
}

interface GlobalIdentityRow {
  product_id: string;
  kind: string;
  normalized: string;
}

/** The catalog-wide identities already stored for these products. */
async function globalIdentitiesOf(
  db: CatalogDb,
  productIds: string[],
): Promise<Map<string, GlobalIdentityRow[]>> {
  const map = new Map<string, GlobalIdentityRow[]>();
  if (productIds.length === 0) return map;
  const { rows } = await db.query<GlobalIdentityRow>(
    `select product_id, kind, normalized from product_identities
      where retailer_id is null and product_id = any($1::uuid[])`,
    [productIds],
  );
  for (const row of rows) {
    const list = map.get(row.product_id) ?? [];
    list.push(row);
    map.set(row.product_id, list);
  }
  return map;
}

/** Identity kinds where a disagreement is decisive: two different barcodes,
 *  MPNs or part numbers are two products, no matter how close the titles are.
 *  A title-derived model code is NOT decisive on its own — the tuple already
 *  compares it, and a family code can legitimately repeat. */
const CONFLICT_KINDS = ["gtin", "mpn", "part_number"] as const;

/** True when the item states an identity that disagrees with the product's. */
export function identityConflict(
  incoming: MatchIdentity[],
  existing: { kind: string; normalized: string }[],
): boolean {
  for (const kind of CONFLICT_KINDS) {
    const inValues = incoming
      .filter((identity) => identity.scope === "global" && identity.kind === kind)
      .map((identity) => identity.normalized);
    if (inValues.length === 0) continue;
    const exValues = existing.filter((row) => row.kind === kind).map((row) => row.normalized);
    if (exValues.length === 0) continue;
    if (!inValues.some((value) => exValues.includes(value))) return true;
  }
  return false;
}


interface CandidateRow {
  id: string;
  title_en: string;
  family_id: string | null;
}

async function candidateRows(
  db: CatalogDb,
  attrs: MatchAttributes,
  categoryId: string | null,
  brand: string,
): Promise<CandidateRow[]> {
  if (categoryId) {
    const { rows } = await db.query<CandidateRow>(
      `select id, title_en, family_id from products
        where status = 'active' and category_id = $1
        order by popularity desc limit 80`,
      [categoryId],
    );
    return rows;
  }
  if (brand) {
    const { rows } = await db.query<CandidateRow>(
      `select id, title_en, family_id from products
        where status = 'active' and lower(brand) = lower($1)
        order by popularity desc limit 80`,
      [brand],
    );
    return rows;
  }
  const line = attrs.fields.modelLine.split(" ");
  const head = (line.find((token) => token.length >= 4) ?? "")
    .replace(/\d+$/, "")
    .trim();
  if (head.length < 3) return [];
  const { rows } = await db.query<CandidateRow>(
    `select id, title_en, family_id from products
      where status = 'active' and title_en ilike '%' || $1 || '%'
      order by popularity desc limit 80`,
    [head],
  );
  return rows;
}

/** The offer price vs the card median: >60% below the median is a review. */
async function priceOutlier(
  db: CatalogDb,
  productId: string,
  priceKwd: string,
): Promise<{ median: number; ratio: number } | null> {
  const { rows } = await db.query<{ price_kwd: string }>(
    `select price_kwd::text from offers
      where product_id = $1 and in_stock and fetched_at > now() - interval '48 hours'`,
    [productId],
  );
  const prices = rows.map((row) => Number(row.price_kwd)).filter((price) => price > 0);
  if (prices.length === 0) return null;
  const median = medianOf(prices);
  if (median <= 0) return null;
  const ratio = Number(priceKwd) / median;
  return ratio < PRICE_PLAUSIBILITY_RATIO ? { median, ratio } : null;
}

/**
 * A price that is far below the card median is reviewed on every join path —
 * an identity join included: the SKU may be right and the price wrong, and
 * "best price" must never publish it without a human seeing it.
 */
async function reviewPriceOutlier(
  db: CatalogDb,
  options: ResolveOptions,
  raw: RawProduct,
  productId: string,
  candidateTitle: string | null,
): Promise<boolean> {
  const outlier = await priceOutlier(db, productId, raw.priceKwd);
  if (!outlier) return false;
  await enqueueReview(db, {
    kind: "price_outlier",
    productId,
    retailerId: options.retailerId,
    runId: options.runId,
    title: raw.title,
    candidateTitle,
    confidence: null,
    reason: `offer ${(outlier.ratio * 100).toFixed(0)}% of the card median (KD ${outlier.median.toFixed(3)})`,
    evidence: { priceKwd: raw.priceKwd, medianKwd: outlier.median.toFixed(3), ratio: outlier.ratio },
  });
  return true;
}

function joinConfidence(a: MatchAttributes, b: MatchAttributes): number {
  if (a.fields.modelNumber !== "" && a.fields.modelNumber === b.fields.modelNumber) return 0.95;
  if (a.fields.modelLine !== "" && a.fields.modelLine === b.fields.modelLine) return 0.9;
  if (a.fields.modelLine !== "" && b.fields.modelLine !== "") return 0.85;
  return 0.7;
}

async function createProduct(
  db: CatalogDb,
  retailerId: string,
  raw: RawProduct,
  categoryId: string | null,
  familyId: string | null,
): Promise<string> {
  const identityKey = raw.externalId;
  const slug = productSlug(raw.title, `${retailerId}:${identityKey}`);
  const { rows } = await db.query<{ id: string }>(
    `insert into products (slug, title_en, title_ar, brand, category_id, attributes, family_id)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7)
     on conflict (slug) do nothing
     returning id`,
    [
      slug,
      raw.title,
      raw.titleAr?.trim() || null,
      raw.brand ?? null,
      categoryId,
      JSON.stringify(raw.attributes ?? {}),
      familyId,
    ],
  );
  let productId = rows[0]?.id;
  if (!productId) {
    const found = await db.query<{ id: string }>("select id from products where slug = $1", [slug]);
    productId = found.rows[0]?.id;
  }
  if (!productId) throw new Error(`could not create product for ${raw.externalId}`);
  return productId;
}

/**
 * Create the product and attach its identities. When a global identity is
 * already claimed, the other product owns the SKU: this empty row is dropped
 * and the item resolves to the owner (identity-first, concurrent-safe).
 */
async function createAndAttach(
  db: CatalogDb,
  options: ResolveOptions,
  raw: RawProduct,
  categoryId: string | null,
  familyId: string | null,
  identities: MatchIdentity[],
): Promise<{ productId: string; created: boolean; matched: boolean }> {
  const productId = await createProduct(db, options.retailerId, raw, categoryId, familyId);
  const owner = await attachIdentities(db, productId, options.retailerId, identities);
  if (owner !== productId) {
    await db.query("delete from products where id = $1", [productId]);
    return { productId: owner, created: false, matched: true };
  }
  return { productId, created: true, matched: false };
}

/**
 * Resolve one ingested item to its catalog product. Returns the product id and
 * how it was decided; every undecidable join is queued for review.
 */
export async function resolveCatalogProduct(
  db: CatalogDb,
  options: ResolveOptions,
  raw: RawProduct,
): Promise<ResolveOutcome> {
  const adjudicator = options.adjudicator === undefined ? createLocalAdjudicator() : options.adjudicator;
  const identities = extractIdentities(raw);
  const attrs = matchAttributes(raw.title);
  const categoryId = await resolveCategory(db, raw.categorySlug);

  // 1. Identity first: a stored global identity IS the product.
  const byIdentity = await findProductByIdentity(db, identities);
  if (byIdentity) {
    const owner = await attachIdentities(db, byIdentity, options.retailerId, identities);
    await writeAlias(db, "title", raw.title, titleAliasKey(raw.title), owner, 0.99, "matcher");
    const reviewQueued = await reviewPriceOutlier(db, options, raw, owner, null);
    return { productId: owner, created: false, matched: true, via: "identity", reviewQueued, familyId: null };
  }

  // 2. A title spelling already decided — unless this item states a different
  //    global identity (a variant with its own barcode/MPN is not the spelling
  //    the alias was decided for).
  const byAlias = await findProductByAlias(db, raw.title);
  if (byAlias) {
    const aliasIdentities = await globalIdentitiesOf(db, [byAlias]);
    if (!identityConflict(identities, aliasIdentities.get(byAlias) ?? [])) {
      const owner = await attachIdentities(db, byAlias, options.retailerId, identities);
      const reviewQueued = await reviewPriceOutlier(db, options, raw, owner, null);
      return { productId: owner, created: false, matched: true, via: "alias", reviewQueued, familyId: null };
    }
  }

  // 3. Attributes, through the category guard and the identity-conflict guard.
  const rows = await candidateRows(db, attrs, categoryId, attrs.fields.brand || raw.brand || "");
  const storedIdentities = await globalIdentitiesOf(
    db,
    rows.map((row) => row.id),
  );
  const mergeCandidates: { row: CandidateRow; attrs: MatchAttributes; score: number }[] = [];
  const familyCandidates: { row: CandidateRow; attrs: MatchAttributes; score: number }[] = [];
  const conflictCandidates: { row: CandidateRow; attrs: MatchAttributes; score: number }[] = [];
  for (const row of rows) {
    if (identityConflict(identities, storedIdentities.get(row.id) ?? [])) {
      // Two different barcodes/MPNs/part numbers: never one product.
      conflictCandidates.push({ row, attrs: matchAttributes(row.title_en), score: 0 });
      continue;
    }
    if (row.title_en.trim().toLowerCase() === raw.title.trim().toLowerCase()) {
      mergeCandidates.push({ row, attrs, score: 99 });
      continue;
    }
    if (!sameCategory(raw.title, row.title_en)) continue;
    const candidateAttrs = matchAttributes(row.title_en);
    if (mergeCompatible(attrs.fields, candidateAttrs.fields)) {
      mergeCandidates.push({ row, attrs: candidateAttrs, score: identityScore(attrs, candidateAttrs) });
    } else if (isVariantOf(attrs, candidateAttrs)) {
      familyCandidates.push({ row, attrs: candidateAttrs, score: identityScore(attrs, candidateAttrs) });
    }
  }
  mergeCandidates.sort((a, b) => b.score - a.score);
  familyCandidates.sort((a, b) => b.score - a.score);

  const finishJoin = async (
    candidate: { row: CandidateRow; attrs: MatchAttributes },
    via: ResolveVia,
    confidence: number,
    familyId: string | null,
  ): Promise<ResolveOutcome> => {
    const owner = await attachIdentities(db, candidate.row.id, options.retailerId, identities);
    await writeAlias(db, "title", raw.title, titleAliasKey(raw.title), owner, confidence, "matcher");
    let reviewQueued = false;
    if (confidence < 0.8) {
      await enqueueReview(db, {
        kind: "join",
        productId: owner,
        candidateProductId: candidate.row.id,
        retailerId: options.retailerId,
        runId: options.runId,
        title: raw.title,
        candidateTitle: candidate.row.title_en,
        confidence,
        reason: "attribute-only join with no exact model line",
        evidence: { fields: attrs.fields, candidateFields: candidate.attrs.fields },
      });
      reviewQueued = true;
    }
    const outlierQueued = await reviewPriceOutlier(db, options, raw, owner, candidate.row.title_en);
    return {
      productId: owner,
      created: false,
      matched: true,
      via,
      reviewQueued: reviewQueued || outlierQueued,
      familyId,
    };
  };

  // 4. LLM adjudication only when the attribute gate cannot decide alone.
  if (mergeCandidates.length > 0) {
    const best = mergeCandidates[0];
    if (best.score >= 99 || mergeCandidates.length === 1) {
      return finishJoin(best, "attributes", joinConfidence(attrs, best.attrs), null);
    }
    // Several products would fold: ask the model, or queue the pair.
    if (adjudicator) {
      for (const candidate of mergeCandidates.slice(0, 3)) {
        const cached = await findPairDecision(db, raw.title, candidate.row.title_en);
        const result = cached
          ? { decision: "same_product" as const, confidence: 0.9, reason: "cached adjudication" }
          : await adjudicator.decide({
              aTitle: raw.title,
              bTitle: candidate.row.title_en,
              aAttributes: { ...attrs.fields },
              bAttributes: { ...candidate.attrs.fields },
              category: raw.categorySlug ?? attrs.deviceCategory,
            });
        if (!result) continue;
        if (result.decision === "same_product" && result.confidence >= 0.6) {
          const outcome = await finishJoin(candidate, "llm", result.confidence, null);
          await writeAlias(
            db, "llm", pairCacheKey(raw.title, candidate.row.title_en),
            pairCacheKey(raw.title, candidate.row.title_en), outcome.productId, result.confidence, "llm",
          );
          return outcome;
        }
        if (result.decision === "variant_of" && result.confidence >= 0.6) {
          const familyId = candidate.row.family_id ?? candidate.row.id;
          const created = await createAndAttach(db, options, raw, categoryId, familyId, identities);
          await writeAlias(db, "title", raw.title, titleAliasKey(raw.title), created.productId, result.confidence, "llm");
          return {
            productId: created.productId,
            created: created.created,
            matched: created.matched,
            via: "llm",
            reviewQueued: false,
            familyId,
          };
        }
      }
    }
    // No model, or the model refused every candidate: keep the new product and
    // let a human decide the pair.
    const created = await createAndAttach(db, options, raw, categoryId, null, identities);
    const productId = created.productId;
    await writeAlias(db, "title", raw.title, titleAliasKey(raw.title), productId, 0.6, "matcher");
    await enqueueReview(db, {
      kind: "conflict",
      productId,
      candidateProductId: mergeCandidates[0].row.id,
      retailerId: options.retailerId,
      runId: options.runId,
      title: raw.title,
      candidateTitle: mergeCandidates[0].row.title_en,
      confidence: null,
      reason: adjudicator
        ? "adjudication did not accept any candidate"
        : "several candidates would fold; no adjudicator configured",
      evidence: { candidates: mergeCandidates.slice(0, 5).map((candidate) => candidate.row.title_en) },
    });
    return { productId, created: created.created, matched: created.matched, via: "created", reviewQueued: true, familyId: null };
  }

  // 5. No merge: a variant joins the family, otherwise a new product. A
  //    conflicting stored identity is a decision for a human.
  const queueConflict = async (productId: string, reason: string): Promise<boolean> => {
    const other = conflictCandidates[0];
    if (!other) return false;
    await enqueueReview(db, {
      kind: "conflict",
      productId,
      candidateProductId: other.row.id,
      retailerId: options.retailerId,
      runId: options.runId,
      title: raw.title,
      candidateTitle: other.row.title_en,
      confidence: null,
      reason,
      evidence: {
        incomingIdentities: identities.filter((identity) => identity.scope === "global"),
        candidateIdentities: storedIdentities.get(other.row.id) ?? [],
        candidateTitle: other.row.title_en,
      },
    });
    return true;
  };

  if (familyCandidates.length > 0) {
    const family = familyCandidates[0];
    const familyId = family.row.family_id ?? family.row.id;
    const created = await createAndAttach(db, options, raw, categoryId, familyId, identities);
    await writeAlias(db, "title", raw.title, titleAliasKey(raw.title), created.productId, 0.85, "matcher");
    const reviewQueued = await queueConflict(created.productId, "variant family shares no global identity");
    return { productId: created.productId, created: created.created, matched: created.matched, via: "attributes", reviewQueued, familyId };
  }

  const created = await createAndAttach(db, options, raw, categoryId, null, identities);
  const productId = created.productId;
  await writeAlias(db, "title", raw.title, titleAliasKey(raw.title), productId, 0.9, "matcher");
  let reviewQueued = await queueConflict(productId, "stored identity disagrees with this listing");
  const brandName = raw.brand ? matchableTitle(raw.brand) : "";
  if (brandName && attrs.deviceCategory !== null && !isKnownBrand(brandName)) {
    await enqueueReview(db, {
      kind: "new_brand",
      productId,
      retailerId: options.retailerId,
      runId: options.runId,
      title: raw.title,
      confidence: null,
      reason: `new device brand not in the matching vocabulary: ${raw.brand}`,
      evidence: { brand: raw.brand, normalizedBrand: brandName, deviceCategory: attrs.deviceCategory },
    });
    reviewQueued = true;
  }
  return { productId, created: created.created, matched: created.matched, via: "created", reviewQueued, familyId: null };
}

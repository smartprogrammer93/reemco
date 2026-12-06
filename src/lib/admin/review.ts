/**
 * The match review queue behind `/admin/match` (plan §3.3 items 4 and 6).
 *
 * The queue is derived from catalog state on read, never from a stored queue
 * table that can go stale:
 *
 *  - low-confidence joins: products the matcher left in `status = 'review'`;
 *  - price outliers: an offer priced more than 60% below its product's median
 *    (the §3.3.4 price-sanity guard), in stock and fetched within 48 hours;
 *  - newly seen brands: brands whose first product appeared in the last 14 days.
 *
 * `match_review_decisions` records a human decision once so an item is never
 * asked twice. Approving or rejecting a flagged product also moves its status,
 * which is what the shopper surfaces read.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { productSlug } from "@/lib/catalog/ingest";

export const OUTLIER_RATIO = 0.4;
export const NEW_BRAND_WINDOW_DAYS = 14;
export const REVIEW_LIMIT = 50;

export type ReviewKind = "low_confidence" | "price_outlier" | "new_brand";
export type ReviewDecision = "approved" | "rejected";

export interface LowConfidenceItem {
  productId: string;
  slug: string;
  title: string;
  brand: string | null;
  status: string;
  createdAt: string;
  offerCount: number;
  retailerCount: number;
  minPriceKwd: string | null;
  maxPriceKwd: string | null;
  identityCount: number;
}

export interface OutlierItem {
  offerId: string;
  productId: string;
  productSlug: string;
  productTitle: string;
  retailer: string;
  retailerSlug: string;
  priceKwd: string;
  medianKwd: string;
  ratio: number;
  sourceUrl: string;
  fetchedAt: string;
  productOfferCount: number;
}

export interface NewBrandItem {
  brand: string;
  firstSeen: string;
  products: number;
  retailers: number;
}

export interface ReviewQueue {
  lowConfidence: LowConfidenceItem[];
  outliers: OutlierItem[];
  newBrands: NewBrandItem[];
}

export interface AliasRow {
  id: string;
  kind: string;
  alias: string;
  normalized: string;
  confidence: string | null;
  decidedBy: string;
  productId: string;
  productSlug: string;
  productTitle: string;
}

interface LowConfidenceRow {
  product_id: string;
  slug: string;
  title_en: string;
  brand: string | null;
  status: string;
  created_at: string;
  offer_count: number;
  retailer_count: number;
  min_price: string | null;
  max_price: string | null;
  identity_count: number;
}

interface OutlierRow {
  offer_id: string;
  product_id: string;
  slug: string;
  title_en: string;
  retailer: string;
  retailer_slug: string;
  price_kwd: string;
  median_kwd: string;
  ratio: string;
  source_url: string;
  fetched_at: string;
  product_offer_count: number;
}

interface NewBrandRow {
  brand: string;
  first_seen: string;
  products: number;
  retailers: number;
}

interface AliasDbRow {
  id: string;
  kind: string;
  alias: string;
  normalized: string;
  confidence: string | null;
  decided_by: string;
  product_id: string;
  product_slug: string;
  product_title: string;
}

export function newBrandSubject(brand: string): string {
  return `brand:${brand.trim().toLowerCase()}`;
}

export function outlierSubject(offerId: string): string {
  return offerId;
}

/** Low-confidence joins: products the matcher flagged, not yet decided. */
export async function loadLowConfidence(db: CatalogDb): Promise<LowConfidenceItem[]> {
  const { rows } = await db.query<LowConfidenceRow>(
    `select p.id as product_id, p.slug, p.title_en, p.brand, p.status, p.created_at,
            (select count(*)::int from offers o where o.product_id = p.id) as offer_count,
            (select count(distinct o.retailer_id)::int from offers o where o.product_id = p.id) as retailer_count,
            (select min(o.price_kwd)::text from offers o where o.product_id = p.id and o.in_stock) as min_price,
            (select max(o.price_kwd)::text from offers o where o.product_id = p.id and o.in_stock) as max_price,
            (select count(*)::int from product_identities pi where pi.product_id = p.id) as identity_count
       from products p
      where p.status = 'review'
        and not exists (
          select 1 from match_review_decisions d
           where d.kind = 'low_confidence' and d.subject = p.id::text
        )
      order by p.created_at desc
      limit ${REVIEW_LIMIT}`,
  );
  return rows.map((row) => ({
    productId: row.product_id,
    slug: row.slug,
    title: row.title_en,
    brand: row.brand,
    status: row.status,
    createdAt: row.created_at,
    offerCount: row.offer_count,
    retailerCount: row.retailer_count,
    minPriceKwd: row.min_price,
    maxPriceKwd: row.max_price,
    identityCount: row.identity_count,
  }));
}

/**
 * Price outliers: an in-stock offer fetched within 48 h priced below
 * OUTLIER_RATIO × its product's median, on a product with at least two live
 * offers (one offer cannot have an outlier).
 */
export async function loadOutliers(db: CatalogDb): Promise<OutlierItem[]> {
  const { rows } = await db.query<OutlierRow>(
    `with live as (
       select o.product_id,
              percentile_cont(0.5) within group (order by o.price_kwd) as median,
              count(*) as offer_count
         from offers o
        where o.in_stock and o.fetched_at > now() - interval '48 hours'
        group by o.product_id
       having count(*) >= 2
     )
     select o.id as offer_id, o.product_id, p.slug, p.title_en,
            r.name as retailer, r.slug as retailer_slug,
            o.price_kwd::text, round(live.median::numeric, 3)::text as median_kwd,
            round((o.price_kwd / live.median)::numeric, 4)::text as ratio,
            o.source_url, o.fetched_at, live.offer_count::int as product_offer_count
       from offers o
       join live on live.product_id = o.product_id
       join retailers r on r.id = o.retailer_id
       join products p on p.id = o.product_id
      where o.in_stock
        and o.fetched_at > now() - interval '48 hours'
        and o.price_kwd < live.median * ${OUTLIER_RATIO}
        and not exists (
          select 1 from match_review_decisions d
           where d.kind = 'price_outlier' and d.subject = o.id::text
        )
      order by o.price_kwd / live.median asc
      limit ${REVIEW_LIMIT}`,
  );
  return rows.map((row) => ({
    offerId: row.offer_id,
    productId: row.product_id,
    productSlug: row.slug,
    productTitle: row.title_en,
    retailer: row.retailer,
    retailerSlug: row.retailer_slug,
    priceKwd: row.price_kwd,
    medianKwd: row.median_kwd,
    ratio: Number(row.ratio),
    sourceUrl: row.source_url,
    fetchedAt: row.fetched_at,
    productOfferCount: row.product_offer_count,
  }));
}

/** Brands whose first product in the catalog appeared within the window. */
export async function loadNewBrands(db: CatalogDb): Promise<NewBrandItem[]> {
  const { rows } = await db.query<NewBrandRow>(
    `select p.brand, min(p.created_at) as first_seen,
            count(distinct p.id)::int as products,
            count(distinct o.retailer_id)::int as retailers
       from products p
       left join offers o on o.product_id = p.id
      where p.brand is not null and p.status = 'active'
      group by p.brand
     having min(p.created_at) > now() - interval '${NEW_BRAND_WINDOW_DAYS} days'
        and not exists (
          select 1 from match_review_decisions d
           where d.kind = 'new_brand' and d.subject = 'brand:' || lower(btrim(p.brand))
        )
      order by first_seen desc
      limit ${REVIEW_LIMIT}`,
  );
  return rows.map((row) => ({
    brand: row.brand,
    firstSeen: row.first_seen,
    products: row.products,
    retailers: row.retailers,
  }));
}

export async function loadReviewQueue(db: CatalogDb): Promise<ReviewQueue> {
  const [lowConfidence, outliers, newBrands] = await Promise.all([
    loadLowConfidence(db),
    loadOutliers(db),
    loadNewBrands(db),
  ]);
  return { lowConfidence, outliers, newBrands };
}

/** Record a human decision once per (kind, subject). */
export async function recordDecision(
  db: CatalogDb,
  input: { kind: ReviewKind; subject: string; decision: ReviewDecision; decidedBy?: string },
): Promise<void> {
  await db.query(
    `insert into match_review_decisions (kind, subject, decision, decided_by)
     values ($1, $2, $3, $4)
     on conflict (kind, subject) do update
       set decision = excluded.decision,
           decided_by = excluded.decided_by,
           decided_at = now()`,
    [input.kind, input.subject, input.decision, input.decidedBy ?? "admin"],
  );
}

export async function setProductStatus(
  db: CatalogDb,
  productId: string,
  status: "active" | "review" | "archived",
): Promise<void> {
  await db.query("update products set status = $2, updated_at = now() where id = $1", [productId, status]);
}

/**
 * Detach an offer from the product it was joined to: create a product of its
 * own from the source payload and move the offer there. The new product starts
 * in review so it is not shown to shoppers until a person approves it.
 */
export async function detachOffer(db: CatalogDb, offerId: string): Promise<string> {
  const source = await db.query<{
    title: string;
    brand: string | null;
    external_id: string;
  }>(
    `select coalesce(ro.payload->>'title', p.title_en) as title,
            coalesce(ro.payload->>'brand', p.brand) as brand,
            o.external_id
       from offers o
       join products p on p.id = o.product_id
       left join lateral (
         select payload from raw_offers
          where retailer_id = o.retailer_id and external_id = o.external_id
          order by fetched_at desc limit 1
       ) ro on true
      where o.id = $1`,
    [offerId],
  );
  const row = source.rows[0];
  if (!row) throw new Error(`offer ${offerId} not found`);
  const slug = productSlug(row.title, `detached:${offerId}`);
  const inserted = await db.query<{ id: string }>(
    `insert into products (slug, title_en, brand, status)
     values ($1, $2, $3, 'review')
     on conflict (slug) do update set updated_at = now()
     returning id`,
    [slug, row.title, row.brand],
  );
  const productId = inserted.rows[0].id;
  await db.query("update offers set product_id = $2, updated_at = now() where id = $1", [offerId, productId]);
  return productId;
}

/** Aliases the matcher has cached, newest first. */
export async function listAliases(db: CatalogDb, limit = 100): Promise<AliasRow[]> {
  const { rows } = await db.query<AliasDbRow>(
    `select a.id, a.kind, a.alias, a.normalized, a.confidence::text, a.decided_by,
            a.product_id, p.slug as product_slug, p.title_en as product_title
       from aliases a
       join products p on p.id = a.product_id
      order by a.created_at desc
      limit $1`,
    [limit],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    alias: row.alias,
    normalized: row.normalized,
    confidence: row.confidence,
    decidedBy: row.decided_by,
    productId: row.product_id,
    productSlug: row.product_slug,
    productTitle: row.product_title,
  }));
}

/**
 * Normalized form of an alias. Identity normalization in the catalog upper-cases
 * and collapses whitespace; Arabic folding belongs to Matcher v2, so this stays
 * deliberately simple.
 */
export function normalizeAlias(alias: string): string {
  return alias.trim().toUpperCase().replace(/\s+/g, " ");
}

async function productIdBySlug(db: CatalogDb, slug: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>("select id from products where slug = $1", [slug.trim()]);
  return rows[0]?.id ?? null;
}

/** Update an alias in place: its text, normalized form and target product. */
export async function updateAlias(
  db: CatalogDb,
  input: { id: string; alias: string; productSlug: string },
): Promise<void> {
  const productId = await productIdBySlug(db, input.productSlug);
  if (!productId) throw new Error(`no product with slug "${input.productSlug}"`);
  await db.query(
    `update aliases set alias = $2, normalized = $3, product_id = $4, decided_by = 'manual'
      where id = $1`,
    [input.id, input.alias.trim(), normalizeAlias(input.alias), productId],
  );
}

export async function deleteAlias(db: CatalogDb, id: string): Promise<void> {
  await db.query("delete from aliases where id = $1", [id]);
}

/** Add a manual alias for a product slug. */
export async function addAlias(
  db: CatalogDb,
  input: { kind: "title" | "brand" | "model" | "llm"; alias: string; productSlug: string },
): Promise<void> {
  const productId = await productIdBySlug(db, input.productSlug);
  if (!productId) throw new Error(`no product with slug "${input.productSlug}"`);
  await db.query(
    `insert into aliases (kind, alias, normalized, product_id, confidence, decided_by)
     values ($1, $2, $3, $4, 1, 'manual')
     on conflict (kind, normalized) do update
       set alias = excluded.alias, product_id = excluded.product_id, decided_by = 'manual'`,
    [input.kind, input.alias.trim(), normalizeAlias(input.alias), productId],
  );
}

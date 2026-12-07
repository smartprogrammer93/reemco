/**
 * Catalog search (Recovery Plan §3.1, §5.3 item 2).
 *
 * One query reads Reemco's own Postgres catalog: no retailer fetch, no live
 * fan-out. The search is identity-first and bilingual:
 *  - Postgres FTS over a normalized product document (Arabic folded, EN/AR
 *    synonyms and Kuwaiti transliterations expanded at query time);
 *  - a trigram fallback for typos and uncurated spellings;
 *  - model-number identity lookup in `product_identities`;
 *  - a category intent for generic shelf words ("air fryer", "غسالة"), so the
 *    shelf answers with the category instead of "no exact match";
 *  - a hard brand guard for brand-qualified queries ("nivea cream" never
 *    returns another brand);
 *  - an accessory guard so a "ps5" console leads and controllers rank below,
 *    labelled as accessories.
 *
 * Every row is a Kuwait retailer's fresh (<48 h) in-stock offer; nothing is
 * invented and nothing is fetched on the request path.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { kwd3ToFils } from "@/lib/catalog/kwd";
import { validatedDrops } from "@/lib/catalog/validated-price";
import { CATEGORY_SURFACES, categoryMatchesTitle } from "@/lib/categories";
import { renditionUrl } from "@/lib/images/paths";
import { isAccessoryTitle } from "@/lib/relevance";
import type { MatchReason, ProductScope } from "@/types/product";
import { buildSearchQuery, type SearchIntent, type SearchQuery } from "./query";

/** Offers older than this never count for a search card (plan §3.1). */
export const SEARCH_OFFER_MAX_AGE_HOURS = 48;

/** Candidate rows the SQL may hand the ranker. */
export const SEARCH_CANDIDATE_LIMIT = 400;

/**
 * A model query is crowded out by accessories: the catalog carries dozens of
 * cases, rings, grips and keyboards that repeat the phone's title, and a
 * 400-row candidate window can stop before the 512 GB / 1 TB variants. The
 * model intent therefore reads a deeper candidate set; the ranker still caps
 * the served cards at `SEARCH_RESULT_LIMIT`.
 */
export const SEARCH_MODEL_CANDIDATE_LIMIT = 2000;

/** Cards the search returns (the page paginates inside this). */
export const SEARCH_RESULT_LIMIT = 200;

/** Accessory classes the catalog search demotes for a device query. The
 *  shared `isAccessoryTitle` covers cases/cables/stands; controllers, gamepads
 *  and wheels are the console class the board measured, so they are named
 *  here rather than widening the shared matcher guard. */
const SEARCH_ACCESSORY_RE =
  /\b(controllers?|gamepads?|joysticks?|racing wheel|steering wheel|charging (?:station|dock)|headset|earbuds?|disc drive|blu-?ray|gift card|network card|psn card|subscription|wallet|pouch|sleeve|strap|band|camera ring|grip|magic keyboard)\b/i;

const SEARCH_GAME_RE = /\b(game|games)\b/i;

export interface CatalogSearchOffer {
  id: string;
  retailerSlug: string;
  retailerName: string;
  sourceUrl: string;
  priceKwd: string;
  totalKwd: string;
  deliveryFeeKwd: string | null;
  deliveryKnown: boolean;
  deliveryEta: string | null;
  inStock: boolean;
  fetchedAt: string;
  warrantyType: string;
  paymentMethods: string[];
  /** Validated was-price from our own price history, or null. */
  wasPriceKwd: string | null;
  dropPercent: number | null;
}

export interface CatalogSearchProduct {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  categorySlug: string | null;
  familyId: string | null;
  popularity: number;
  /** Structured attributes the source published (storage, colour, size). */
  specs: Record<string, string>;
  imageUrl: string | null;
  storedImage: boolean;
  offers: CatalogSearchOffer[];
  storeCount: number;
  offerCount: number;
  lowestPriceKwd: string;
  lowestTotalKwd: string;
  dropPercent: number;
  /** True when the title is an accessory OF a device, not the device. */
  isAccessory: boolean;
  scope: ProductScope;
  matchReason: MatchReason;
  exactModel: boolean;
  brandMatch: boolean;
  identityHit: boolean;
  relevance: number;
}

export interface CatalogSearchFacetOption {
  value: string;
  label: string;
  count: number;
}

export interface CatalogSearchFacets {
  brand: CatalogSearchFacetOption[];
  category: CatalogSearchFacetOption[];
  price: CatalogSearchFacetOption[];
  storage: CatalogSearchFacetOption[];
  color: CatalogSearchFacetOption[];
  store: CatalogSearchFacetOption[];
  inStock: CatalogSearchFacetOption[];
}

export type CatalogSearchSort = "relevance" | "price" | "drop" | "stores";

export interface CatalogSearchOptions {
  query: string;
  /** The one server clock read; every freshness window is anchored on it. */
  now: Date;
  limit?: number;
  sort?: CatalogSearchSort;
}

export interface CatalogSearchResult {
  query: string;
  normalized: string;
  /** Curated Latin spelling when an Arabic alias resolved the query. */
  resolved: string | null;
  intent: SearchIntent;
  brand: string | null;
  category: string | null;
  accessoryQuery: boolean;
  expansions: string[];
  total: number;
  products: CatalogSearchProduct[];
  facets: CatalogSearchFacets;
  sorts: CatalogSearchSort[];
  timingMs: number;
}

interface CandidateRow {
  id: string;
  slug: string;
  title_en: string;
  title_ar: string | null;
  brand: string | null;
  category_slug: string | null;
  family_id: string | null;
  popularity: number | string;
  attributes: Record<string, string> | null;
  fts_rank: number | string;
  trgm_sim: number | string;
  identity_hit: boolean;
}

interface OfferRow {
  id: string;
  product_id: string;
  source_url: string;
  price_kwd: string;
  was_price_kwd: string | null;
  in_stock: boolean;
  delivery_fee_kwd: string | null;
  delivery_eta: string | null;
  warranty_type: string;
  payment_methods: string[] | null;
  fetched_at: Date | string;
  retailer_slug: string;
  retailer_name: string;
}

interface ImageRow {
  product_id: string;
  source_url: string;
  stored_path: string | null;
  sha: string | null;
}

const PRICE_BUCKETS = [
  { value: "0-50", min: 0, max: 50, label: "Under KD 50" },
  { value: "50-100", min: 50, max: 100, label: "KD 50 – 100" },
  { value: "100-250", min: 100, max: 250, label: "KD 100 – 250" },
  { value: "250-500", min: 250, max: 500, label: "KD 250 – 500" },
  { value: "500+", min: 500, max: Number.POSITIVE_INFINITY, label: "Over KD 500" },
] as const;

function isoOf(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function asNumber(value: number | string | null | undefined): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value) || 0;
  return 0;
}

/** The brand spelling the catalog actually carries, so the hard guard matches
 *  the stored rows instead of a curated spelling. The curated brand wins over
 *  an incidental token match: "samsung neo qled 75" must filter Samsung, not a
 *  catalog brand called "NEO". */
async function resolveBrandFilter(db: CatalogDb, query: SearchQuery): Promise<string | null> {
  if (!query.brand) return null;
  try {
    const { rows } = await db.query<{ brand: string }>(
      `select brand from products
        where status = 'active' and lower(brand) = lower($1)
        limit 1`,
      [query.brand],
    );
    return rows[0]?.brand ?? query.brand;
  } catch {
    return query.brand;
  }
}

/**
 * Exact candidates: full-text and identity lookup only. The trigram fallback
 * is a SECOND query, run only when this one is empty, so a typo can still
 * answer without letting a fuzzy neighbour pollute a query the index can
 * answer exactly (an "iphone 17 pro" search must not return an iPhone 15 Pro
 * merely because the strings are similar).
 */
async function exactCandidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
  candidateLimit: number,
): Promise<CandidateRow[]> {
  const hasFts = query.tsquery.length > 0;
  const ftsCondition = hasFts ? "p.search_vector @@ to_tsquery('simple', $1)" : "false";
  const ftsRank = hasFts ? "ts_rank(p.search_vector, to_tsquery('simple', $1))" : "0";
  const identity = `exists (
    select 1 from product_identities i
     where i.product_id = p.id and i.normalized = any($2::text[])
  )`;
  const brandGuard = `($3::text is null or lower(p.brand) = lower($3) or lower(p.brand) like lower($3) || ' %')`;
  const { rows } = await db.query<CandidateRow>(
    `select p.id, p.slug, p.title_en, p.title_ar, p.brand,
            c.slug as category_slug, p.family_id, p.popularity, p.attributes,
            ${ftsRank} as fts_rank,
            0::float as trgm_sim,
            ${identity} as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and (${ftsCondition} or ${identity})
        and ${brandGuard}
      order by
        (${ftsRank} * 8 + case when ${identity} then 2 else 0 end) desc,
        p.id
      limit $4`,
    [query.tsquery, query.modelTokens, brandFilter, candidateLimit],
  );
  return rows;
}

/** Typo/transliteration fallback: trigram similarity only. */
async function trigramCandidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
): Promise<CandidateRow[]> {
  if (query.normalized.length < 3) return [];
  const brandGuard = `($2::text is null or lower(p.brand) = lower($2) or lower(p.brand) like lower($2) || ' %')`;
  const { rows } = await db.query<CandidateRow>(
    `select p.id, p.slug, p.title_en, p.title_ar, p.brand,
            c.slug as category_slug, p.family_id, p.popularity, p.attributes,
            0::float as fts_rank,
            similarity(p.search_text, $1) as trgm_sim,
            false as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and p.search_text % $1
        and ${brandGuard}
      order by similarity(p.search_text, $1) desc, p.id
      limit $3`,
    [query.normalized, brandFilter, Math.min(SEARCH_CANDIDATE_LIMIT, 120)],
  );
  return rows;
}

/** True when the search index columns have not been applied yet (the app can
 *  start a few seconds before the ingest worker runs the migration). */
function isMissingSearchSchema(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "42703" || code === "42P01") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /search_vector|search_text|does not exist/i.test(message);
}

/**
 * The deploy-window fallback: an ILIKE read over the same product columns when
 * `0007_search.sql` has not been applied yet. The app slot starts before the
 * ingest worker migrates, and this keeps the results page fast (never the live
 * fan-out) until the index lands. Once the columns exist this path is unused.
 */
async function legacyCandidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
  candidateLimit: number,
): Promise<CandidateRow[]> {
  const tokens = [...new Set(query.tokens.filter((token) => token.length >= 2))].slice(0, 6);
  if (tokens.length === 0) return [];
  const tokenConditions = tokens.map(
    (_, index) =>
      `(p.title_en ilike '%' || $${index + 1} || '%' or coalesce(p.title_ar, '') ilike '%' || $${index + 1} || '%' or coalesce(p.brand, '') ilike '%' || $${index + 1} || '%')`,
  );
  const modelParam = tokens.length + 1;
  const brandParam = tokens.length + 2;
  const limitParam = tokens.length + 3;
  const identity = `exists (
    select 1 from product_identities i
     where i.product_id = p.id and i.normalized = any($${modelParam}::text[])
  )`;
  const brandGuard = `($${brandParam}::text is null or lower(p.brand) = lower($${brandParam}) or lower(p.brand) like lower($${brandParam}) || ' %')`;
  const { rows } = await db.query<CandidateRow>(
    `select p.id, p.slug, p.title_en, p.title_ar, p.brand,
            c.slug as category_slug, p.family_id, p.popularity, p.attributes,
            0::float as fts_rank, 0::float as trgm_sim,
            ${identity} as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and ((${tokenConditions.join(" and ")}) or ${identity})
        and ${brandGuard}
      order by p.popularity desc, p.id
      limit $${limitParam}`,
    [...tokens, query.modelTokens, brandFilter, candidateLimit],
  );
  return rows;
}

async function candidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
  candidateLimit: number,
): Promise<CandidateRow[]> {
  try {
    const exact = await exactCandidateRows(db, query, brandFilter, candidateLimit);
    if (exact.length > 0) return exact;
    return await trigramCandidateRows(db, query, brandFilter);
  } catch (error) {
    if (isMissingSearchSchema(error)) return legacyCandidateRows(db, query, brandFilter, candidateLimit);
    throw error;
  }
}

async function offerRows(db: CatalogDb, ids: readonly string[], now: Date): Promise<OfferRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<OfferRow>(
    `select o.id, o.product_id, o.source_url, o.price_kwd::text as price_kwd,
            o.was_price_kwd::text as was_price_kwd, o.in_stock,
            o.delivery_fee_kwd::text as delivery_fee_kwd, o.delivery_eta,
            o.warranty_type, o.payment_methods, o.fetched_at,
            r.slug as retailer_slug, r.name as retailer_name
       from offers o
       join retailers r
         on r.id = o.retailer_id and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where o.product_id = any($1::uuid[])
        and o.in_stock
        and o.fetched_at > $2::timestamptz - interval '${SEARCH_OFFER_MAX_AGE_HOURS} hours'
      order by o.price_kwd asc`,
    [ids, now.toISOString()],
  );
  return rows;
}

async function imageRows(db: CatalogDb, ids: readonly string[]): Promise<Map<string, ImageRow>> {
  const map = new Map<string, ImageRow>();
  if (ids.length === 0) return map;
  const { rows } = await db.query<ImageRow>(
    `select distinct on (product_id) product_id, source_url, stored_path, sha
       from images
      where product_id = any($1::uuid[])
      order by product_id, (stored_path is null) asc, position asc`,
    [ids],
  );
  for (const row of rows) map.set(row.product_id, row);
  return map;
}

/** The curated category membership guard for a generic shelf query. */
function inCategoryIntent(query: SearchQuery, title: string): boolean {
  if (!query.category) return true;
  // The shopper asked for an accessory ("phone case", "laptop stand"): the
  // category membership guard would reject the accessory itself.
  if (query.accessoryQuery) return true;
  const surface = CATEGORY_SURFACES.find((c) => c.slug === query.category);
  if (!surface) return true;
  return categoryMatchesTitle(title, surface);
}

function isAccessoryProduct(title: string): boolean {
  return isAccessoryTitle(title) || SEARCH_ACCESSORY_RE.test(title);
}

function isGameProduct(title: string): boolean {
  return SEARCH_GAME_RE.test(title);
}

function relevanceOf(input: {
  query: SearchQuery;
  ftsRank: number;
  trgmSim: number;
  identityHit: boolean;
  brandMatch: boolean;
  modelBrandMatch: boolean;
  exactModel: boolean;
  accessory: boolean;
  game: boolean;
  storeCount: number;
  offerCount: number;
  popularity: number;
}): number {
  const base =
    input.ftsRank * 10 +
    input.trgmSim * 4 +
    (input.identityHit ? 3 : 0) +
    (input.brandMatch ? 1.5 : 0) +
    (input.modelBrandMatch ? 1.5 : 0) +
    (input.exactModel ? 2 : 0) +
    Math.min(input.storeCount, 8) * 0.4 +
    Math.min(input.offerCount, 20) * 0.1 +
    Math.min(input.popularity, 100) / 100;
  // Accessories of a device query rank below the device; a game disc is
  // related software, so it ranks below an accessory of the same console.
  const penalty = input.accessory ? 8 : input.game ? 4 : 0;
  return base - penalty;
}

function exactModelMatch(query: SearchQuery, title: string): boolean {
  if (query.modelTokens.length === 0) return false;
  const upper = title.toUpperCase();
  return query.modelTokens.some((token) => upper.includes(token));
}

function brandMatchOf(query: SearchQuery, brand: string | null): boolean {
  if (!query.brand || !brand) return false;
  return brand.toLowerCase().startsWith(query.brand.toLowerCase());
}

function modelBrandMatchOf(query: SearchQuery, brand: string | null): boolean {
  if (!query.modelBrand || !brand) return false;
  return brand.toLowerCase().startsWith(query.modelBrand.toLowerCase());
}

function offerOf(row: OfferRow, drop: { wasPriceKwd: string; dropPercent: number } | undefined): CatalogSearchOffer {
  const delivery = row.delivery_fee_kwd;
  const totalFils = kwd3ToFils(row.price_kwd) + (delivery ? kwd3ToFils(delivery) : 0);
  return {
    id: row.id,
    retailerSlug: row.retailer_slug,
    retailerName: row.retailer_name,
    sourceUrl: row.source_url,
    priceKwd: row.price_kwd,
    totalKwd: `${Math.floor(totalFils / 1000)}.${String(totalFils % 1000).padStart(3, "0")}`,
    deliveryFeeKwd: delivery,
    deliveryKnown: delivery !== null,
    deliveryEta: row.delivery_eta,
    inStock: row.in_stock,
    fetchedAt: isoOf(row.fetched_at),
    warrantyType: row.warranty_type,
    paymentMethods: row.payment_methods ?? [],
    wasPriceKwd: drop?.wasPriceKwd ?? null,
    dropPercent: drop?.dropPercent ?? null,
  };
}

/** One storage spelling for the facet: "1TB", "1 TB" and "1tb" are one
 *  option, so the count cannot split the same capacity into two rows. */
function normalizeStorage(value: string): string | null {
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(GB|TB)$/i);
  if (!match) return value.trim() || null;
  return `${match[1]} ${match[2].toUpperCase()}`;
}

function storageAndColor(
  title: string,
  attributes: Record<string, string> | null,
): { storage: string | null; color: string | null } {
  // The catalog's structured attributes are authoritative; the title is the
  // fallback the facet can still read.
  const attrStorage = attributes?.storage ?? attributes?.size ?? null;
  const attrColor = attributes?.color ?? attributes?.colour ?? null;
  const storage =
    attrStorage ?? title.match(/\b(\d+(?:\.\d+)?)\s?(GB|TB)\b/i)?.slice(1, 3).join(" ") ?? null;
  const color =
    attrColor ??
    title.match(
      /\b(black|white|silver|grey|gray|gold|blue|red|green|purple|pink|beige|titanium|graphite|midnight|starlight)\b/i,
    )?.[1] ??
    null;
  return {
    storage: storage ? normalizeStorage(storage) : null,
    color: color ? color.charAt(0).toUpperCase() + color.slice(1).toLowerCase() : null,
  };
}

function facetsOf(products: readonly CatalogSearchProduct[]): CatalogSearchFacets {
  const brands = new Map<string, CatalogSearchFacetOption>();
  const categories = new Map<string, CatalogSearchFacetOption>();
  const stores = new Map<string, CatalogSearchFacetOption>();
  const storage = new Map<string, CatalogSearchFacetOption>();
  const colors = new Map<string, CatalogSearchFacetOption>();
  for (const product of products) {
    if (product.brand) {
      const key = product.brand.toLowerCase();
      const entry = brands.get(key) ?? { value: key, label: product.brand, count: 0 };
      entry.count += 1;
      brands.set(key, entry);
    }
    if (product.categorySlug) {
      const key = product.categorySlug;
      const entry = categories.get(key) ?? { value: key, label: key, count: 0 };
      entry.count += 1;
      categories.set(key, entry);
    }
    const { storage: size, color } = storageAndColor(product.titleEn, product.specs);
    if (size) {
      const entry = storage.get(size) ?? { value: size, label: size, count: 0 };
      entry.count += 1;
      storage.set(size, entry);
    }
    if (color) {
      const entry = colors.get(color) ?? { value: color, label: color, count: 0 };
      entry.count += 1;
      colors.set(color, entry);
    }
    for (const offer of product.offers) {
      const entry = stores.get(offer.retailerSlug) ?? {
        value: offer.retailerSlug,
        label: offer.retailerName,
        count: 0,
      };
      entry.count += 1;
      stores.set(offer.retailerSlug, entry);
    }
  }
  const byCount = (a: CatalogSearchFacetOption, b: CatalogSearchFacetOption) =>
    b.count - a.count || a.value.localeCompare(b.value);
  return {
    brand: [...brands.values()].sort(byCount).slice(0, 12),
    category: [...categories.values()].sort(byCount),
    price: PRICE_BUCKETS.map((bucket) => ({
      value: bucket.value,
      label: bucket.label,
      count: products.filter((product) => {
        const price = Number(product.lowestPriceKwd);
        return price >= bucket.min && price < bucket.max;
      }).length,
    })).filter((option) => option.count > 0),
    storage: [...storage.values()].sort(byCount).slice(0, 12),
    color: [...colors.values()].sort(byCount).slice(0, 12),
    store: [...stores.values()].sort(byCount),
    inStock: [{ value: "in", label: "In stock", count: products.length }],
  };
}

function sortProducts(products: CatalogSearchProduct[], sort: CatalogSearchSort): CatalogSearchProduct[] {
  const sorted = [...products];
  switch (sort) {
    case "price":
      return sorted.sort((a, b) => Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) || a.id.localeCompare(b.id));
    case "drop":
      return sorted.sort((a, b) => b.dropPercent - a.dropPercent || Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) || a.id.localeCompare(b.id));
    case "stores":
      return sorted.sort((a, b) => b.storeCount - a.storeCount || Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) || a.id.localeCompare(b.id));
    default:
      return sorted.sort((a, b) => {
        if (a.isAccessory !== b.isAccessory) return a.isAccessory ? 1 : -1;
        return b.relevance - a.relevance || Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) || a.id.localeCompare(b.id);
      });
  }
}

/**
 * Run one catalog search. Read-only; the caller owns the clock.
 */
export async function searchCatalog(
  db: CatalogDb,
  options: CatalogSearchOptions,
): Promise<CatalogSearchResult> {
  const started = Date.now();
  const now = options.now;
  const limit = Math.min(Math.max(options.limit ?? SEARCH_RESULT_LIMIT, 1), SEARCH_RESULT_LIMIT);
  const sort = options.sort ?? "relevance";
  const query = buildSearchQuery(options.query);

  const brandFilter = await resolveBrandFilter(db, query);
  const candidateLimit =
    query.intent === "model" ? SEARCH_MODEL_CANDIDATE_LIMIT : SEARCH_CANDIDATE_LIMIT;
  const candidates = await candidateRows(db, query, brandFilter, candidateLimit);
  const ids = candidates.map((row) => row.id);
  const [offers, images] = await Promise.all([offerRows(db, ids, now), imageRows(db, ids)]);
  const offersByProduct = new Map<string, OfferRow[]>();
  for (const offer of offers) {
    const list = offersByProduct.get(offer.product_id);
    if (list) list.push(offer);
    else offersByProduct.set(offer.product_id, [offer]);
  }

  const offerIds = offers.map((offer) => offer.id);
  const drops = offerIds.length > 0
    ? await validatedDrops(db, { now, offerIds, minDropPercent: 0 }).catch(() => [])
    : [];
  const dropByOffer = new Map(drops.map((drop) => [drop.offerId, drop]));

  const products: CatalogSearchProduct[] = [];
  const consoleQuery = /(ps5|ps4|playstation|xbox|console)/i.test(query.normalized);
  for (const row of candidates) {
    const productOffers = offersByProduct.get(row.id);
    if (!productOffers || productOffers.length === 0) continue;
    if (!inCategoryIntent(query, row.title_en)) continue;
    const image = images.get(row.id);
    const accessory = isAccessoryProduct(row.title_en);
    const game = isGameProduct(row.title_en);
    const exactModel = exactModelMatch(query, row.title_en);
    const brandMatch = brandMatchOf(query, row.brand);
    const modelBrandMatch = modelBrandMatchOf(query, row.brand);
    const mappedOffers = productOffers.map((offer) => offerOf(offer, dropByOffer.get(offer.id)));
    const lowest = mappedOffers.reduce((best, offer) =>
      kwd3ToFils(offer.totalKwd) < kwd3ToFils(best.totalKwd) ? offer : best,
    );
    const storeCount = new Set(mappedOffers.map((offer) => offer.retailerSlug)).size;
    const dropPercent = mappedOffers.reduce((best, offer) => Math.max(best, offer.dropPercent ?? 0), 0);
    const scope: ProductScope = accessory ? "accessory" : "primary";
    const matchReason: MatchReason = exactModel || brandMatch ? "brand_family" : "query_token";
    const relevance = relevanceOf({
      query,
      ftsRank: asNumber(row.fts_rank),
      trgmSim: asNumber(row.trgm_sim),
      identityHit: row.identity_hit,
      brandMatch,
      modelBrandMatch,
      exactModel,
      accessory,
      game,
      storeCount,
      offerCount: mappedOffers.length,
      popularity: asNumber(row.popularity),
    }) + (consoleQuery && /\bconsole\b/i.test(row.title_en) ? 4 : 0);
    products.push({
      id: row.id,
      slug: row.slug,
      titleEn: row.title_en,
      titleAr: row.title_ar,
      brand: row.brand,
      categorySlug: row.category_slug,
      familyId: row.family_id,
      popularity: asNumber(row.popularity),
      specs: row.attributes ?? {},
      imageUrl: image
        ? image.sha
          ? renditionUrl(image.sha, 320)
          : image.source_url
        : null,
      storedImage: Boolean(image?.sha),
      offers: mappedOffers,
      storeCount,
      offerCount: mappedOffers.length,
      lowestPriceKwd: lowest.priceKwd,
      lowestTotalKwd: lowest.totalKwd,
      dropPercent,
      isAccessory: accessory,
      scope,
      matchReason,
      exactModel,
      brandMatch,
      identityHit: row.identity_hit,
      relevance,
    });
  }

  // A generic shelf query ranks by what the catalog can actually sell: the
  // number of Kuwait stores and offers first, then popularity/relevance.
  if (query.intent === "category") {
    products.sort((a, b) =>
      b.storeCount - a.storeCount ||
      b.offerCount - a.offerCount ||
      b.popularity - a.popularity ||
      b.relevance - a.relevance ||
      a.id.localeCompare(b.id),
    );
  }
  const ranked =
    query.intent === "category" && sort === "relevance"
      ? products.slice(0, limit)
      : sortProducts(products, sort).slice(0, limit);

  return {
    query: options.query,
    normalized: query.normalized,
    resolved: query.resolved,
    intent: query.intent,
    brand: brandFilter,
    category: query.category,
    accessoryQuery: query.accessoryQuery,
    expansions: query.expansions,
    total: ranked.length,
    products: ranked,
    facets: facetsOf(ranked),
    sorts: ["relevance", "price", "drop", "stores"],
    timingMs: Date.now() - started,
  };
}

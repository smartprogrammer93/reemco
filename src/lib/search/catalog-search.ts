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
 *    labelled as accessories;
 *  - the structured constraints a shopper stated ("55 inch", "under 200",
 *    "512gb") applied to the catalog's own size, storage and true total;
 *  - a store scope ("عروض لولو") that reads that retailer's offers only;
 *  - a comparison answered from both sides, never one brand's SKUs;
 *  - a relaxation ladder for a query the full AND cannot answer: the catalog
 *    knows "cerave" even when it has no "cerave moisturizing cream", so the
 *    shopper gets the term's own matches (or the category listing) rather
 *    than a page that paints zero.
 *
 * Every row is a Kuwait retailer's fresh (<48 h) in-stock offer; nothing is
 * invented and nothing is fetched on the request path.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { groupColourVariants } from "@/lib/catalog/colour-variants";
import { readDepartmentStoreProductCount } from "@/lib/catalog/departments-read";
import { kwd3ToFils } from "@/lib/catalog/kwd";
import { validatedDrops, type ValidatedDrop } from "@/lib/catalog/validated-price";
import { departmentBySlug, departmentOf } from "@/lib/departments";
import { departmentIntentOf, isDepartmentSlug } from "@/lib/department-copy";
import { renditionUrl } from "@/lib/images/paths";
import { isModelExtended } from "@/lib/relevance";
import type { MatchReason, ProductScope } from "@/types/product";
import {
  browseCandidateRows,
  candidateRows,
  categoryCandidateRows,
  type CandidateRow,
  type DepartmentScope,
  SEARCH_CANDIDATE_LIMIT,
  SEARCH_MODEL_CANDIDATE_LIMIT,
  SEARCH_OFFER_MAX_AGE_HOURS,
  storeCandidateRows,
} from "./candidates";
import { rankComparison } from "./comparison";
import type { QueryConstraints } from "./constraints";
import { facetsOf, type CatalogSearchFacets } from "./facets";
import { applyClassGuard, applyConstraints } from "./guards";
import {
  departmentForHeadNoun,
  headNounRelationFor,
  listingKindOf,
  listingRankOf,
  queryHeadNoun,
  type ListingKind,
} from "./head-noun";
import { buildSearchQuery, normalizeQueryText, type SearchIntent, type SearchQuery } from "./query";
import {
  brandMatchOf,
  exactModelMatch,
  headNounRankOf,
  isAccessoryProduct,
  isGameProduct,
  modelBrandMatchOf,
  phraseMatch,
  relevanceOf,
  sortProducts,
} from "./ranking";
import { isFullTitleQuery } from "./phrase";
import { detectRetailerScope, retailerScopeBySlug, type RetailerScope } from "./retailer-scope";
import { searchClock, type CatalogSearchTimings, type SearchClock } from "./search-timing";

export {
  SEARCH_CANDIDATE_LIMIT,
  SEARCH_MODEL_CANDIDATE_LIMIT,
  SEARCH_OFFER_MAX_AGE_HOURS,
} from "./candidates";
export type { CatalogSearchFacetOption, CatalogSearchFacets } from "./facets";

/** Cards the search returns (the page paginates inside this). */
export const SEARCH_RESULT_LIMIT = 200;

/**
 * The score floor the no-results state reads. Calibrated on 30 real and 10
 * nonsense queries (see catalog-search.floor.test.ts): a real product the
 * shopper named scores well above it, while a trigram-only coincidence or a
 * browse fallback stays below it. It is published on the answer so the frontend
 * does not have to restate the number.
 */
export const RELEVANCE_FLOOR = 3;

/**
 * A query the head-noun vocabulary does not know ("sony", "bravia") can still
 * be real; it must clear a higher full-text score before the no-results state
 * accepts it. This is what keeps a trigram coincidence ("asdf" matching a rope
 * brand at 4.1) below a real unknown-type query.
 */
export const RELEVANCE_STRONG_FLOOR = 5;

/** How many progressively broader readings one zero-result query may try. */
const MAX_RELAXATIONS = 5;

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
  /** True when the store page cannot be bound to this offer's size. */
  variantUnconfirmed: boolean;
  /** The store's own listing title and size attributes for this offer, so a
   *  card prices each offer against its own pack, never the merged title. */
  rawTitle: string;
  attributes: Record<string, string>;
}

export interface CatalogSearchProduct {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  categorySlug: string | null;
  /** The department the catalog category derives to ("other" when unplaced). */
  department: string;
  familyId: string | null;
  /** The matcher's family key (`apple|iphone17 pro`), a family hint. */
  familyKey: string | null;
  /** The structured variant axes the catalog resolved (storage, colour, ...). */
  axes: Record<string, string | boolean>;
  popularity: number;
  /** Colours this card groups (a model + storage differing only by colour),
   *  set on the card the shelf paints; absent when the card is one colour. */
  colourCount?: number;
  colourOptions?: string[];
  /** Structured attributes the source published (storage, colour, size). */
  specs: Record<string, string>;
  imageUrl: string | null;
  storedImage: boolean;
  offers: CatalogSearchOffer[];
  /** Distinct Kuwait retailers with a fresh in-stock offer (ranking signal). */
  storeCount: number;
  /** Distinct Kuwait retailers with any offer row, in stock or not — the
   *  count the results card quotes and the product page lists. */
  allStoreCount: number;
  offerCount: number;
  lowestPriceKwd: string;
  lowestTotalKwd: string;
  dropPercent: number;
  /** True when the title is an accessory OF a device, not the device. */
  isAccessory: boolean;
  /** What the title is relative to the query's head noun. */
  headNoun: "same" | "modifier" | "none";
  /** 2 = the title IS the queried product type, 1 = unknown, 0 = modifier. */
  headNounRank: number;
  /** 2 = the title carries the query's model phrase/identity, 1 = same head
   *  noun only, 0 = neither. This is the "named product first" rank. */
  namedProductRank: number;
  /** 3 = a fresh in-stock offer, 2 = a stale in-stock offer, 1 = out of stock,
   *  0 = only size-unconfirmed. Only a product the shopper named can carry a
   *  rank below 3; it still answers, badged, instead of "No matches". */
  stockRank: number;
  /** The listing's own condition: new single, used, refurbished or bundle. */
  listingKind: ListingKind;
  /** 0 = new single, 1 = used/refurbished, 2 = bundle (the shelf order). */
  listingRank: number;
  scope: ProductScope;
  matchReason: MatchReason;
  exactModel: boolean;
  brandMatch: boolean;
  identityHit: boolean;
  relevance: number;
  /** 1 when the card is in the predicted department (All only), else 0. */
  departmentRank: number;
  /** 1 when the card is in the category the query named, else 0. */
  categoryRank: number;
}

export type CatalogSearchSort = "relevance" | "price" | "drop" | "stores";

/** Which broader reading answered a query the full AND could not. */
export type SearchRelaxation = "prefix" | "brand" | "category" | "browse" | "store";

export interface CatalogSearchOptions {
  query: string;
  /** The one server clock read; every freshness window is anchored on it. */
  now: Date;
  limit?: number;
  sort?: CatalogSearchSort;
  /** The department the shopper scoped to ("grocery"), or null for All. */
  dept?: string | null;
  /** A store scope (`?store=<slug>`): the retailer's own catalogue in scope,
   *  resolved to its identity, never matched by display name. */
  store?: string | null;
}

/** One department chip under All: the department and how many matches it holds. */
export interface DepartmentChip {
  slug: string;
  label: { en: string; ar: string };
  count: number;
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
  /** The department scope this answer was read under, or null for All. */
  department: { slug: string; label: { en: string; ar: string } } | null;
  /** The department the query most likely wants, or null when unclear. */
  predictedDepartment: string | null;
  /** Per-department match counts for the All chips row (empty when scoped). */
  departments: DepartmentChip[];
  /** The store the shopper named, when the query was store-scoped. */
  retailer: { slug: string; name: string } | null;
  /** The catalog's own product count for a store scope (a department page's
   *  store chip opens that scope and states this number), or null. */
  storeProductTotal: number | null;
  /** The structured constraints actually applied to the shelf, or null. */
  constraints: QueryConstraints | null;
  expansions: string[];
  /** The broader reading that answered the query, or null for an exact answer. */
  relaxed: SearchRelaxation | null;
  /** The query's product type ("rice", "coffee", "phone"), or null. */
  headNoun: string | null;
  /** The relevance floor the no-results state reads (REEA-1881). */
  relevanceFloor: number;
  /** The best card's relevance, 0 when the shelf is empty. */
  topRelevance: number;
  /** False when the shelf holds no card above the floor (nonsense query). */
  hasRelevantResults: boolean;
  total: number;
  /** The served-card cap this read applied, and whether it hit it. */
  readCap: number;
  readCapped: boolean;
  products: CatalogSearchProduct[];
  facets: CatalogSearchFacets;
  sorts: CatalogSearchSort[];
  /** Server-side cost of this query path, phase by phase. */
  timings: CatalogSearchTimings;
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
  variant_unconfirmed: boolean;
  retailer_slug: string;
  retailer_name: string;
  raw_title: string | null;
  raw_attributes: Record<string, string> | null;
}

interface ImageRow {
  product_id: string;
  source_url: string;
  stored_path: string | null;
  sha: string | null;
}

interface SearchAttempt {
  query: SearchQuery;
  retailerId: string | null;
  /** The category listing this attempt reads, or null for a term search. */
  shelf: string | null;
  /** True for a store-only query's own catalogue. */
  storeShelf: boolean;
  label: SearchRelaxation | null;
  /** The department scope for this attempt's candidate SQL, or null for All. */
  department: DepartmentScope;
}

/** One candidate read, plus the comparison side each row belongs to. */
interface CandidateSet {
  rows: CandidateRow[];
  sideOf: Map<string, number> | null;
  sides: number;
}

interface ServedShelf {
  attempt: SearchAttempt;
  products: CatalogSearchProduct[];
  applied: QueryConstraints | null;
}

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

async function offerRows(
  db: CatalogDb,
  ids: readonly string[],
  now: Date,
  retailerId: string | null = null,
): Promise<OfferRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<OfferRow>(
    `select o.id, o.product_id, o.source_url, o.price_kwd::text as price_kwd,
            o.was_price_kwd::text as was_price_kwd, o.in_stock,
            o.delivery_fee_kwd::text as delivery_fee_kwd, o.delivery_eta,
            o.warranty_type, o.payment_methods, o.fetched_at, o.variant_unconfirmed,
            r.slug as retailer_slug, r.name as retailer_name,
            ro.payload->>'title' as raw_title,
            ro.payload->'attributes' as raw_attributes
       from offers o
       join retailers r
         on r.id = o.retailer_id and r.enabled and r.country = 'KW' and r.currency = 'KWD'
       left join lateral (
         select ro.payload
           from raw_offers ro
          where ro.retailer_id = o.retailer_id
            and ro.external_id = o.external_id
          order by ro.fetched_at desc
          limit 1
       ) ro on true
      where o.product_id = any($1::uuid[])
        and o.in_stock
        and o.price_available
        and not o.suspect
        and ($3::uuid is null or r.id = $3::uuid)
        and o.fetched_at > $2::timestamptz - interval '${SEARCH_OFFER_MAX_AGE_HOURS} hours'
      order by o.price_kwd asc`,
    [ids, now.toISOString(), retailerId],
  );
  return rows;
}

/**
 * Every priceable Kuwait offer for the products the shopper NAMED, without the
 * fresh/in-stock filter. A title the shopper pasted is the product they want:
 * its page exists and lists a store, so the results shelf answers with that
 * card — badged out of stock, "check size", or with its last-seen price —
 * instead of "No matches". A merely word-matching product never takes this
 * path (the caller only asks for the named ids), so a broad query's shelf
 * keeps its fresh in-stock population.
 */
async function fallbackOfferRows(
  db: CatalogDb,
  ids: readonly string[],
  retailerId: string | null = null,
): Promise<OfferRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<OfferRow>(
    `select o.id, o.product_id, o.source_url, o.price_kwd::text as price_kwd,
            o.was_price_kwd::text as was_price_kwd, o.in_stock,
            o.delivery_fee_kwd::text as delivery_fee_kwd, o.delivery_eta,
            o.warranty_type, o.payment_methods, o.fetched_at, o.variant_unconfirmed,
            r.slug as retailer_slug, r.name as retailer_name
       from offers o
       join retailers r
         on r.id = o.retailer_id and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where o.product_id = any($1::uuid[])
        and o.price_available
        and not o.suspect
        and ($2::uuid is null or r.id = $2::uuid)
      order by o.product_id, o.in_stock desc, o.price_kwd asc`,
    [ids, retailerId],
  );
  return rows;
}

/**
 * Distinct Kuwait retailers with a catalog offer row for each product —
 * in-stock or not, fresh or stale. This is the one store-count definition the
 * results card and the product page share, so a card's "at N stores" can
 * never promise a store the PDP does not list.
 *
 * Read from `product_stats` (maintained by the ingest path) instead of
 * grouping `offers` for every candidate on each search.
 */
async function allStoreCounts(
  db: CatalogDb,
  ids: readonly string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (ids.length === 0) return map;
  const { rows } = await db.query<{ product_id: string; store_count: number }>(
    `select product_id, store_count from product_stats where product_id = any($1::uuid[])`,
    [ids],
  );
  for (const row of rows) map.set(row.product_id, row.store_count);
  return map;
}

async function imageRows(db: CatalogDb, ids: readonly string[]): Promise<Map<string, ImageRow>> {
  const map = new Map<string, ImageRow>();
  if (ids.length === 0) return map;
  const { rows } = await db.query<ImageRow>(
    `select distinct on (product_id) product_id, source_url, stored_path, sha
       from images
      where product_id = any($1::uuid[])
        and status <> 'failed'
      order by product_id, (stored_path is null) asc, position asc`,
    [ids],
  );
  for (const row of rows) map.set(row.product_id, row);
  return map;
}

/** The category the query named, as a ranking fact on the candidate's own
 *  catalog category. A title regex is not consulted: the card and the facets
 *  report the database category, so ranking must use the same notion. */
function categoryRankOf(query: SearchQuery, categorySlug: string | null): number {
  if (!query.category) return 0;
  return categorySlug === query.category ? 1 : 0;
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
    variantUnconfirmed: row.variant_unconfirmed,
    rawTitle: row.raw_title ?? "",
    attributes: row.raw_attributes ?? {},
  };
}

/**
 * Progressively broader readings of one query, all built from the shopper's own
 * words: remove one word, then shorten from the end, then the brand alone. A
 * reading never drops the brand the shopper named (the one hard guard) and
 * never invents a term the shopper did not type.
 */
function relaxedQueries(base: string, full: SearchQuery): SearchQuery[] {
  const words = base.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return [];
  const out: SearchQuery[] = [];
  const seen = new Set([full.normalized]);
  const push = (text: string) => {
    if (out.length >= MAX_RELAXATIONS) return;
    const candidate = buildSearchQuery(text);
    if (!candidate.tsquery || seen.has(candidate.normalized)) return;
    if (full.brand && candidate.brand !== full.brand) return;
    seen.add(candidate.normalized);
    out.push(candidate);
  };
  // Remove one word at a time before shortening: "cerave moisturizing cream"
  // answers "cerave cream" rather than the whole CeraVe brand.
  for (let index = 0; index < words.length; index += 1) {
    push([...words.slice(0, index), ...words.slice(index + 1)].join(" "));
  }
  // Then the leading words the catalog may know ("lg oled g4 65" → "lg oled").
  for (let length = words.length - 1; length >= 1; length -= 1) {
    push(words.slice(0, length).join(" "));
  }
  // The brand on its own, even when the shopper typed it last.
  if (full.brand) push(full.brand);
  return out;
}

/** A category listing reads the catalog's own category link, not the brand. */
function shelfQuery(query: SearchQuery, slug: string): SearchQuery {
  return { ...query, brand: null, modelBrand: null, category: slug, intent: "category" };
}

/** The browse shelf answers a query whose words the catalog does not carry. */
function browseQuery(query: SearchQuery): SearchQuery {
  return { ...query, brand: null, modelBrand: null, category: null, intent: "generic" };
}

function relaxationLabel(variant: SearchQuery, full: SearchQuery): SearchRelaxation {
  return variant.brand !== null &&
    variant.brand === full.brand &&
    variant.normalized === normalizeQueryText(full.brand)
    ? "brand"
    : "prefix";
}

/**
 * The readings one query may serve from, narrowest first. A store the shopper
 * named is tried first; when that store has nothing fresh, the same words are
 * answered from the whole catalog rather than painting the store's empty shelf.
 * A store-only query ("quadra") never widens: that store's own catalogue is
 * the honest answer.
 *
 * A department scope rides every reading. The category listing is skipped when
 * the shelf's category is outside the department: a Grocery scope must not
 * answer "air fryer" from the Electronics shelf, and the department's own
 * browse shelf is the honest fallback instead.
 */
function buildAttempts(
  query: SearchQuery,
  base: string,
  retailer: RetailerScope | null,
  department: DepartmentScope,
): SearchAttempt[] {
  if (retailer?.storeOnly) {
    return [{ query, retailerId: retailer.id, shelf: null, storeShelf: true, label: null, department }];
  }
  const scoped = retailer?.id ?? null;
  // An Arabic query's curated Latin form is the spelling the catalog carries:
  // relaxing the Arabic words themselves cannot drop a token ("زيت" is one
  // word), so "cooking oil" must relax to "oil" or the shelf falls back to a
  // popularity browse.
  const relaxations = relaxedQueries(query.resolved ?? base, query);
  const attempts: SearchAttempt[] = [
    { query, retailerId: scoped, shelf: null, storeShelf: false, label: null, department },
  ];
  for (const variant of relaxations) {
    attempts.push({
      query: variant,
      retailerId: scoped,
      shelf: null,
      storeShelf: false,
      label: relaxationLabel(variant, query),
      department,
    });
  }
  const shelf = query.category ?? query.shelfCategory;
  const shelfInDepartment =
    shelf !== null && (department === null || departmentOf(shelf) === department);
  if (shelf && shelfInDepartment) {
    attempts.push({
      query: shelfQuery(query, shelf),
      retailerId: scoped,
      shelf,
      storeShelf: false,
      label: "category",
      department,
    });
  }
  if (scoped) {
    for (const variant of [query, ...relaxations.slice(0, 3)]) {
      attempts.push({
        query: variant,
        retailerId: null,
        shelf: null,
        storeShelf: false,
        label: variant === query ? "store" : relaxationLabel(variant, query),
        department,
      });
    }
    if (shelf && shelfInDepartment) {
      attempts.push({
        query: shelfQuery(query, shelf),
        retailerId: null,
        shelf,
        storeShelf: false,
        label: "category",
        department,
      });
    }
  }
  // A query with no searchable words is a browse: an empty `/results`, or a
  // department scope with no text. The catalogue's most-viewed products ARE
  // the answer there.
  //
  // A DEPARTMENT-scoped query keeps that shelf too: the shopper explicitly
  // narrowed to one department, so "samsung" inside Grocery answers with the
  // department's own catalogue (never another department's rows) under a
  // banner that says the scope.
  //
  // An UNSCOPED query with words that matched nothing must NOT fall back to
  // the global shelf: it paints products the shopper never asked for and calls
  // them matches ("xqzvbnk" answered 200 products). It answers zero, and the
  // page shows the no-results state with a spelling suggestion and department
  // chips.
  if (query.tsquery.length === 0 || department !== null) {
    attempts.push({
      query: browseQuery(query),
      retailerId: null,
      shelf: null,
      storeShelf: false,
      label: "browse",
      department,
    });
  }
  return attempts;
}

/**
 * Attach the per-card facts a shopper actually sees — the stored image, the
 * store count and the validated was-price — to the cards this shelf serves.
 *
 * The ranker needs none of them, yet the search used to read all three for
 * every candidate it considered (a model query hands it up to 2,000 rows) and
 * then paint at most a page of them. That is the query path's dominant cost:
 * an image/stats/drop read sized by the candidate window instead of the
 * answer. Enriching the served slice keeps the same cards, the same counts and
 * the same was-prices.
 */
async function enrichServed(
  db: CatalogDb,
  served: CatalogSearchProduct[],
  now: Date,
  sort: CatalogSearchSort,
  dropByOffer: Map<string, ValidatedDrop>,
  clock: SearchClock,
): Promise<void> {
  if (served.length === 0) return;
  const ids = served.map((product) => product.id);
  const [images, allStores] = await Promise.all([
    clock.run("images", () => imageRows(db, ids)),
    clock.run("stats", () => allStoreCounts(db, ids)),
  ]);
  let drops = dropByOffer;
  if (sort !== "drop") {
    const offerIds = served.flatMap((product) => product.offers.map((offer) => offer.id));
    const rows = offerIds.length > 0
      ? await clock.run("drops", () =>
          validatedDrops(db, { now, offerIds, minDropPercent: 0 }).catch(() => []),
        )
      : [];
    drops = new Map(rows.map((drop) => [drop.offerId, drop]));
  }
  for (const product of served) {
    const image = images.get(product.id);
    product.imageUrl = image ? (image.sha ? renditionUrl(image.sha, 320) : image.source_url) : null;
    product.storedImage = Boolean(image?.sha);
    product.allStoreCount = allStores.get(product.id) ?? 0;
    product.offers = product.offers.map((offer) => {
      const drop = drops.get(offer.id);
      return drop ? { ...offer, wasPriceKwd: drop.wasPriceKwd, dropPercent: drop.dropPercent } : offer;
    });
    product.dropPercent = product.offers.reduce((best, offer) => Math.max(best, offer.dropPercent ?? 0), 0);
  }
}

/**
 * Collapse the colour rows of one model + storage into the one card a shopper
 * treats as the product. The lead is the cheapest colour (the card's price and
 * the page it opens); the card ranks where its best-matching member ranked, so
 * the cheapest colour can no longer be buried below a pricier one.
 *
 * Runs before the class guard, the sort and the cap, so the served count, the
 * page boundary and the department chips describe one population.
 */
function groupColourCards(
  products: readonly CatalogSearchProduct[],
): CatalogSearchProduct[] {
  const rows = products.map((product) => ({
    id: product.id,
    titleEn: product.titleEn,
    familyKey: product.familyKey,
    axes: product.axes,
    categorySlug: product.categorySlug,
    department: product.department,
    price: Number(product.lowestTotalKwd),
    product,
  }));
  return groupColourVariants(rows).map((group) => {
    const members = group.members.map((row) => row.product);
    const lead = group.lead.product;
    const best = members.reduce((a, b) => (b.relevance > a.relevance ? b : a), members[0]);
    return {
      ...lead,
      relevance: Math.max(...members.map((member) => member.relevance)),
      namedProductRank: Math.max(...members.map((member) => member.namedProductRank)),
      headNounRank: Math.max(...members.map((member) => member.headNounRank)),
      departmentRank: Math.max(...members.map((member) => member.departmentRank)),
      categoryRank: Math.max(...members.map((member) => member.categoryRank)),
      popularity: Math.max(...members.map((member) => member.popularity)),
      exactModel: members.some((member) => member.exactModel),
      brandMatch: members.some((member) => member.brandMatch),
      identityHit: members.some((member) => member.identityHit),
      matchReason: best.matchReason,
      ...(group.colours.length > 1
        ? { colourCount: group.colours.length, colourOptions: group.colours }
        : {}),
    };
  });
}

/** Rank one candidate set into the served cards. */
async function rankAttempt(
  db: CatalogDb,
  attempt: SearchAttempt,
  candidates: CandidateSet,
  now: Date,
  sort: CatalogSearchSort,
  limit: number,
  clock: SearchClock,
  /** The department the query most likely wants (All only); its cards lead. */
  predictedDepartment: string | null,
): Promise<{ products: CatalogSearchProduct[]; applied: QueryConstraints | null }> {
  const ids = candidates.rows.map((row) => row.id);
  const offers = await clock.run("offers", () => offerRows(db, ids, now, attempt.retailerId));
  const offersByProduct = new Map<string, OfferRow[]>();
  for (const offer of offers) {
    const list = offersByProduct.get(offer.product_id);
    if (list) list.push(offer);
    else offersByProduct.set(offer.product_id, [offer]);
  }

  // The products the shopper named by title or model. A named product whose
  // only offers are out of stock, size-unconfirmed or older than 48 h still
  // answers with its card (its page exists and lists a store); every other
  // product keeps the fresh in-stock shelf. This is the class behind a pasted
  // full title answering "No matches" while its product page is live.
  const named = new Map<string, boolean>();
  for (const row of candidates.rows) {
    named.set(
      row.id,
      exactModelMatch(attempt.query, row.title_en) ||
        isFullTitleQuery(attempt.query.raw, row.title_en),
    );
  }
  const fallbackIds = candidates.rows
    .filter((row) => {
      if (named.get(row.id) !== true) return false;
      const list = offersByProduct.get(row.id) ?? [];
      return !list.some((offer) => offer.in_stock && !offer.variant_unconfirmed);
    })
    .map((row) => row.id);
  if (fallbackIds.length > 0) {
    const fallback = await clock.run("offers", () =>
      fallbackOfferRows(db, fallbackIds, attempt.retailerId),
    );
    for (const id of fallbackIds) offersByProduct.delete(id);
    for (const offer of fallback) {
      const list = offersByProduct.get(offer.product_id);
      if (list) list.push(offer);
      else offersByProduct.set(offer.product_id, [offer]);
    }
  }
  const allOffers = [...offersByProduct.values()].flat();

  // A validated drop is a display fact on every card and a ranking fact only
  // for the drop sort, so only that sort reads it across the candidate window.
  let dropByOffer = new Map<string, ValidatedDrop>();
  if (sort === "drop") {
    const offerIds = allOffers.map((offer) => offer.id);
    const drops = offerIds.length > 0
      ? await clock.run("drops", () =>
          validatedDrops(db, { now, offerIds, minDropPercent: 0 }).catch(() => []),
        )
      : [];
    dropByOffer = new Map(drops.map((drop) => [drop.offerId, drop]));
  }

  const products: CatalogSearchProduct[] = [];
  // One read of the query's product type for the whole candidate window.
  const queryHead = queryHeadNoun(attempt.query);
  const consoleQuery = /(ps5|ps4|playstation|xbox|console)/i.test(attempt.query.normalized);
  for (const row of candidates.rows) {
    const productOffers = offersByProduct.get(row.id);
    if (!productOffers || productOffers.length === 0) continue;
    // The stored flag is the catalog's own decision; the title classifier
    // stays as the fallback for rows the backfill has not reached yet.
    const accessory = row.accessory || isAccessoryProduct(row.title_en);
    const game = isGameProduct(row.title_en);
    const exactModel = exactModelMatch(attempt.query, row.title_en);
    const brandMatch = brandMatchOf(attempt.query, row.brand);
    const modelBrandMatch = modelBrandMatchOf(attempt.query, row.brand);
    const mappedOffers = productOffers.map((offer) => offerOf(offer, dropByOffer.get(offer.id)));
    // REEA-1891 — the card's headline is the cheapest CONFIRMED row; an
    // unconfirmed row still paints its store, but never the "from" price.
    // The same tier order the product page uses picks the headline: a fresh
    // in-stock row, then a stale in-stock one, then an out-of-stock row, then
    // a size-unconfirmed one. A product the shopper named answers from that
    // tier even when it is not fresh in stock; every other product must have a
    // fresh in-stock row, so a broad shelf keeps its sellable population.
    const freshCutoff = now.getTime() - SEARCH_OFFER_MAX_AGE_HOURS * 60 * 60 * 1000;
    const isFresh = (offer: CatalogSearchOffer) => Date.parse(offer.fetchedAt) > freshCutoff;
    const confirmedOffers = mappedOffers.filter((offer) => !offer.variantUnconfirmed);
    const freshInStockConfirmed = confirmedOffers.filter((offer) => offer.inStock && isFresh(offer));
    const staleInStockConfirmed = confirmedOffers.filter((offer) => offer.inStock && !isFresh(offer));
    const outOfStockConfirmed = confirmedOffers.filter((offer) => !offer.inStock);
    const unconfirmedOffers = mappedOffers.filter((offer) => offer.variantUnconfirmed);
    const isNamed = named.get(row.id) === true;
    if (!isNamed && freshInStockConfirmed.length === 0) continue;
    const headlinePool =
      freshInStockConfirmed.length > 0
        ? freshInStockConfirmed
        : staleInStockConfirmed.length > 0
          ? staleInStockConfirmed
          : outOfStockConfirmed.length > 0
            ? outOfStockConfirmed
            : unconfirmedOffers;
    if (headlinePool.length === 0) continue;
    const lowest = headlinePool.reduce((best, offer) =>
      kwd3ToFils(offer.totalKwd) < kwd3ToFils(best.totalKwd) ? offer : best,
    );
    const stockRank =
      freshInStockConfirmed.length > 0
        ? 3
        : staleInStockConfirmed.length > 0
          ? 2
          : outOfStockConfirmed.length > 0
            ? 1
            : 0;
    const storeCount = new Set(headlinePool.map((offer) => offer.retailerSlug)).size;
    const dropPercent = headlinePool.reduce((best, offer) => Math.max(best, offer.dropPercent ?? 0), 0);
    const scope: ProductScope = accessory ? "accessory" : "primary";
    const matchReason: MatchReason = exactModel || brandMatch ? "brand_family" : "query_token";
    // The query's own product type against the title's rightmost product noun.
    // This is what keeps "coffee" on coffee rather than a coffee maker and
    // "rice" on rice rather than rice cakes, independent of the stored
    // category that classification is still correcting.
    const headNoun = headNounRelationFor(queryHead, row.display_title, row.title_ar);
    const listingKind = listingKindOf(row.title_en, row.title_ar, row.bundle);
    // The title that carries the query's own model phrase/identity is the
    // product the shopper named ("iphone 13" before an iPhone 17, even when
    // the iPhone 13 is refurbished). This rank sits above the listing
    // condition, so a new but different model cannot outrank it.
    const phraseHit = phraseMatch(attempt.query, row.title_en);
    // The model the shopper named, then that model extended by a variant word:
    // under "iphone 17 pro" an iPhone 17 Pro Max is the same family but not the
    // model asked for, so it ranks below the plain Pro and above a non-match.
    // A query that names the variant itself ("iphone 17 pro max") is not
    // extended, because its own tokens consume the suffix word.
    const namedProductRank =
      exactModel || phraseHit
        ? isModelExtended(attempt.query.raw, row.title_en)
          ? 1
          : 2
        : headNoun === "same"
          ? 1
          : 0;
    const relevance = relevanceOf({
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
      phraseHit,
      headNoun,
      listingKind,
    }) + (consoleQuery && /\bconsole\b/i.test(row.title_en) ? 4 : 0);
    products.push({
      id: row.id,
      slug: row.slug,
      titleEn: row.display_title,
      titleAr: row.title_ar,
      brand: row.brand,
      categorySlug: row.category_slug,
      department: departmentOf(row.category_slug),
      familyId: row.family_id,
      familyKey: row.family_key,
      axes: row.axes ?? {},
      popularity: asNumber(row.popularity),
      specs: row.attributes ?? {},
      // Filled in for the served slice only (see enrichServed).
      imageUrl: null,
      storedImage: false,
      offers: mappedOffers,
      storeCount,
      allStoreCount: 0,
      offerCount: mappedOffers.length,
      lowestPriceKwd: lowest.priceKwd,
      lowestTotalKwd: lowest.totalKwd,
      dropPercent,
      isAccessory: accessory,
      headNoun,
      headNounRank: headNounRankOf(headNoun),
      namedProductRank,
      stockRank,
      listingKind,
      listingRank: listingRankOf(listingKind),
      scope,
      matchReason,
      exactModel,
      brandMatch,
      identityHit: row.identity_hit,
      relevance,
      departmentRank:
        predictedDepartment !== null && departmentOf(row.category_slug) === predictedDepartment
          ? 1
          : 0,
      categoryRank: categoryRankOf(attempt.query, row.category_slug),
    });
  }

  const served = clock.runSync("rank", () => {
    const constrained = applyConstraints(products, attempt.query.constraints);
    const grouped = groupColourCards(constrained.products);
    const guarded = applyClassGuard(attempt.query, grouped);
    // A store shelf, the browse shelf and a category listing read as a
    // catalogue: most-viewed first. A comparison interleaves its two sides;
    // every other intent ranks by query match.
    const ranked = attempt.storeShelf || attempt.label === "browse"
      ? [...guarded].sort(
          (a, b) =>
            b.popularity - a.popularity ||
            b.storeCount - a.storeCount ||
            Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) ||
            a.id.localeCompare(b.id),
        )
      : candidates.sideOf && sort === "relevance"
        ? rankComparison(guarded, candidates.sideOf, candidates.sides, attempt.query.category)
        : sortProducts(guarded, sort, attempt.query.accessoryQuery);
    return { ranked: ranked.slice(0, limit), applied: constrained.applied };
  });

  await enrichServed(db, served.ranked, now, sort, dropByOffer, clock);
  return { products: served.ranked, applied: served.applied };
}

async function candidatesFor(
  db: CatalogDb,
  attempt: SearchAttempt,
  brandFilter: string | null,
  now: Date,
  candidateLimit: number,
): Promise<CandidateSet> {
  if (attempt.storeShelf) {
    return {
      rows: await storeCandidateRows(
        db,
        attempt.retailerId as string,
        now,
        candidateLimit,
        attempt.department,
      ),
      sideOf: null,
      sides: 0,
    };
  }
  if (attempt.label === "browse") {
    return {
      rows: await browseCandidateRows(db, now, SEARCH_CANDIDATE_LIMIT, attempt.department),
      sideOf: null,
      sides: 0,
    };
  }
  if (attempt.shelf) {
    return {
      rows: await categoryCandidateRows(
        db,
        attempt.shelf,
        now,
        candidateLimit,
        attempt.retailerId,
        attempt.department,
      ),
      sideOf: null,
      sides: 0,
    };
  }
  const comparison = attempt.query.comparison;
  if (comparison && comparison.length >= 2) {
    // Each side is its own candidate set, so a side the OR tsquery would
    // crowd out still answers. The brand filter stays off: the catalog's own
    // brand field is not reliable enough to hide a side's product ("Sony
    // Bravia" TVs are stored under a different brand label).
    const sets = await Promise.all(
      comparison.map((side) =>
        candidateRows(db, buildSearchQuery(side), null, candidateLimit, true, attempt.department),
      ),
    );
    const sideOf = new Map<string, number>();
    const rows: CandidateRow[] = [];
    sets.forEach((list, sideIndex) => {
      for (const row of list) {
        if (sideOf.has(row.id)) continue;
        sideOf.set(row.id, sideIndex);
        rows.push(row);
      }
    });
    return { rows, sideOf, sides: comparison.length };
  }
  // The trigram read is a whole-catalog similarity scan. It is worth one try
  // for a plain query (a typo may answer), but not once a narrower reading is
  // queued behind this one, and not for a brand the synonym table already
  // resolved: the relaxation ladder answers that case from the brand's own
  // shelf, and repeating the scan per rung cost a zero query seconds.
  const allowTrigram = attempt.label === null && attempt.query.brand === null;
  return {
    rows: await candidateRows(
      db,
      attempt.query,
      brandFilter,
      attempt.label === null ? candidateLimit : Math.min(candidateLimit, 120),
      allowTrigram,
      attempt.department,
    ),
    sideOf: null,
    sides: 0,
  };
}

/**
 * The department the query most likely wants, from the departments of the
 * BEST matches. The candidate SQL hands the rows already ordered by full-text
 * rank, so the head of that list is the query's own reading of the catalog:
 * "air conditioner" leads with split ACs (Electronics), not with a hair
 * conditioner that happens to share a word. A word in the query only decides
 * when the catalog's best matches are too thin to disagree with it, and only
 * when that department has comparable coverage — the substring regex table
 * used to win on the first word it found and put Beauty over Electronics.
 */
function predictDepartmentFromBestMatches(
  rows: readonly CandidateRow[],
  query: SearchQuery,
): string | null {
  // The product TYPE the query names is the strongest department signal: the
  // catalog's best FTS matches for "coffee" are coffee makers (Electronics),
  // but the shopper asked for coffee (Groceries). Ranking on the title head
  // noun keeps the department answer stable while classification catches up.
  const headDepartment = departmentForHeadNoun(queryHeadNoun(query)?.type);
  if (headDepartment && isDepartmentSlug(headDepartment)) return headDepartment;

  // The candidate window's own department spread, not just its first rows:
  // the whole-catalog grouped count this used to read cost 95-143 ms on a
  // model query, and the window carries the same signal.
  const tally = new Map<string, number>();
  for (const row of rows) {
    const department = departmentOf(row.category_slug);
    if (!isDepartmentSlug(department)) continue;
    tally.set(department, (tally.get(department) ?? 0) + 1);
  }
  // A tie is broken on the department slug, never on the candidate window's
  // own order: the same query must predict the same department whatever order
  // the FTS window happened to arrive in. ("air" ties an air fryer with an air
  // freshener; the leader used to flip with the row order.)
  const ranked = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (ranked.length > 0 && ranked[0][1] >= 3) return ranked[0][0];

  // The query's own words name a department ("diapers", "milk"): a word is a
  // stronger signal than the candidate window's own spread, which can be
  // crowded by accessories. The tally leader is the last resort.
  const byWords = departmentIntentOf(query.normalized);
  if (byWords && isDepartmentSlug(byWords)) return byWords;
  return ranked.length > 0 ? ranked[0][0] : null;
}

/** The All chips row, predicted department first, then by match count. */
function departmentChipsOf(
  counts: readonly { department: string; count: number }[],
  predicted: string | null,
): DepartmentChip[] {
  const chips: DepartmentChip[] = [];
  for (const count of counts) {
    if (count.count <= 0 || !isDepartmentSlug(count.department)) continue;
    const department = departmentBySlug(count.department);
    if (!department) continue;
    chips.push({ slug: department.slug, label: department.name, count: count.count });
  }
  return chips.sort(
    (a, b) => Number(b.slug === predicted) - Number(a.slug === predicted) || b.count - a.count,
  );
}

/**
 * The All chips' counts from the SAME served set the page lists, grouped by
 * the department each card was placed in. One pass, no per-department search:
 * the chips row used to run the whole search pipeline 19-25 times per uncached
 * search. A chip can never promise more cards than the page it opens (the
 * scoped read contains every card counted here), and the row can never sum
 * past the total it sits under.
 */
function departmentChipsFromServed(
  products: readonly CatalogSearchProduct[],
): { department: string; count: number }[] {
  const tally = new Map<string, number>();
  for (const product of products) {
    const department = product.department;
    if (!isDepartmentSlug(department)) continue;
    tally.set(department, (tally.get(department) ?? 0) + 1);
  }
  return [...tally.entries()].map(([department, count]) => ({ department, count }));
}

/**
 * Run one catalog search. Read-only; the caller owns the clock.
 */
export async function searchCatalog(
  db: CatalogDb,
  options: CatalogSearchOptions,
): Promise<CatalogSearchResult> {
  const clock = searchClock();
  const now = options.now;
  const limit = Math.min(Math.max(options.limit ?? SEARCH_RESULT_LIMIT, 1), SEARCH_RESULT_LIMIT);
  const sort = options.sort ?? "relevance";

  // A query that names a store is scoped to that store before the synonym
  // table can turn the store word into a category shelf. A store FILTER
  // (`?store=<slug>`) states the same scope by identity: the department page's
  // store chip and the facet's own option must open that store's catalogue,
  // never a name-matched subset of the browse shelf.
  const storeValue = String(options.store ?? "").trim();
  const retailer = await clock.run("scope", () =>
    storeValue
      ? retailerScopeBySlug(db, storeValue, options.query).then(
          (scope) => scope ?? detectRetailerScope(db, options.query),
        )
      : detectRetailerScope(db, options.query),
  );
  const base = retailer ? retailer.remainder : options.query;
  const query = buildSearchQuery(base);

  // The department scope is the product's catalog category, read in SQL on
  // every candidate source. An unknown slug is All, never a guessed scope.
  const requestedDept = String(options.dept ?? "").trim().toLowerCase();
  const dept = isDepartmentSlug(requestedDept) ? requestedDept : null;
  const departmentScope: DepartmentScope = dept;

  // The chips and the prediction both read the one candidate/served set, so
  // an unscoped search costs no whole-catalog grouped count. A scoped search
  // has no chips (the scope is the chip).
  let predictedDepartment = dept;

  const attempts = buildAttempts(query, base, retailer, departmentScope);

  const brandFilters = new Map<string, string | null>();
  let served: ServedShelf | null = null;
  let firstAnswer: ServedShelf | null = null;
  let servedCapped = false;
  for (const attempt of attempts) {
    let brandFilter: string | null = null;
    if (attempt.query.brand) {
      const key = attempt.query.brand;
      if (!brandFilters.has(key)) {
        brandFilters.set(key, await clock.run("scope", () => resolveBrandFilter(db, attempt.query)));
      }
      brandFilter = brandFilters.get(key) ?? null;
    }
    const candidateLimit =
      attempt.query.intent === "model" ? SEARCH_MODEL_CANDIDATE_LIMIT : SEARCH_CANDIDATE_LIMIT;
    clock.countAttempt();
    const candidates = await clock.run("candidates", () =>
      candidatesFor(db, attempt, brandFilter, now, candidateLimit),
    );
    if (candidates.rows.length === 0) continue;
    // The prediction comes from the best matches' own departments, so it is
    // read once, off the first candidate set that can answer. Under All it only
    // reorders the shelf (and leads the chips); a scoped search keeps its scope.
    if (predictedDepartment === null) {
      predictedDepartment = predictDepartmentFromBestMatches(candidates.rows, query);
    }
    // One row past the cap answers "is there more?" exactly: "200+" is
    // printed only when a 201st card exists, never for a shelf that happens to
    // hold exactly the cap.
    const ranked = await rankAttempt(
      db,
      attempt,
      candidates,
      now,
      sort,
      limit + 1,
      clock,
      predictedDepartment,
    );
    const capped = ranked.products.length > limit;
    const answer: ServedShelf = {
      attempt,
      products: capped ? ranked.products.slice(0, limit) : ranked.products,
      applied: ranked.applied,
    };
    if (!firstAnswer) firstAnswer = answer;
    if (answer.products.length > 0) {
      served = answer;
      servedCapped = capped;
      break;
    }
  }

  const chosen = served ?? firstAnswer;
  const resultQuery = chosen?.attempt.query ?? query;
  const products = chosen?.products ?? [];
  const scopedRetailer =
    retailer && (chosen === null || chosen.attempt.retailerId === retailer.id) ? retailer : null;
  const department = departmentBySlug(dept);

  // The chips are counted from the one served set below: "Grocery 87" means
  // 87 of these cards are grocery, and the chip's own page shows at least 87.
  // A store scope is the narrowing (the store facet is the chip): the
  // per-department chips count across every store, so they would advertise
  // numbers this page cannot show.
  const chips =
    dept === null && storeValue === "" && products.length > 0
      ? departmentChipsFromServed(products)
      : [];
  // The coverage count belongs to the query-less store scope (a department
  // page's store chip). A search inside a store, or a query that names one,
  // must state the search count: "lulu rice" opened 12,953 (Lulu's whole
  // grocery catalogue) over 191 rice cards.
  let storeProductTotal: number | null = null;
  if (scopedRetailer && dept !== null && storeValue !== "" && retailer?.storeOnly) {
    storeProductTotal = await clock.run("departments", () =>
      readDepartmentStoreProductCount(db, dept, scopedRetailer.slug).catch(() => null),
    );
  }

  const headNoun = queryHeadNoun(resultQuery)?.type ?? null;
  const topRelevance = products.reduce((best, product) => Math.max(best, product.relevance), 0);
  // A nonsense query answers zero; a typo may answer a trigram neighbour whose
  // relevance sits below the floor. The frontend's no-results state reads this
  // rather than re-deriving a threshold from card titles.
  const hasRelevantResults =
    products.length > 0 &&
    topRelevance >= RELEVANCE_FLOOR &&
    (headNoun !== null || topRelevance >= RELEVANCE_STRONG_FLOOR);
  const facetDepartment =
    dept ?? (predictedDepartment && isDepartmentSlug(predictedDepartment) ? predictedDepartment : null);

  return {
    query: options.query,
    normalized: resultQuery.normalized,
    resolved: resultQuery.resolved,
    intent: resultQuery.intent,
    brand: resultQuery.brand,
    category: resultQuery.category,
    accessoryQuery: resultQuery.accessoryQuery,
    department: department ? { slug: department.slug, label: department.name } : null,
    predictedDepartment,
    departments: chips.length > 0 ? departmentChipsOf(chips, predictedDepartment) : [],
    retailer: scopedRetailer ? { slug: scopedRetailer.slug, name: scopedRetailer.name } : null,
    storeProductTotal,
    constraints: chosen?.applied ?? null,
    expansions: resultQuery.expansions,
    relaxed: chosen?.attempt.label ?? null,
    headNoun,
    relevanceFloor: RELEVANCE_FLOOR,
    topRelevance,
    hasRelevantResults,
    total: products.length,
    /** The cap this read applied, and whether it hit it (more matches exist). */
    readCap: limit,
    readCapped: servedCapped,
    products,
    facets: facetsOf(products, facetDepartment),
    sorts: ["relevance", "price", "drop", "stores"],
    timings: clock.finish(),
  };
}

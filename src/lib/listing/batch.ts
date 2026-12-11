/**
 * The one "next batch" read behind the infinite grids on results, category and
 * Deals (plan §5.3, docs/specs/*).
 *
 * Every surface answers from its own catalog read path — Postgres only, no
 * retailer fetch on the request path — and returns the same JSON shape the
 * client appends: the items for exactly one batch, whether another batch
 * exists, and the total the end line states. `page` means "loaded through N",
 * so batch N is the tail of the same cumulative slice the server render used.
 * That is what makes two batches disjoint without a cursor: the order has a
 * stable id tiebreak (see each view module).
 */
import { catalogDb } from "@/lib/catalog/db";
import { buildCategoryView, parseCategoryParams } from "@/lib/category/view";
import { readCategory } from "@/lib/catalog/categories-read";
import { readDeals } from "@/lib/catalog/deals-read";
import { readStore } from "@/lib/catalog/store-read";
import { buildStoreView } from "@/lib/store/view";
import { paintCards, readCardPaints } from "@/lib/category/paint";
import { isDepartmentSlug } from "@/lib/department-copy";
import { DEALS_PAGE_SIZE, buildDealsView, parseDealsParams } from "@/lib/deals/view";
import { withStoredImages } from "@/lib/images/resolve";
import { carriedProbe } from "@/lib/probe-carry";
import { getResultsSource } from "@/lib/results/data";
import {
  RESULTS_FIRST_BATCH,
  RESULTS_PAGE_SIZE,
  buildResultsView,
  parseResultsParams,
  type ResultsView,
} from "@/lib/results/view";
import { sanitizePage, sanitizeSearchQuery } from "@/lib/search-params";
import { resolveResultsStock } from "@/lib/stock";
import type { Locale } from "@/lib/i18n";

export type ListingBatch = {
  /** Only this batch's rows, in the same order as the cumulative view. */
  items: unknown[];
  page: number;
  loadedThrough: number;
  hasMore: boolean;
  total: number;
  pageSize: number;
};

const EMPTY: ListingBatch = {
  items: [],
  page: 1,
  loadedThrough: 1,
  hasMore: false,
  total: 0,
  pageSize: 0,
};

function rawOf(sp: URLSearchParams): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const [key, value] of sp) raw[key] = value;
  return raw;
}

function localeOf(sp: URLSearchParams): Locale {
  return sp.get("l") === "ar" ? "ar" : "en";
}

/** The tail of a cumulative page slice: rows `loadedThrough` just added. */
function tail<T>(rows: readonly T[], loadedThrough: number, pageSize: number): T[] {
  const end = loadedThrough * pageSize;
  return rows.slice(Math.max(0, end - pageSize), end);
}

/**
 * The results batch is the rows between the previous render and this page's
 * cumulative slice. Page 1 renders only RESULTS_FIRST_BATCH cards, so the
 * first append (page 2) starts after those and carries the rest of batch 1
 * plus batch 2 — no card between them is skipped.
 */
function resultsTail<T>(
  rows: readonly T[],
  loadedThrough: number,
  pageSize: number,
  firstBatch: number,
): T[] {
  const end = loadedThrough * pageSize;
  const start = loadedThrough <= 2 ? Math.min(firstBatch, end) : end - pageSize;
  return rows.slice(Math.max(0, start), end);
}

async function resultsBatch(sp: URLSearchParams, locale: Locale): Promise<ListingBatch> {
  const showOutOfStock = resolveResultsStock(sp.get("stock"), sp.get("oos"));
  const params = parseResultsParams(rawOf(sp), showOutOfStock);
  const query = sanitizeSearchQuery(sp.get("q")) ?? "";
  const page = sanitizePage(sp.get("page"));
  const probe = carriedProbe(sp.get("probe"));
  let view: ResultsView;
  try {
    // The batch endpoint carries the same department scope the page rendered
    // with, so an appended batch cannot drift into another department.
    const scoped = parseResultsParams(rawOf(sp), showOutOfStock);
    const source = await getResultsSource(query, {
      locale,
      dept: scoped.dept,
      store: sp.get("store"),
    });
    const snapshot = await source.final;
    view = await withStoredImages(
      buildResultsView(snapshot, { ...params, query, page }, locale, Date.now(), undefined, probe),
    );
  } catch {
    return { ...EMPTY, page, loadedThrough: page, pageSize: RESULTS_PAGE_SIZE };
  }
  return {
    items: resultsTail(view.cards, view.loadedThrough, view.pageSize, RESULTS_FIRST_BATCH),
    page: view.loadedThrough,
    loadedThrough: view.loadedThrough,
    hasMore: view.hasMore,
    total: view.total,
    pageSize: view.pageSize,
  };
}

async function categoryBatch(sp: URLSearchParams, locale: Locale): Promise<ListingBatch> {
  const slug = (sp.get("slug") ?? "").trim();
  // The batch reader is not a crawlable address, so it is not bounded by the
  // page replay cap: a shopper's pager may legitimately be past page 20.
  const params = parseCategoryParams(rawOf(sp), Number.POSITIVE_INFINITY);
  const page = sanitizePage(sp.get("page"));
  if (!slug) return { ...EMPTY, page, loadedThrough: page, pageSize: 24 };
  try {
    const db = catalogDb();
    const read = await readCategory(db, slug, { now: new Date() });
    if (!read) return { ...EMPTY, page, loadedThrough: page, pageSize: 24 };
    const built = buildCategoryView(read, { ...params, page }, locale, Date.now());
    const paints = await readCardPaints(db, tail(built.cards, built.loadedThrough, built.pageSize).map((card) => card.id), new Date());
    const view = paintCards(built, read.products, paints, locale);
    return {
      items: tail(view.cards, view.loadedThrough, view.pageSize),
      page: view.loadedThrough,
      loadedThrough: view.loadedThrough,
      hasMore: view.hasMore,
      total: view.matchCount,
      pageSize: view.pageSize,
    };
  } catch {
    return { ...EMPTY, page, loadedThrough: page, pageSize: 24 };
  }
}

async function storeBatch(sp: URLSearchParams, locale: Locale): Promise<ListingBatch> {
  const slug = (sp.get("store") ?? "").trim();
  const deptRaw = (sp.get("dept") ?? "").trim().toLowerCase();
  const dept = isDepartmentSlug(deptRaw) ? deptRaw : null;
  // The address carries the store as its identity, not as the store FACET:
  // that facet's values are store display names, so passing the slug through
  // as a filter matched nothing for every store whose slug differs from its
  // name ("lulu" vs "Lulu Hypermarket").
  const raw = rawOf(sp);
  delete raw.store;
  delete raw.surface;
  delete raw.slug;
  // The batch reader is not a crawlable address, so it is not bounded by the
  // page replay cap: a shopper's pager may legitimately be past page 20.
  const params = parseCategoryParams(raw, Number.POSITIVE_INFINITY);
  const page = sanitizePage(sp.get("page"));
  if (!slug) return { ...EMPTY, page, loadedThrough: page, pageSize: 12 };
  try {
    const db = catalogDb();
    const read = await readStore(db, slug, { now: new Date(), dept });
    if (!read) return { ...EMPTY, page, loadedThrough: page, pageSize: 12 };
    const built = buildStoreView(read, { ...params, page }, locale, Date.now(), dept);
    const paints = await readCardPaints(db, tail(built.cards, built.loadedThrough, built.pageSize).map((card) => card.id), new Date());
    const view = paintCards(built, read.products, paints, locale);
    return {
      items: tail(view.cards, view.loadedThrough, view.pageSize),
      page: view.loadedThrough,
      loadedThrough: view.loadedThrough,
      hasMore: view.hasMore,
      total: view.matchCount,
      pageSize: view.pageSize,
    };
  } catch {
    return { ...EMPTY, page, loadedThrough: page, pageSize: 12 };
  }
}

async function dealsBatch(sp: URLSearchParams, locale: Locale): Promise<ListingBatch> {
  const route = sp.get("route") === "/deals" ? "/deals" : "/price-drops";
  const params = parseDealsParams(rawOf(sp));
  const page = sanitizePage(sp.get("page"));
  const now = new Date();
  try {
    const read = await readDeals(catalogDb(), { now, limit: 100, categorySlug: null });
    const view = buildDealsView(read, { ...params, page }, locale, now.getTime(), route);
    return {
      items: tail(view.rows, view.loadedThrough, view.pageSize),
      page: view.loadedThrough,
      loadedThrough: view.loadedThrough,
      hasMore: view.hasMore,
      total: view.matchCount,
      pageSize: view.pageSize,
    };
  } catch {
    return { ...EMPTY, page, loadedThrough: page, pageSize: DEALS_PAGE_SIZE };
  }
}

/** Read one batch for the surface named in `surface`. Never fetches a retailer. */
export async function readListingBatch(sp: URLSearchParams): Promise<ListingBatch> {
  const locale = localeOf(sp);
  switch (sp.get("surface")) {
    case "category":
      return categoryBatch(sp, locale);
    case "deals":
      return dealsBatch(sp, locale);
    case "store":
      return storeBatch(sp, locale);
    default:
      return resultsBatch(sp, locale);
  }
}

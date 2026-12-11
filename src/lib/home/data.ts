/**
 * The ONE data seam behind the home page (REEA-1796).
 *
 * The home page reads the catalog, not a live fan-out: the store count, the
 * retailer panel, the freshness line and the trending rail are all computed
 * from the same Postgres catalog the results shelf reads. That is the honest
 * store list (a store is listed only while it holds a fresh, in-stock Kuwait
 * offer) and it keeps every retailer fetch in the ingest worker.
 *
 * Data rules from docs/specs/home.md §2 are enforced here, not in the
 * renderer:
 *  - Kuwait only: the catalog read admits only enabled KW retailers in KWD.
 *  - Nothing older than 48 h is used for a live price.
 *  - No hand-written offer data. An empty catalog returns zeros/empties and
 *    the page renders the specified EmptyState.
 */
import { cache } from "react";
import { catalogDb } from "@/lib/catalog/db";
import { boundedSet } from "@/lib/bounded-cache";
import { readServingStores, readTrendingProducts, type ServingStores, type TrendingRow } from "@/lib/catalog/stores-read";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";
import { categoryBySlug, categoryMatchesTitle } from "@/lib/categories";
import { displayCardTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { HOME_CATEGORY_SLUGS } from "@/lib/home/categories";
import { localizedAgeFor } from "@/lib/relative-time";
import type { Locale } from "@/lib/i18n";

/** Up to five trending rows. */
const MAX_TRENDING = 5;

export interface HomeTrendingRow {
  rank: number;
  title: string;
  href: string;
  fromPrice: number;
  /** Kuwait stores carrying this product with a fresh in-stock offer. */
  merchantCount: number;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
}

export interface HomePageData {
  /** The true number of Kuwait stores with a fresh in-stock offer. */
  storeCount: number;
  /** Newest offer timestamp behind this page, epoch ms (null = none). */
  updatedAtMs: number | null;
  /** Pre-localised bare age ("just now" / "الآن"), or null when there is no offer. */
  updatedAge: string | null;
  trending: HomeTrendingRow[];
}

/** Committed retailer marks (docs/design/assets/stores/). */
const STORE_MARKS: readonly { match: RegExp; src: string; name: string }[] = [
  { match: /xcite|alghanim/i, src: "/design/stores/store-xcite.svg", name: "Xcite" },
  { match: /eureka/i, src: "/design/stores/store-eureka.svg", name: "eureka" },
  { match: /best|yousifi/i, src: "/design/stores/store-best.svg", name: "Best" },
  { match: /blink/i, src: "/design/stores/store-blink.svg", name: "Blink" },
  { match: /lulu/i, src: "/design/stores/store-lulu.svg", name: "Lulu" },
  { match: /sultan/i, src: "/design/stores/store-sultan-center.svg", name: "Sultan Center" },
  { match: /alpha/i, src: "/design/stores/store-alpha-store.svg", name: "Alpha Store" },
  { match: /jarir/i, src: "/design/stores/store-jarir.svg", name: "Jarir" },
  { match: /\bnoon\b/i, src: "/design/stores/store-noon.svg", name: "noon" },
];

/** The committed retailer mark for a store name; shared with the department
 *  pages' store strip so both surfaces paint the same tile. */
export function markFor(merchant: string): { name: string; markSrc?: string } {
  const hit = STORE_MARKS.find((entry) => entry.match.test(merchant));
  if (hit) return { name: hit.name, markSrc: hit.src };
  // Unknown retailer: the badge falls back to a monogram, never a blank tile.
  return { name: merchant.trim() };
}

/** The committed home category a product title belongs to, or "other". */
export function categorySlugForTitle(title: string): string {
  for (const slug of HOME_CATEGORY_SLUGS) {
    const def = categoryBySlug(slug);
    if (def && categoryMatchesTitle(title, def)) return slug;
  }
  return "other";
}

/** The committed category illustration for a product's own class. */
export function fallbackArtFor(title: string): string {
  const slug = categorySlugForTitle(title);
  return slug === "other" ? "/design/categories/home.svg" : `/design/categories/${slug}.svg`;
}

/** The catalog can hold the same title under two ids; one card per title. */
export function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim();
}


/**
 * The two whole-catalog reads behind the home page, on the same bounded
 * freshness shelf the department and deals surfaces use.
 *
 * They scan every fresh offer (the store count) and every product's stats (the
 * trending rail), and the home page is dynamic, so it used to pay both on every
 * load — including the crawler and bot traffic that is most of it. The shelf is
 * keyed per catalog handle (one in production), bounded, and a stale entry is
 * served while the fresh one loads behind the response.
 */
const HOME_SHELF_CAP = 4;
const homeShelf = new Map<string, { at: number; serving: ServingStores | null; trending: TrendingRow[] }>();
const homeRefreshing = new Set<string>();
const homeDbIds = new WeakMap<object, number>();
let nextHomeDbId = 1;

function homeShelfKey(db: ReturnType<typeof catalogDb>): string {
  let id = homeDbIds.get(db as object);
  if (id === undefined) {
    id = nextHomeDbId++;
    homeDbIds.set(db as object, id);
  }
  return String(id);
}

/** Test helper: drop the home shelf. */
export function resetHomeShelf(): void {
  homeShelf.clear();
  homeRefreshing.clear();
}

async function loadHomeCatalog(
  db: ReturnType<typeof catalogDb>,
  now: Date,
): Promise<{ serving: ServingStores | null; trending: TrendingRow[]; ok: boolean }> {
  // A failed store count is NOT an answer: the page degrades to its empty
  // state for this request, but the shelf must not remember it (see below).
  // A failed trending rail is cosmetic, so it degrades to an empty rail and
  // still shelves the store count it did read.
  const [serving, trending] = await Promise.all([
    readServingStores(db, now).then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const, value: null }),
    ),
    readTrendingProducts(db, now, MAX_TRENDING).catch(() => []),
  ]);
  return { serving: serving.value, trending, ok: serving.ok };
}

/**
 * The shelved home read. Exported for the shelf's own tests: a failed store
 * count is served to this request as null but is never shelved, so the next
 * visitor retries instead of inheriting an empty home page for five minutes.
 */
export async function readHomeCatalog(
  db: ReturnType<typeof catalogDb>,
  nowMs: number,
): Promise<{ serving: ServingStores | null; trending: TrendingRow[] }> {
  const key = homeShelfKey(db);
  const hit = homeShelf.get(key);
  // A shelf is served while it revalidates: only the very first read of a key
  // waits on the scan. An entry older than the fresh window is refreshed
  // behind the response, never in front of it — a hard expiry meant a page hit
  // every few minutes paid the whole scan again.
  if (hit) {
    if (nowMs - hit.at > CRAWL_SHELF_TTL_MS && !homeRefreshing.has(key)) {
      // Past the fresh window: serve the shelf now and revalidate behind the
      // response, so the document never waits on the scans again.
      homeRefreshing.add(key);
      void loadHomeCatalog(db, new Date(nowMs))
        .then((read) => {
          if (!read.ok) return;
          boundedSet(homeShelf, key, { at: Date.now(), serving: read.serving, trending: read.trending }, HOME_SHELF_CAP);
        })
        .catch(() => undefined)
        .finally(() => homeRefreshing.delete(key));
    }
    return { serving: hit.serving, trending: hit.trending };
  }
  const read = await loadHomeCatalog(db, new Date(nowMs));
  // Only a real store count is an answer worth shelving: a failed read returns
  // null here, so the page degrades once and the next request tries again.
  if (read.ok) {
    boundedSet(homeShelf, key, { at: Date.now(), serving: read.serving, trending: read.trending }, HOME_SHELF_CAP);
  }
  return { serving: read.serving, trending: read.trending };
}

/**
 * The home page's data. Cached per request so the freshness line and the hero
 * visual share ONE catalog read, and shelved across requests for a bounded
 * window so the catalog-wide scans are not paid per view.
 *
 * A catalog that cannot be read returns the empty shape: the page then shows
 * its EmptyState instead of inventing a store count or a price.
 */
export const getHomeData = cache(async (locale: Locale): Promise<HomePageData> => {
  const nowMs = Date.now();
  const empty: HomePageData = {
    storeCount: 0,
    updatedAtMs: null,
    updatedAge: null,
    trending: [],
  };

  let db: ReturnType<typeof catalogDb>;
  try {
    db = catalogDb();
  } catch {
    return empty;
  }

  const { serving, trending: trendingRows } = await readHomeCatalog(db, nowMs);
  if (!serving) return empty;

  const trending: HomeTrendingRow[] = trendingRows.map((row, index) => {
    const title = displayCardTitle(
      locale === "ar" ? row.titleAr?.trim() || row.titleEn : row.titleEn,
    );
    return {
      rank: index + 1,
      title,
      href: `/product/${encodeURIComponent(row.slug)}`,
      fromPrice: Number(row.fromPriceKwd),
      merchantCount: row.storeCount,
      imageSrc: proxiedImageSrc(row.imageUrl),
      imageAlt: title,
      fallbackSrc: fallbackArtFor(title),
    };
  });

  if (serving.count === 0 && trending.length === 0) return empty;

  const updatedMs = serving.updatedAt ? Date.parse(serving.updatedAt) : NaN;
  return {
    storeCount: serving.count,
    updatedAtMs: Number.isFinite(updatedMs) ? updatedMs : null,
    updatedAge: Number.isFinite(updatedMs) ? localizedAgeFor(locale, updatedMs, nowMs) : null,
    trending,
  };
});

/** "23" — grouped, deterministic, no Intl on the client. */
export function groupDigits(value: number): string {
  const safe = Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

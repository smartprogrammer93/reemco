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
import { readDeals } from "@/lib/catalog/deals-read";
import { readServingStores, readTrendingProducts } from "@/lib/catalog/stores-read";
import { categoryBySlug, categoryMatchesTitle } from "@/lib/categories";
import { cleanDisplayTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { HOME_CATEGORY_SLUGS } from "@/lib/home/categories";
import { fillHomeCopy, homeCopy, type HomeCopy } from "@/lib/home/copy";
import { localizedAgeFor } from "@/lib/relative-time";
import type { Locale } from "@/lib/i18n";

/** An offer older than this is never used for a price (spec §2). */
export const HOME_MAX_OFFER_AGE_MS = 48 * 60 * 60 * 1000;

/** Up to four deal cards and five trending rows. */
const MAX_DEALS = 4;
const MAX_TRENDING = 5;

export interface HomeDeal {
  productId: string;
  title: string;
  href: string;
  now: number;
  was: number;
  storeName: string;
  storeMarkSrc?: string;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  /** Pre-localised on the server: no clock read during client render. */
  dropLabel: string;
}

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

export interface HomeRetailerMark {
  name: string;
  markSrc?: string;
}

export interface HomePageData {
  /** The true number of Kuwait stores with a fresh in-stock offer. */
  storeCount: number;
  /** Newest offer timestamp behind this page, epoch ms (null = none). */
  updatedAtMs: number | null;
  /** Pre-localised bare age ("just now" / "الآن"), or null when there is no offer. */
  updatedAge: string | null;
  deals: HomeDeal[];
  trending: HomeTrendingRow[];
  retailers: HomeRetailerMark[];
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
 * The rail reads the catalog's validated drops, one card per product title.
 * A retailer compare-at price is never used: `readDeals` only returns rows
 * whose was-price is an observation in our own price_history.
 */
async function catalogDeals(locale: Locale, nowMs: number, copy: HomeCopy): Promise<HomeDeal[]> {
  // The Home strip is a headline, not a ledger: a KD 1.500 case with a big
  // percentage must not lead it. KD 3 of real saving is the floor.
  const readOnce = () =>
    readDeals(catalogDb(), { now: new Date(nowMs), limit: 20, minSavedKwd: 3 });
  let read;
  try {
    read = await readOnce();
  } catch {
    // A cold pool can lose the first connection while the box is under load;
    // one retry keeps a transient miss from reading as "no deals today".
    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      read = await readOnce();
    } catch {
      return [];
    }
  }

  const seen = new Set<string>();
  const deals: HomeDeal[] = [];
  for (const row of read.drops) {
    const title = cleanDisplayTitle(row.product.titleEn);
    const key = normalizeTitleKey(title);
    if (seen.has(key)) continue;
    const now = Number(row.offer.priceKwd);
    const was = Number(row.wasPriceKwd);
    if (!Number.isFinite(now) || !Number.isFinite(was) || now <= 0 || was <= now) continue;
    // H-09: an offer fetched more than 48 h ago never supplies a price.
    const fetchedMs = Date.parse(row.offer.fetchedAt);
    if (!Number.isFinite(fetchedMs) || nowMs - fetchedMs > HOME_MAX_OFFER_AGE_MS) continue;
    seen.add(key);
    const store = markFor(row.offer.retailer.name);
    const dropMs = Date.parse(row.dropObservedAt);
    deals.push({
      productId: row.product.id,
      title,
      href: `/product/${encodeURIComponent(row.product.slug)}`,
      now,
      was,
      storeName: store.name,
      storeMarkSrc: store.markSrc,
      imageSrc: proxiedImageSrc(row.imageUrl),
      imageAlt: title,
      fallbackSrc: fallbackArtFor(title),
      dropLabel: fillHomeCopy(copy.dropSeen, {
        age: Number.isFinite(dropMs) ? localizedAgeFor(locale, dropMs, nowMs) : "—",
      }),
    });
    if (deals.length >= MAX_DEALS) break;
  }
  return deals;
}

/**
 * The home page's data. Cached per request so the freshness line, the hero
 * visual and the live sections share ONE catalog read.
 *
 * A catalog that cannot be read returns the empty shape: the page then shows
 * its EmptyState instead of inventing a store count or a price.
 */
export const getHomeData = cache(async (locale: Locale): Promise<HomePageData> => {
  const copy = homeCopy(locale);
  const nowMs = Date.now();
  const empty: HomePageData = {
    storeCount: 0,
    updatedAtMs: null,
    updatedAge: null,
    deals: [],
    trending: [],
    retailers: [],
  };

  let db: ReturnType<typeof catalogDb>;
  try {
    db = catalogDb();
  } catch {
    return empty;
  }

  const now = new Date(nowMs);
  const [serving, trendingRows, deals] = await Promise.all([
    readServingStores(db, now).catch(() => null),
    readTrendingProducts(db, now, MAX_TRENDING).catch(() => []),
    catalogDeals(locale, nowMs, copy),
  ]);
  if (!serving) return empty;

  const retailers = serving.stores.map((store) => markFor(store.name));
  const trending: HomeTrendingRow[] = trendingRows.map((row, index) => {
    const title = cleanDisplayTitle(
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

  if (serving.count === 0 && deals.length === 0 && trending.length === 0) return empty;

  const updatedMs = serving.updatedAt ? Date.parse(serving.updatedAt) : NaN;
  return {
    storeCount: serving.count,
    updatedAtMs: Number.isFinite(updatedMs) ? updatedMs : null,
    updatedAge: Number.isFinite(updatedMs) ? localizedAgeFor(locale, updatedMs, nowMs) : null,
    deals,
    trending,
    retailers,
  };
});

/** "23" — grouped, deterministic, no Intl on the client. */
export function groupDigits(value: number): string {
  const safe = Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

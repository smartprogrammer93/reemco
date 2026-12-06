/**
 * The ONE data seam behind the home page (REEA-1796).
 *
 * The board's direction is explicit: build on today's data path, behind a
 * small data-access function, so switching to the catalog search API
 * (REEA-1787) later is a one-file change. This is that file. The page and
 * every home component consume `HomePageData`; nothing else knows whether the
 * rows came from a live fan-out or the catalog.
 *
 * Today's implementation:
 *  - deals come from the catalog's validated-drop read (`readDeals`), so a
 *    was-price is always an observation in our own `price_history`; a
 *    retailer's compare-at claim never reaches the rail;
 *  - freshness, trending and the retailer panel fold the same admitted live
 *    collection the old home page ran (one staged fan-out per hero chip).
 *
 * Data rules from docs/specs/home.md §2 are enforced here, not in the
 * renderer:
 *  - Kuwait only: an offer counts only when its own currency is KWD, which is
 *    the market tag the adapters derive (lib/market.ts). No SAR/EGP/AED price
 *    can reach a shopper block.
 *  - Nothing older than 48 h is used for a live price.
 *  - No hand-written offer data. An empty fold returns zeros/empties and the
 *    page renders the specified EmptyState.
 */
import { cache } from "react";
import { after } from "next/server";
import {
  collectLiveResultsStagedAdmitted,
  type LiveSearchStages,
} from "@/lib/collect/live-search";
import { readRetiredLanes } from "@/lib/collect/lane-health";
import { catalogDb } from "@/lib/catalog/db";
import { readDeals } from "@/lib/catalog/deals-read";
import { categoryBySlug, categoryMatchesTitle } from "@/lib/categories";
import { cleanDisplayTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { HOME_CATEGORY_SLUGS } from "@/lib/home/categories";
import { fillHomeCopy, homeCopy, type HomeCopy } from "@/lib/home/copy";
import { offerMarket } from "@/lib/market";
import { localizedAgeFor, localizedUpdatedFor } from "@/lib/relative-time";
import type { Locale } from "@/lib/i18n";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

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
  /** Kuwait stores carrying this product in this load. */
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
  /** Kuwait retailers that answered this load with a priced offer. */
  storeCount: number;
  /** Newest offer timestamp behind this page, epoch ms (null = none). */
  updatedAtMs: number | null;
  /** Pre-localised "updated …" phrase, or null when there is no offer. */
  updatedLabel: string | null;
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

function markFor(merchant: string): { name: string; markSrc?: string } {
  const hit = STORE_MARKS.find((entry) => entry.match.test(merchant));
  if (hit) return { name: hit.name, markSrc: hit.src };
  // Unknown retailer: the badge falls back to a monogram, never a blank tile.
  return { name: merchant.trim() };
}

/** KWD-space amount the shopper pays; the same figure the results shelf uses. */
function kwdPrice(offer: PriceOffer): number | null {
  const amount = offer.effectivePrice ?? offer.price;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return amount;
}

/** True when this offer may appear on the Kuwait home page at all. */
export function isUsableOffer(offer: PriceOffer): boolean {
  if (!offer.inStock) return false;
  if (offerMarket(offer.currency) !== "KW") return false;
  return kwdPrice(offer) !== null;
}

export function isFresh(product: NormalizedProduct, nowMs: number): boolean {
  const stamp = product.scrapedAtEpochMs ?? (product.scrapedAt ? Date.parse(product.scrapedAt) : NaN);
  if (!Number.isFinite(stamp)) return true; // a live run without a stamp is this load's answer
  return nowMs - stamp <= HOME_MAX_OFFER_AGE_MS;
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

function productHref(productId: string): string {
  return `/product/${encodeURIComponent(productId)}`;
}

export interface FoldedProduct {
  product: NormalizedProduct;
  offers: { offer: PriceOffer; price: number }[];
  cheapest: number;
  merchantCount: number;
  scrapedAtMs: number | null;
}

/** Fold one run's products down to the Kuwait offers this page may use. */
export function foldRun(products: readonly NormalizedProduct[], nowMs: number): FoldedProduct[] {
  const out: FoldedProduct[] = [];
  for (const product of products) {
    if (!isFresh(product, nowMs)) continue;
    const offers: { offer: PriceOffer; price: number }[] = [];
    const merchants = new Set<string>();
    for (const offer of product.offers ?? []) {
      if (!isUsableOffer(offer)) continue;
      const price = kwdPrice(offer);
      if (price === null) continue;
      offers.push({ offer, price });
      merchants.add(offer.merchant.trim().toLowerCase());
    }
    if (offers.length === 0) continue;
    const cheapest = Math.min(...offers.map((row) => row.price));
    const stamp = product.scrapedAtEpochMs ?? (product.scrapedAt ? Date.parse(product.scrapedAt) : NaN);
    out.push({
      product,
      offers,
      cheapest,
      merchantCount: merchants.size,
      scrapedAtMs: Number.isFinite(stamp) ? stamp : null,
    });
  }
  return out;
}

/**
 * The rail reads the catalog's validated drops, one card per product title.
 * A retailer compare-at price is never used: `readDeals` only returns rows
 * whose was-price is an observation in our own price_history.
 */
async function catalogDeals(locale: Locale, nowMs: number, copy: HomeCopy): Promise<HomeDeal[]> {
  const readOnce = () => readDeals(catalogDb(), { now: new Date(nowMs), limit: 20 });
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
 * Trending spread across the hero chips' runs: one row per chip, then the
 * best remaining rows. The chips are the shopper's own demand, so the rail
 * shows the class each chip surfaced (phone, air fryer, gaming, washing
 * machine) instead of five variants of one phone.
 */
interface RunRow extends FoldedProduct {
  runIndex: number;
}

function spreadTrending(rows: RunRow[]): FoldedProduct[] {
  const byRun = new Map<number, FoldedProduct[]>();
  for (const row of rows) {
    const list = byRun.get(row.runIndex);
    if (list) list.push(row);
    else byRun.set(row.runIndex, [row]);
  }

  const orderedRuns = [...byRun.values()]
    .map((list) => {
      const byTitle = new Map<string, FoldedProduct>();
      for (const row of list) {
        const title = normalizeTitleKey(cleanDisplayTitle(row.product.title));
        const existing = byTitle.get(title);
        if (!existing || row.merchantCount > existing.merchantCount) byTitle.set(title, row);
      }
      return [...byTitle.values()].sort(
        (a, b) => b.merchantCount - a.merchantCount || a.cheapest - b.cheapest,
      );
    })
    .sort((a, b) => b[0].merchantCount - a[0].merchantCount || a[0].cheapest - b[0].cheapest);

  const picked: FoldedProduct[] = [];
  const seen = new Set<string>();
  for (const list of orderedRuns) {
    const row = list.find((r) => !seen.has(normalizeTitleKey(cleanDisplayTitle(r.product.title))));
    if (!row) continue;
    seen.add(normalizeTitleKey(cleanDisplayTitle(row.product.title)));
    picked.push(row);
    if (picked.length >= MAX_TRENDING) return picked;
  }

  const remaining = rows
    .filter((r) => !seen.has(normalizeTitleKey(cleanDisplayTitle(r.product.title))))
    .sort((a, b) => b.merchantCount - a.merchantCount || a.cheapest - b.cheapest);
  for (const row of remaining) {
    const key = normalizeTitleKey(cleanDisplayTitle(row.product.title));
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(row);
    if (picked.length >= MAX_TRENDING) break;
  }
  return picked;
}

/**
 * The home page's data. Cached per request so the freshness line and the
 * live sections share ONE fan-out (the same discipline the old page used).
 */
export const getHomeData = cache(async (locale: Locale): Promise<HomePageData> => {
  const copy = homeCopy(locale);
  const nowMs = Date.now();
  const empty: HomePageData = {
    storeCount: 0,
    updatedAtMs: null,
    updatedLabel: null,
    deals: [],
    trending: [],
    retailers: [],
  };

  // The hero chips are the shopper's own demand: one admitted run each, the
  // same staged collection the results page runs. The catalog deal read runs
  // beside it; it never touches a retailer.
  let retiredLanes: string[] = [];
  try {
    retiredLanes = await readRetiredLanes();
  } catch {
    retiredLanes = [];
  }

  const runs: LiveSearchStages[] = [];
  const [snapshots, deals] = await Promise.all([
    Promise.all(
      copy.chips.map(async (query) => {
        try {
          const stages = await collectLiveResultsStagedAdmitted(query, { retiredLanes });
          runs.push(stages);
          return await stages.final;
        } catch {
          return null;
        }
      }),
    ),
    catalogDeals(locale, nowMs, copy),
  ]);
  // Keep the late hops alive behind the response, exactly like the old home
  // page did: the converged answer is what warms the next load.
  after(async () => {
    await Promise.all(runs.map((run) => run.allSettled));
  });

  const folded: RunRow[] = [];
  const merchants = new Map<string, number>();
  let newestStamp: number | null = null;
  for (const [index, snapshot] of snapshots.entries()) {
    if (!snapshot) continue;
    for (const row of foldRun(snapshot.products ?? [], nowMs)) {
      folded.push({ ...row, runIndex: index });
      for (const { offer } of row.offers) {
        const key = offer.merchant.trim();
        merchants.set(key, (merchants.get(key) ?? 0) + 1);
      }
      if (row.scrapedAtMs !== null && (newestStamp === null || row.scrapedAtMs > newestStamp)) {
        newestStamp = row.scrapedAtMs;
      }
    }
  }

  if (folded.length === 0 && deals.length === 0) return empty;

  const trending: HomeTrendingRow[] = spreadTrending(folded).map((row, index) => {
    const title = cleanDisplayTitle(row.product.title);
    return {
      rank: index + 1,
      title,
      href: productHref(row.product.productId),
      fromPrice: row.cheapest,
      merchantCount: row.merchantCount,
      imageSrc: proxiedImageSrc(row.product.image),
      imageAlt: title,
      fallbackSrc: fallbackArtFor(title),
    };
  });

  // Retailer panel: EVERY Kuwait store behind this load, mark or monogram,
  // deduped by the name the badge would show. The heading count is the number
  // of badges actually rendered.
  const retailers: HomeRetailerMark[] = [];
  const seenRetailers = new Set<string>();
  for (const [merchant] of [...merchants.entries()].sort((a, b) => b[1] - a[1])) {
    const mark = markFor(merchant);
    if (!mark.name) continue;
    const key = mark.name.toLowerCase();
    if (seenRetailers.has(key)) continue;
    seenRetailers.add(key);
    retailers.push(mark);
  }

  return {
    storeCount: retailers.length,
    updatedAtMs: newestStamp,
    updatedLabel:
      newestStamp !== null ? localizedUpdatedFor(locale, newestStamp, nowMs) : null,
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

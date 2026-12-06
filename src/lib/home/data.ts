/**
 * The ONE data seam behind the home page (REEA-1796).
 *
 * The board's direction is explicit: build on today's data path, behind a
 * small data-access function, so switching to the catalog search API
 * (REEA-1787) later is a one-file change. This is that file. The page and
 * every home component consume `HomePageData`; nothing else knows whether the
 * rows came from a live fan-out or the catalog.
 *
 * Today's implementation runs the same admitted live collection the old home
 * page ran (one staged fan-out per hero chip) and folds the answer into the
 * home contract. Data rules from docs/specs/home.md §2 are enforced here, not
 * in the renderer:
 *  - Kuwait only: an offer counts only when its own currency is KWD, which is
 *    the market tag the adapters derive (lib/market.ts). No SAR/EGP/AED price
 *    can reach a shopper block.
 *  - Nothing older than 48 h is used. A live run stamps `scrapedAt` at
 *    collection time, so this is a guard for a future catalog read, not a
 *    filter that silently empties today's page.
 *  - No hand-written offer data. An empty fold returns zeros/empties and the
 *    page renders the specified EmptyState.
 *
 * `was` prices: until `price_history` exists there is no stored observation
 * to validate against, so a drop is only shown when the offer's own
 * compare-at price is above the current price by at least 5 %. When the
 * catalog lands, this fold reads `price_history` instead — same shape.
 */
import { cache } from "react";
import { after } from "next/server";
import {
  collectLiveResultsStagedAdmitted,
  type LiveSearchStages,
} from "@/lib/collect/live-search";
import { readRetiredLanes } from "@/lib/collect/lane-health";
import { categoryBySlug, categoryMatchesTitle } from "@/lib/categories";
import { cleanDisplayTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { HOME_CATEGORY_SLUGS } from "@/lib/home/categories";
import { fillHomeCopy, homeCopy } from "@/lib/home/copy";
import { offerMarket } from "@/lib/market";
import { localizedAgeFor, localizedUpdatedFor } from "@/lib/relative-time";
import type { Locale } from "@/lib/i18n";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

/** An offer older than this is never used for a price (spec §2). */
export const HOME_MAX_OFFER_AGE_MS = 48 * 60 * 60 * 1000;

/** A drop is only shown when it clears this floor; noise is not a deal. */
const MIN_DROP_PERCENT = 5;

/** Up to four deal cards, five trending rows, six retailer marks. */
const MAX_DEALS = 4;
const MAX_TRENDING = 5;
const MAX_RETAILER_MARKS = 6;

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

/** The committed category illustration for a product's own class. */
export function fallbackArtFor(title: string): string {
  for (const slug of HOME_CATEGORY_SLUGS) {
    const def = categoryBySlug(slug);
    if (def && categoryMatchesTitle(title, def)) {
      return `/design/categories/${slug}.svg`;
    }
  }
  return "/design/categories/home.svg";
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

interface DropCandidate {
  now: number;
  was: number;
  store: string;
  percent: number;
}

export function dropCandidate(row: FoldedProduct): DropCandidate | null {
  let best: { now: number; was: number; store: string; percent: number } | null = null;
  for (const { offer, price } of row.offers) {
    const was = offer.wasPrice;
    if (!Number.isFinite(was) || was === undefined || was <= price) continue;
    const percent = Math.round((1 - price / was) * 100);
    if (percent < MIN_DROP_PERCENT) continue;
    if (!best || percent > best.percent) {
      best = { now: price, was, store: offer.merchant, percent };
    }
  }
  return best;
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
  // same staged collection the results page runs.
  let retiredLanes: string[] = [];
  try {
    retiredLanes = await readRetiredLanes();
  } catch {
    retiredLanes = [];
  }

  const runs: LiveSearchStages[] = [];
  const snapshots = await Promise.all(
    copy.chips.map(async (query) => {
      try {
        const stages = await collectLiveResultsStagedAdmitted(query, { retiredLanes });
        runs.push(stages);
        return await stages.final;
      } catch {
        return null;
      }
    }),
  );
  // Keep the late hops alive behind the response, exactly like the old home
  // page did: the converged answer is what warms the next load.
  after(async () => {
    await Promise.all(runs.map((run) => run.allSettled));
  });

  const folded: FoldedProduct[] = [];
  const merchants = new Map<string, number>();
  let newestStamp: number | null = null;
  for (const snapshot of snapshots) {
    if (!snapshot) continue;
    for (const row of foldRun(snapshot.products ?? [], nowMs)) {
      folded.push(row);
      for (const { offer } of row.offers) {
        const key = offer.merchant.trim();
        merchants.set(key, (merchants.get(key) ?? 0) + 1);
      }
      if (row.scrapedAtMs !== null && (newestStamp === null || row.scrapedAtMs > newestStamp)) {
        newestStamp = row.scrapedAtMs;
      }
    }
  }

  if (folded.length === 0) return empty;

  // Deals: one card per product, biggest validated drop first.
  const seenProducts = new Set<string>();
  const deals: HomeDeal[] = [];
  const rankedDrops = folded
    .map((row) => ({ row, drop: dropCandidate(row) }))
    .filter((entry): entry is { row: FoldedProduct; drop: DropCandidate } => entry.drop !== null)
    .sort((a, b) => b.drop.percent - a.drop.percent);
  for (const { row, drop } of rankedDrops) {
    if (deals.length >= MAX_DEALS) break;
    const { product } = row;
    if (seenProducts.has(product.productId)) continue;
    seenProducts.add(product.productId);
    const title = cleanDisplayTitle(product.title);
    const store = markFor(drop.store);
    deals.push({
      productId: product.productId,
      title,
      href: productHref(product.productId),
      now: drop.now,
      was: drop.was,
      storeName: store.name,
      storeMarkSrc: store.markSrc,
      imageSrc: proxiedImageSrc(product.image),
      imageAlt: title,
      fallbackSrc: fallbackArtFor(title),
      dropLabel: fillHomeCopy(copy.dropSeen, {
        age: row.scrapedAtMs !== null ? localizedAgeFor(locale, row.scrapedAtMs, nowMs) : "—",
      }),
    });
  }

  // Trending: most compared first (distinct Kuwait stores), then cheapest.
  const byTitle = new Map<string, FoldedProduct>();
  for (const row of folded) {
    const title = cleanDisplayTitle(row.product.title).toLowerCase();
    const existing = byTitle.get(title);
    if (!existing || row.merchantCount > existing.merchantCount) byTitle.set(title, row);
  }
  const trending: HomeTrendingRow[] = [...byTitle.values()]
    .sort((a, b) => b.merchantCount - a.merchantCount || a.cheapest - b.cheapest)
    .slice(0, MAX_TRENDING)
    .map((row, index) => {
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

  // Retailer panel: the marks of the Kuwait stores that answered this load.
  const retailers: HomeRetailerMark[] = [...merchants.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([merchant]) => markFor(merchant))
    .filter((mark) => mark.markSrc !== undefined)
    .slice(0, MAX_RETAILER_MARKS);

  return {
    storeCount: merchants.size,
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

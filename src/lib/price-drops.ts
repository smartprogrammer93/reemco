/**
 * REEA-1647 — the live markdown listing behind `/price-drops`.
 *
 * The site's own "All price drops" navigation used to point at
 * `/results?q=price drop`, a SEARCH for the words "price drop" that the
 * relevance gate correctly answered with "0 results". This module is the
 * missing destination: it projects the same live retailer snapshots the
 * results/category pages already collect into one listing of offers whose
 * own retailer listing carried a compare-at price above its current price.
 *
 * There is no bundled catalogue and no stored price here. Every row comes
 * from an adapter answer in THIS load; `savingsFor` is the same arithmetic
 * the results cards and PDP rows use, so a row's "was" and saving figures
 * agree with the rest of the site. Empty / no-response / partial states are
 * explicit so the route can say so in words instead of painting a dead shelf.
 *
 * Market policy: the home market is Kuwait. Kuwait-storefront markdowns lead;
 * if this load found none, the builder falls back to the labelled cross-market
 * rows rather than showing an empty page. The UI states that fallback.
 *
 * Pure and client-safe: no I/O, no clock read. The caller supplies the
 * snapshots and the row renderer supplies its one baked `nowMs`.
 */
import type { LiveSearchResult } from "@/lib/collect/coverage";
import { CATEGORY_SURFACES } from "@/lib/categories";
import { formatPrimaryPrice, toKwdNumeric } from "@/lib/format";
import type { Locale } from "@/lib/i18n";
import { HOME_MARKET, isCrossMarketOffer } from "@/lib/market";
import { savingsFor, type OfferSavings } from "@/lib/savings";

/**
 * The live shopper queries this surface fans out over at request time.
 *
 * These are navigation SEEDS, exactly like the category registry's seed terms:
 * plain shopper queries dispatched through the normal live collection path.
 * They are chosen because they are broad, high-intent terms the measured
 * retailer lanes answer with marked-down stock (iPhone, Galaxy, laptop,
 * headphones, TV). Nothing about the products is bundled; the rows are this
 * load's own answers.
 */
export const PRICE_DROP_QUERIES = [
  "iphone",
  "samsung galaxy",
  "laptop",
  "headphones",
  "tv",
] as const;

/** Bounded listing size: enough to browse, bounded enough to paint quickly. */
export const PRICE_DROP_LISTING_CAP = 24;

export interface PriceDropSnapshot {
  query: string;
  snap: LiveSearchResult | null;
}

export interface PriceDropItem {
  productId: string;
  title: string;
  image?: string;
  merchant: string;
  currentPrice: number;
  currency: string;
  /** The retailer's own compare-at baseline, current price and saving. */
  savings: OfferSavings;
  checkedAt?: string;
  checkedAtEpochMs?: number;
  href: string;
  /** True when this row's storefront market is not the home market. */
  crossMarket: boolean;
}

export type PriceDropListingStatus = "live" | "empty" | "no-response";

export interface PriceDropListing {
  status: PriceDropListingStatus;
  items: PriceDropItem[];
  /** Every deduped markdown candidate this load found (before the cap). */
  totalDrops: number;
  /** Every offer seen across the seed runs, markdown or not. */
  offersSeen: number;
  /** Retailers represented by the painted rows. */
  retailers: string[];
  queries: string[];
  /** True when a seed run could not answer or finalized at its budget. */
  partial: boolean;
  /** True when the listing paints cross-market rows because KW had none. */
  crossMarketFallback: boolean;
  collectedAt?: string;
  collectedAtEpochMs?: number;
}

function productHref(productId: string): string {
  return `/product/${encodeURIComponent(productId)}`;
}

function kwdSavingsOf(item: PriceDropItem): number {
  return toKwdNumeric(item.savings.amount, item.savings.currency);
}

function newestStamp(snapshots: readonly PriceDropSnapshot[]): {
  collectedAt?: string;
  collectedAtEpochMs?: number;
} {
  let best: number | null = null;
  let iso: string | undefined;
  for (const { snap } of snapshots) {
    if (!snap) continue;
    const epoch = snap.collectedAtEpochMs ?? Date.parse(snap.collectedAt ?? "");
    if (!Number.isFinite(epoch)) continue;
    if (best == null || epoch > best) {
      best = epoch;
      iso = snap.collectedAt ?? new Date(epoch).toISOString();
    }
  }
  return best == null ? {} : { collectedAt: iso, collectedAtEpochMs: best };
}

/**
 * Build the listing from this load's snapshots.
 *
 * One row per (product, retailer): if the same product carries several
 * markdown listings at one retailer, the largest saving wins. Candidates are
 * deduped across seed terms, so the same product answered by two queries is
 * painted once. Ordering is by the KWD-space saving (the site's comparison
 * basis), then freshness, then title — deterministic for a given snapshot set.
 */
export function buildPriceDropListing(
  snapshots: readonly PriceDropSnapshot[],
): PriceDropListing {
  const queries = snapshots.map(({ query }) => query);
  const partial = snapshots.some(({ snap }) => !snap || snap.settled === false);
  const stamp = newestStamp(snapshots);

  let offersSeen = 0;
  const bestByProductMerchant = new Map<string, PriceDropItem>();
  for (const { snap } of snapshots) {
    if (!snap) continue;
    for (const product of snap.products) {
      for (const offer of product.offers) {
        offersSeen += 1;
        const savings =
          offer.savings ??
          savingsFor({
            merchant: offer.merchant,
            price: offer.price,
            currency: offer.currency,
            url: offer.url,
            wasPrice: offer.wasPrice,
            collectedAt: offer.collectedAt,
          });
        if (!savings) continue;
        const candidate: PriceDropItem = {
          productId: product.productId,
          title: product.title,
          ...(product.image ? { image: product.image } : {}),
          merchant: offer.merchant,
          currentPrice: offer.price,
          currency: offer.currency,
          savings,
          ...(offer.collectedAt ? { checkedAt: offer.collectedAt } : {}),
          ...(offer.collectedAtEpochMs != null
            ? { checkedAtEpochMs: offer.collectedAtEpochMs }
            : {}),
          href: productHref(product.productId),
          crossMarket: isCrossMarketOffer(offer, HOME_MARKET),
        };
        const key = `${product.productId}|${offer.merchant}`;
        const current = bestByProductMerchant.get(key);
        if (
          !current ||
          kwdSavingsOf(candidate) > kwdSavingsOf(current) ||
          (kwdSavingsOf(candidate) === kwdSavingsOf(current) &&
            (candidate.checkedAtEpochMs ?? 0) > (current.checkedAtEpochMs ?? 0))
        ) {
          bestByProductMerchant.set(key, candidate);
        }
      }
    }
  }

  const all = [...bestByProductMerchant.values()].sort(
    (a, b) =>
      kwdSavingsOf(b) - kwdSavingsOf(a) ||
      (b.checkedAtEpochMs ?? 0) - (a.checkedAtEpochMs ?? 0) ||
      a.title.localeCompare(b.title),
  );
  const local = all.filter((item) => !item.crossMarket);
  const cross = all.filter((item) => item.crossMarket);
  const crossMarketFallback = local.length === 0 && cross.length > 0;
  const candidates = local.length > 0 ? local : cross;
  const items = candidates.slice(0, PRICE_DROP_LISTING_CAP);

  const allNull = snapshots.length === 0 || snapshots.every(({ snap }) => !snap);
  const status: PriceDropListingStatus =
    allNull
      ? "no-response"
      : items.length > 0
        ? "live"
        : "empty";

  return {
    status,
    items,
    totalDrops: candidates.length,
    offersSeen,
    retailers: [...new Set(items.map((item) => item.merchant))],
    queries,
    partial,
    crossMarketFallback,
    ...stamp,
  };
}

/* ---- Copy for the listing and its calm states. ---- */

export interface PriceDropCopy {
  kicker: string;
  title: string;
  blurb: string;
  liveNote: string;
  countLine: string;
  countOne: string;
  moreDrops: string;
  method: string;
  partialNote: string;
  crossMarketNote: string;
  unreachableNote: string;
  emptyTitle: string;
  emptyBody: string;
  noResponseTitle: string;
  noResponseBody: string;
  browseCategories: string;
  browseAll: string;
  wasLabel: string;
  saveLabel: string;
  liveLabel: string;
  retry: string;
  breadcrumb: string;
  home: string;
}

const enCopy: PriceDropCopy = {
  kicker: "Live markdowns",
  title: "Price drops right now",
  blurb:
    "Every row is a retailer listing that carried a struck price above its current price in this load. The current price, the was price and the saving are shown together.",
  liveNote: "Checked live just now across {terms}. No cached catalogue.",
  countLine: "{n} price drops from {m} Kuwait stores",
  countOne: "1 price drop from {m} Kuwait stores",
  moreDrops: "+{n} more markdowns",
  method: "Built from live retailer offers at query time — no bundled catalogue.",
  partialNote: "Some retailer lanes didn't answer this load; this listing shows the markdowns that did.",
  crossMarketNote:
    "No Kuwait markdowns this load — showing marked-down offers from other storefronts, labelled with their own currency.",
  unreachableNote: "Not reached from this egress: {names}.",
  emptyTitle: "No price drops right now",
  emptyBody:
    "We checked the retailers live just now and found no marked-down offers. Pick a category or browse all products — the next check runs when you open one.",
  noResponseTitle: "We couldn't reach the retailers",
  noResponseBody:
    "No cached snapshot is shown. Try again in a moment, or browse a category.",
  browseCategories: "Browse categories",
  browseAll: "All products",
  wasLabel: "was",
  saveLabel: "save",
  liveLabel: "live",
  retry: "Check again",
  breadcrumb: "Price drops",
  home: "Home",
};

const arCopy: PriceDropCopy = {
  kicker: "انخفاضات مباشرة",
  title: "انخفاضات الأسعار الآن",
  blurb:
    "كل صف هو عرض متجر يحمل سعرًا مشطوبًا أعلى من سعره الحالي في هذه الجولة. يظهر السعر الحالي وسعر ما قبل التخفيض ومقدار التوفير معًا.",
  liveNote: "فُحصت مباشرة الآن عبر {terms}. لا توجد قائمة مخزَّنة.",
  countLine: "{n} انخفاض سعر من {m} متجر في الكويت",
  countOne: "انخفاض سعر واحد من {m} متجر في الكويت",
  moreDrops: "+{n} انخفاضًا آخر",
  method: "مبني من عروض المتاجر المباشرة لحظة الطلب — بلا قائمة مجمّدة.",
  partialNote: "لم تجب بعض مسارات المتاجر في هذه الجولة؛ يعرض هذا التصنيف الانخفاضات التي وصلت.",
  crossMarketNote:
    "لا توجد انخفاضات كويتية في هذه الجولة — تُعرض عروض مخفَّضة من متاجر أخرى بعملاتها الخاصة.",
  unreachableNote: "لم يُوصل إليها من هذه الشبكة: {names}.",
  emptyTitle: "لا توجد انخفاضات أسعار الآن",
  emptyBody:
    "فحصنا المتاجر مباشرة الآن ولم نجد عروضًا مخفَّضة. اختر فئة أو تصفح كل المنتجات — يبدأ الفحص التالي عند فتحه.",
  noResponseTitle: "تعذّر الوصول إلى المتاجر",
  noResponseBody: "لا تُعرض نسخة مخزَّنة. حاول بعد قليل، أو تصفح فئة.",
  browseCategories: "تصفح الفئات",
  browseAll: "كل المنتجات",
  wasLabel: "كان",
  saveLabel: "وفّر",
  liveLabel: "مباشر",
  retry: "افحص مرة أخرى",
  breadcrumb: "انخفاضات الأسعار",
  home: "الرئيسية",
};

export function priceDropCopy(locale: Locale): PriceDropCopy {
  return locale === "ar" ? arCopy : enCopy;
}

/** The fixed browse taxonomy, so the empty/no-response state always has a path out. */
export const PRICE_DROP_BROWSE_CATEGORIES = CATEGORY_SURFACES.map((surface) => ({
  slug: surface.slug,
  label: surface.label,
  href: `/c/${surface.slug}`,
}));

/** The formatted row figures the renderer prints, derived once per row. */
export function priceDropFigures(item: PriceDropItem, locale: Locale) {
  return {
    current: formatPrimaryPrice(item.currentPrice, item.currency, locale).label,
    struck: formatPrimaryPrice(item.savings.struckPrice, item.savings.currency, locale).label,
    saved: formatPrimaryPrice(item.savings.amount, item.savings.currency, locale).label,
  };
}

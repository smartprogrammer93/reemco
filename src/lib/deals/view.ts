/**
 * The ONE view model behind `/deals` and `/price-drops` (plan §5.3 item 4,
 * docs/specs/deals.md). Both routes render this view from the same catalog
 * read, so they cannot show different validated sets (D-10).
 *
 * Every was-price comes from `readDeals`, which only returns rows whose
 * higher price is an observation in our own `price_history` within 30 days.
 * A retailer's compare-at strikethrough is never imported. Kuwait only, KWD
 * only, one row per product (its biggest validated drop).
 *
 * Pure: the caller passes the one server clock read (`nowMs`) and every
 * relative label is derived from it here, on the server. No client render
 * reads a clock or formats a locale (React #418 rule).
 */
import { cleanDisplayTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { categoryArtOf, retailerMarkSrc } from "@/lib/results/view";
import { localizedAgeFor, localizedUpdatedFor } from "@/lib/relative-time";
import { discountPercent } from "@/components/ds/format";
import { dealsCopy, dropCountLabel, fillDealsCopy } from "@/lib/deals/copy";
import type { Locale } from "@/lib/i18n";
import type { DealCategoryChip, DealRow, DealsRead } from "@/lib/catalog/deals-read";

export interface DealsRowView {
  productId: string;
  title: string;
  href: string;
  store: { name: string; markSrc?: string };
  now: number;
  was: number;
  dropPercent: number;
  badge: string;
  /** "Drop seen 3 h ago" — pre-localised on the server. */
  dropLabel: string;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
}

export interface DealsChip {
  slug: string;
  label: string;
  count: number;
  href: string;
  active: boolean;
}

export interface DealsView {
  locale: Locale;
  route: string;
  h1: string;
  line: string;
  rows: DealsRowView[];
  chips: DealsChip[];
  activeCategory: string | null;
  /** The whole validated set, before any category filter (D-12). */
  total: number;
  freshnessLabel: string;
  viewAllHref: string;
  viewAllLabel: string;
  validationTitle: string;
  validationBody: string;
  emptyTitle: string;
  emptyBody: string;
  emptyAction: string;
  browseCategories: string;
  empty: boolean;
}

export interface DealsParams {
  category: string | null;
  all: boolean;
}

export function parseDealsParams(
  raw: Record<string, string | string[] | undefined>,
): DealsParams {
  const categoryRaw = typeof raw.category === "string" ? raw.category.trim() : "";
  return {
    category: categoryRaw || null,
    all: raw.all === "1" || raw.all === "true",
  };
}

/** Rows on the first view; "View all" reveals the rest up to the read cap. */
export const DEALS_PAGE_SIZE = 12;

export function dealsHref(
  route: string,
  input: { category?: string | null; all?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (input.category) params.set("category", input.category);
  if (input.all) params.set("all", "1");
  const qs = params.toString();
  return `${route}${qs ? `?${qs}` : ""}`;
}

function chipLabel(chip: DealCategoryChip, locale: Locale): string {
  return locale === "ar" ? (chip.nameAr ?? chip.nameEn) : chip.nameEn;
}

function toRow(row: DealRow, locale: Locale, nowMs: number): DealsRowView | null {
  const title = cleanDisplayTitle(
    locale === "ar" && row.product.titleAr ? row.product.titleAr : row.product.titleEn,
  );
  const now = Number(row.offer.priceKwd);
  const was = Number(row.wasPriceKwd);
  const dropPercent = discountPercent(now, was);
  if (dropPercent === null) return null;
  const dropMs = Date.parse(row.dropObservedAt);
  if (!Number.isFinite(dropMs)) return null;
  const copy = dealsCopy(locale);
  const storeName = row.offer.retailer.name.trim();
  return {
    productId: row.product.id,
    title,
    href: `/product/${encodeURIComponent(row.product.slug)}`,
    store: { name: storeName, markSrc: retailerMarkSrc(storeName) },
    now,
    was,
    dropPercent,
    badge: fillDealsCopy(copy.dropBadge, { pct: dropPercent }),
    dropLabel: fillDealsCopy(copy.dropSeen, {
      age: localizedAgeFor(locale, dropMs, nowMs),
    }),
    imageSrc: proxiedImageSrc(row.imageUrl),
    imageAlt: title,
    fallbackSrc: categoryArtOf(title),
  };
}

export function buildDealsView(
  read: DealsRead,
  params: DealsParams,
  locale: Locale,
  nowMs: number,
  route: string,
): DealsView {
  const copy = dealsCopy(locale);
  const rows = read.drops
    .map((row) => toRow(row, locale, nowMs))
    .filter((row): row is DealsRowView => row !== null);

  const activeCategory = params.category;
  const chips: DealsChip[] = read.categories.map((chip) => ({
    slug: chip.slug,
    label: chipLabel(chip, locale),
    count: chip.count,
    href: dealsHref(route, { category: chip.slug }),
    active: chip.slug === activeCategory,
  }));

  const updatedMs = read.catalogUpdatedAt ? Date.parse(read.catalogUpdatedAt) : NaN;
  const freshnessLabel = Number.isFinite(updatedMs)
    ? localizedUpdatedFor(locale, updatedMs, nowMs)
    : copy.freshnessFallback;

  return {
    locale,
    route,
    h1: copy.h1,
    line: copy.line,
    rows,
    chips,
    activeCategory,
    total: read.total,
    freshnessLabel,
    viewAllHref: dealsHref(route, { all: true }),
    viewAllLabel: fillDealsCopy(copy.viewAll, { count: dropCountLabel(read.total, locale) }),
    validationTitle: copy.validationTitle,
    validationBody: copy.validationBody,
    emptyTitle: copy.emptyTitle,
    emptyBody: copy.emptyBody,
    emptyAction: copy.emptyAction,
    browseCategories: copy.browseCategories,
    empty: rows.length === 0,
  };
}

/**
 * The ONE view model behind `/deals` and `/price-drops` (plan §5.3 item 4,
 * docs/specs/deals.md). Both routes render this view from the same catalog
 * read, so they cannot show different validated sets (D-10).
 *
 * Every was-price comes from `readDeals`, which only returns rows whose
 * higher price is an observation in our own `price_history` within 30 days.
 * A retailer's compare-at strikethrough is never imported. Kuwait only, KWD
 * only.
 *
 * Pure: the caller passes the one server clock read (`nowMs`) and every
 * relative label is derived from it here, on the server. No client render
 * reads a clock or formats a locale (React #418 rule).
 */
import { displayCardTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { categoryArtSrc } from "@/lib/category/view";
import { categoryBySlug, categorySlugForTitle } from "@/lib/categories";
import { categoryArtOf, retailerMarkSrc } from "@/lib/results/view";
import { retailerNameAr, retailerTileSrc } from "@/lib/stores/tiles";
import { localizedAgeFor, localizedUpdatedFor } from "@/lib/relative-time";
import { discountPercent } from "@/components/ds/format";
import { dealsCopy, fillDealsCopy } from "@/lib/deals/copy";
import type { Locale } from "@/lib/i18n";
import type { DealRow, DealsRead } from "@/lib/catalog/deals-read";

export interface DealsRowView {
  productId: string;
  title: string;
  href: string;
  store: { name: string; nameAr?: string; markSrc?: string; tileSrc?: string };
  now: number;
  was: number;
  dropPercent: number;
  badge: string;
  /** "Drop seen 3 h ago" — pre-localised on the server. */
  dropLabel: string;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  /** The derived category the row belongs to (chip filter). */
  categorySlug: string | null;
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
  /** The whole deduped validated set, before any category filter (D-12). */
  total: number;
  /** Rows after the active category filter; drives the end line. */
  matchCount: number;
  /** "Loaded through" this batch: a cold `?page=3` paints batches 1–3. */
  page: number;
  loadedThrough: number;
  pageSize: number;
  hasMore: boolean;
  freshnessLabel: string;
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
  /** "Loaded through" N, matching the results URL contract. */
  page: number;
  /** Legacy `?all=1`: paint every batch at once. */
  all: boolean;
}

export function parseDealsParams(
  raw: Record<string, string | string[] | undefined>,
): DealsParams {
  const categoryRaw = typeof raw.category === "string" ? raw.category.trim() : "";
  const pageRaw = typeof raw.page === "string" ? Number(raw.page) : 1;
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  return {
    category: categoryRaw || null,
    page,
    all: raw.all === "1" || raw.all === "true",
  };
}

/** Rows per batch; the deals row is a large 375 px row, so 12 is the batch. */
export const DEALS_PAGE_SIZE = 12;

/** Synthetic chip slug for a drop the title guard cannot place. */
export const OTHER_CHIP = "other";

export function dealsHref(
  route: string,
  input: { category?: string | null; page?: number; all?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (input.category) params.set("category", input.category);
  if (input.page !== undefined && input.page > 1) params.set("page", String(input.page));
  if (input.all) params.set("all", "1");
  const qs = params.toString();
  return `${route}${qs ? `?${qs}` : ""}`;
}

/** The one batch endpoint the deals sentinel fetches; the client adds `page`. */
export function dealsBatchEndpoint(
  view: Pick<DealsView, "locale" | "route" | "activeCategory">,
): string {
  const params = new URLSearchParams({ surface: "deals", route: view.route });
  if (view.activeCategory) params.set("category", view.activeCategory);
  params.set("l", view.locale);
  return `/api/listing?${params.toString()}`;
}

function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim();
}

function fallbackArt(title: string, categorySlug: string | null): string {
  if (categorySlug) return categoryArtSrc(categorySlug);
  return categoryArtOf(title);
}

function toRow(row: DealRow, locale: Locale, nowMs: number): DealsRowView | null {
  const title = displayCardTitle(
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
  // The catalog may not have linked a category yet; derive it from the title
  // with the same committed membership guards the browse shelves use, so the
  // chips and the fallback illustration stay truthful.
  const categorySlug = row.product.category?.slug ?? categorySlugForTitle(row.product.titleEn);
  return {
    productId: row.product.id,
    title,
    href: `/product/${encodeURIComponent(row.product.slug)}`,
    store: {
      name: storeName,
      nameAr: retailerNameAr({ name: storeName }),
      markSrc: retailerMarkSrc(storeName),
      tileSrc: retailerTileSrc({ name: storeName }),
    },
    now,
    was,
    dropPercent,
    badge: fillDealsCopy(copy.dropBadge, { pct: dropPercent }),
    dropLabel: fillDealsCopy(copy.dropSeen, {
      age: localizedAgeFor(locale, dropMs, nowMs),
    }),
    imageSrc: proxiedImageSrc(row.imageUrl),
    imageAlt: title,
    fallbackSrc: fallbackArt(title, categorySlug),
    categorySlug,
  };
}

/** One row per product title: the catalog can hold the same product under two
 *  ids, and four identical Xiaomi rows are not four deals. `readDeals` is
 *  ordered biggest drop first, so the first row per title is the best one. */
function dedupeByTitle(rows: DealsRowView[]): DealsRowView[] {
  const seen = new Set<string>();
  const out: DealsRowView[] = [];
  for (const row of rows) {
    const key = normalizeTitleKey(row.title);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function chipLabel(slug: string, locale: Locale): string {
  const surface = categoryBySlug(slug);
  if (surface) return locale === "ar" ? surface.label.ar : surface.label.en;
  return locale === "ar" ? "منتجات أخرى" : "Other products";
}

/** The chip a row belongs to. A category the browse registry does not know is
 *  bucketed under the one "Other products" chip, so three unplaced categories
 *  can never paint three chips with the same name and three different filters. */
function chipSlugOf(categorySlug: string | null): string {
  return categorySlug && categoryBySlug(categorySlug) ? categorySlug : OTHER_CHIP;
}

export function buildDealsView(
  read: DealsRead,
  params: DealsParams,
  locale: Locale,
  nowMs: number,
  route: string,
): DealsView {
  const copy = dealsCopy(locale);
  // Biggest drop first with a stable id tiebreak, so the cumulative batch slice
  // is deterministic and two batches can never overlap or skip a row.
  const ordered = read.drops
    .map((row) => toRow(row, locale, nowMs))
    .filter((row): row is DealsRowView => row !== null)
    .sort(
      (a, b) =>
        b.dropPercent - a.dropPercent ||
        a.productId.localeCompare(b.productId),
    );
  const allRows = dedupeByTitle(ordered);

  // Chips come from the same validated set, so a chip never points at an empty
  // category (D-12). A chip with zero drops is simply absent. A row the title
  // guard cannot place falls under "Other products" instead of vanishing from
  // the chip row.
  const counts = new Map<string, number>();
  for (const row of allRows) {
    const slug = chipSlugOf(row.categorySlug);
    counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  const chips: DealsChip[] = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([slug, count]) => ({
      slug,
      label: chipLabel(slug, locale),
      count,
      href: dealsHref(route, { category: slug }),
      active: slug === params.category,
    }));

  const filtered = params.category
    ? allRows.filter((row) => chipSlugOf(row.categorySlug) === params.category)
    : allRows;
  const pageCount = Math.max(1, Math.ceil(filtered.length / DEALS_PAGE_SIZE));
  // `page` means "loaded through N": a cold `?page=3` paints batches 1–3.
  const loadedThrough = params.all
    ? pageCount
    : Math.min(Math.max(1, params.page), pageCount);
  const display = filtered.slice(0, loadedThrough * DEALS_PAGE_SIZE);

  const updatedMs = read.catalogUpdatedAt ? Date.parse(read.catalogUpdatedAt) : NaN;
  const freshnessLabel = Number.isFinite(updatedMs)
    ? localizedUpdatedFor(locale, updatedMs, nowMs)
    : copy.freshnessFallback;

  return {
    locale,
    route,
    h1: copy.h1,
    line: copy.line,
    rows: display,
    chips,
    activeCategory: params.category,
    total: allRows.length,
    matchCount: filtered.length,
    page: loadedThrough,
    loadedThrough,
    pageSize: DEALS_PAGE_SIZE,
    hasMore: loadedThrough < pageCount,
    freshnessLabel,
    validationTitle: copy.validationTitle,
    validationBody: copy.validationBody,
    emptyTitle: copy.emptyTitle,
    emptyBody: copy.emptyBody,
    emptyAction: copy.emptyAction,
    browseCategories: copy.browseCategories,
    empty: filtered.length === 0,
  };
}

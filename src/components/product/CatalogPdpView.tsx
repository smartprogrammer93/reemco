/**
 * The product page body. A SERVER component: it has no hooks and no handlers,
 * and every interactive control it renders (ShareMenu, PdpActions,
 * AlertButton, VariantPicker, the gallery and the chart) is its own client
 * component. Marking it `"use client"` shipped the page's server-side imports
 * — the retailer marks from results/view among them — to the browser for
 * nothing.
 */
import { AlertButton, EmptyState, OfferRow, PriceHistoryChart, VariantPicker, type HistorySeries, type VariantGroup } from "@/components/ds";
import { formatKwd, type Locale } from "@/components/ds/format";
import { paymentMarks, type WarrantyKind } from "@/components/ds/OfferRow";
import PdpActions from "@/components/product/PdpActions";
import { PdpStickyBar } from "@/components/product/PdpStickyBar";
import { CatalogGallery, type GalleryShot } from "@/components/product/CatalogGallery";
import ShareMenu from "@/components/ShareMenu";
import { categoryArtOf } from "@/lib/category-art";
import { categoryHref } from "@/lib/categories";
import { departmentOf } from "@/lib/departments";
import { colourKey, colourLabel } from "@/lib/catalog/variant-labels";
import type { CatalogOffer, CatalogProductDetail } from "@/lib/catalog/product-read";
import { paintedOffers, suspectOffersOf } from "@/lib/product/offers";
import type { HistoryWindow, PriceHistoryRead } from "@/lib/catalog/history-read";
import { goHrefForOffer } from "@/lib/go";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { localeHref } from "@/lib/locale-url";
import { localizedAgeFromStamp } from "@/lib/relative-time";
import { retailerMarkSrc } from "@/lib/results/view";
import { retailerNameAr, retailerTileSrc } from "@/lib/stores/tiles";
import { withProbe } from "@/lib/probe-carry";
import type { CatalogVariantSummary } from "@/lib/product/read-pdp";
import type { SavedProduct } from "@/lib/shopper-list";
import type { NormalizedProduct } from "@/types/product";
import { fill } from "@/lib/fill";
import { localizeEta, productCopy } from "@/lib/product/copy";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_AR = ["ينا", "فبر", "مار", "أبر", "ماي", "يون", "يول", "أغس", "سبت", "أكت", "نوف", "ديس"];

const SWATCH: Record<string, string> = {
  black: "#111111",
  white: "#f7f7f7",
  silver: "#c8c8c8",
  grey: "#8a8a8a",
  gray: "#8a8a8a",
  gold: "#d4af37",
  blue: "#2b5fa8",
  red: "#c0392b",
  green: "#2e7d5b",
  purple: "#6b4c9a",
  pink: "#e8a0b4",
  beige: "#d8c7a8",
  titanium: "#b8b2a8",
  graphite: "#4a4a4a",
  midnight: "#1b2430",
  starlight: "#efe6d8",
  orange: "#e0702b",
  mint: "#9fd8c0",
};

export interface CatalogVariantData {
  detail: CatalogProductDetail;
  history: PriceHistoryRead;
  /** The localized title the page paints for this variant. */
  title: string;
  savedItem: SavedProduct;
  structuredProduct: NormalizedProduct;
  /** The attribute values the picker reads (storage/size/colour). */
  options: { storage?: string; size?: string; colour?: string };
}

function dayLabel(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const months = locale === "ar" ? MONTHS_AR : MONTHS;
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

function warrantyOf(value: CatalogOffer["warrantyType"]): WarrantyKind {
  if (value === "official") return "official";
  if (value === "international") return "international";
  if (value === "grey_import") return "grey";
  return "unknown";
}

function offerHref(offer: CatalogOffer, probe: string | null): string {
  return withProbe(goHrefForOffer(offer.retailer.name, offer.sourceUrl) ?? offer.sourceUrl, probe);
}

function seriesOf(history: PriceHistoryRead, locale: Locale): HistorySeries[] {
  if (history.summary.collecting) return [];
  return history.windows.map((window) => ({
    days: window.days,
    points: window.points.map((point) => ({
      label: dayLabel(point.observedAt, locale),
      value: Number(point.priceKwd),
    })),
  }));
}

function guidanceOf(
  history: PriceHistoryRead,
  copy: ReturnType<typeof productCopy>,
): { title: string; body: string } {
  const verdict = history.guidance.verdict;
  if (verdict === "good") {
    const p = Math.abs(history.guidance.currentVsMedianPercent ?? 0);
    return { title: copy.guidanceGoodTitle, body: fill(copy.guidanceGoodBody, { p }) };
  }
  if (verdict === "fair") return { title: copy.guidanceFairTitle, body: copy.guidanceFairBody };
  if (verdict === "high") {
    const p = Math.abs(history.guidance.currentVsMinPercent ?? 0);
    return { title: copy.guidanceHighTitle, body: fill(copy.guidanceHighBody, { p }) };
  }
  return { title: copy.guidanceUnknownTitle, body: copy.guidanceUnknownBody };
}

function averageOf(series: HistorySeries[], window: HistoryWindow | undefined): number {
  const points = series.find((s) => s.days === 90)?.points ?? [];
  if (points.length > 0) return points.reduce((sum, point) => sum + point.value, 0) / points.length;
  if (window?.averageKwd) return Number(window.averageKwd);
  return 0;
}

function Buybox({
  locale,
  best,
  copy,
  probe,
  showWarranty,
}: {
  locale: Locale;
  best: CatalogOffer | null;
  copy: ReturnType<typeof productCopy>;
  probe: string | null;
  /** Grocery offers carry no warranty label. */
  showWarranty: boolean;
}) {
  if (!best) return null;
  const warranty = warrantyOf(best.warrantyType);
  const marks = paymentMarks(best.paymentMethods, locale);
  const warrantyLabel =
    warranty === "official"
      ? copy.warrantyOfficial
      : warranty === "international"
        ? copy.warrantyInternational
        : warranty === "grey"
          ? copy.warrantyGrey
          : copy.warrantyUnknown;
  return (
    <section id="pdp-buybox-card" className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 shadow-e1 md:gap-3 md:p-4" aria-labelledby="pdp-buybox">
      <h2 id="pdp-buybox" className="text-[12.5px] font-semibold text-ink-subtle">
        {best.inStock ? copy.bestTotal : copy.bestTotalLastSeen}
      </h2>
      <bdi dir="ltr" className="numeric text-[32px] font-bold leading-none text-ink">
        {formatKwd(Number(best.totalKwd), locale)}
      </bdi>
      <p className="text-[13px] text-ink-muted">
        <bdi>{locale === "ar" ? retailerNameAr(best.retailer) ?? best.retailer.name : best.retailer.name}</bdi>
        {showWarranty ? (
          <>
            {" · "}
            <span>{warrantyLabel}</span>
          </>
        ) : null}
      </p>
      <p className="text-[12px] text-ink-subtle">
        {best.deliveryFeeKwd == null
          ? copy.deliveryUnknown
          : Number(best.deliveryFeeKwd) > 0
            ? <>
                {copy.deliveryLabel}{" "}
                <bdi dir="ltr">{formatKwd(Number(best.deliveryFeeKwd), locale)}</bdi>
              </>
            : copy.freeDelivery}{" "}
        · <bdi>{localizeEta(best.deliveryEta ?? copy.etaUnknown, locale)}</bdi>
      </p>
      <a
        href={offerHref(best, probe)}
        target="_blank"
        rel="sponsored noopener"
        className="flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-[14px] font-semibold text-on-primary hover:bg-primary-hover"
      >
        {copy.goToStore}
      </a>
      <ul className="flex flex-wrap gap-1.5">
        {showWarranty ? (
          <li className="rounded-xs bg-brand-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-brand-700 dark:bg-brand-950 dark:text-brand-200">
            {warrantyLabel}
          </li>
        ) : null}
        <li className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
          {best.inStock ? copy.inStock : copy.outOfStock}
        </li>
        {marks.length > 0 ? (
          <li className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
            {marks.slice(0, 3).join(" · ")}
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function Specs({ detail, locale }: { detail: CatalogProductDetail; locale: Locale }) {
  const copy = productCopy(locale);
  const specs = detail.product.specs;
  const rows: { label: string; value: string }[] = [];
  if (specs.brand) rows.push({ label: copy.specBrand, value: specs.brand });
  if (specs.model_number) rows.push({ label: copy.specModel, value: specs.model_number });
  if (specs.storage) rows.push({ label: copy.specStorage, value: specs.storage });
  if (specs["Storage Capacity"]) rows.push({ label: copy.specStorage, value: specs["Storage Capacity"] });
  if (specs.colour || specs.color || specs.Color) {
    rows.push({ label: copy.specColour, value: specs.colour ?? specs.color ?? specs.Color });
  }
  if (specs.size) rows.push({ label: copy.specSize, value: specs.size });
  if (specs["Screen Size"]) rows.push({ label: copy.specSize, value: specs["Screen Size"] });
  if (detail.product.category) {
    rows.push({
      label: copy.specCategory,
      value:
        locale === "ar"
          ? detail.product.category.nameAr ?? detail.product.category.nameEn
          : detail.product.category.nameEn,
    });
  }
  if (rows.length === 0) return null;
  return (
    <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="pdp-specs">
      <h2 id="pdp-specs" className="text-[15px] font-semibold text-ink">
        {copy.specsTitle}
      </h2>
      <dl className="mt-2 grid grid-cols-1 gap-1.5 text-[13px] sm:grid-cols-2">
        {rows.map((row) => (
          <div key={`${row.label}-${row.value}`} className="flex justify-between gap-3 border-b border-line/60 py-1">
            <dt className="text-ink-subtle">{row.label}</dt>
            <dd className="text-end font-medium text-ink">
              <bdi>{row.value}</bdi>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Offers({
  detail,
  locale,
  nowMs,
  copy,
  probe,
}: {
  detail: CatalogProductDetail;
  locale: Locale;
  nowMs: number;
  copy: ReturnType<typeof productCopy>;
  probe: string | null;
}) {
  const rows = paintedOffers(detail);
  const other = suspectOffersOf(detail);
  if (rows.length === 0 && other.length === 0) return null;
  const showWarranty = departmentOf(detail.product.category?.slug) !== "groceries";
  const unconfirmed = rows.filter((offer) => offer.variantUnconfirmed);
  const inStock = rows.filter((offer) => offer.inStock && !offer.variantUnconfirmed);
  const outOfStock = rows.filter((offer) => !offer.inStock && !offer.variantUnconfirmed);
  const rowOf = (offer: CatalogOffer) => {
    const checked = localizedAgeFromStamp(locale, offer.fetchedAt, nowMs);
    const promotions = offer.promotions.map((promotion) => {
      // A term that has aged is still shown, with its own checked age, instead
      // of disappearing from the row.
      const promotionAge = promotion.stale
        ? localizedAgeFromStamp(locale, promotion.fetchedAt, nowMs)
        : null;
      return {
        id: promotion.id,
        line: locale === "ar" ? promotion.lineAr : promotion.line,
        href: promotion.sourceUrl,
        checkedLabel: promotionAge ? fill(copy.promotionChecked, { x: promotionAge }) : undefined,
      };
    });
    return (
      <OfferRow
        key={offer.id}
        locale={locale}
        store={{
          name: offer.retailer.name,
          nameAr: retailerNameAr(offer.retailer),
          markSrc: retailerMarkSrc(offer.retailer.name),
          tileSrc: retailerTileSrc(offer.retailer),
        }}
        total={Number(offer.totalKwd)}
        price={Number(offer.priceKwd)}
        delivery={offer.deliveryFeeKwd == null ? null : Number(offer.deliveryFeeKwd)}
        eta={offer.deliveryEta ?? copy.etaUnknown}
        warranty={showWarranty ? warrantyOf(offer.warrantyType) : null}
        payments={paymentMarks(offer.paymentMethods, locale)}
        stock={offer.inStock ? "in" : "out"}
        best={offer.id === detail.bestOfferId}
        href={offerHref(offer, probe)}
        ctaLabel={copy.goToStore}
        checkedLabel={checked ? fill(copy.checked, { x: checked }) : undefined}
        stale={offer.stale}
        promotions={promotions}
        unitPrice={offer.unitPrice}
      />
    );
  };
  return (
    <section className="flex flex-col gap-3" aria-labelledby="pdp-offers">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pdp-offers" className="text-[20px] font-semibold text-ink">
          {copy.offersTitle}
        </h2>
        {rows.length > 0 ? (
          <span className="text-[11.5px] text-ink-subtle">
            {rows.length === 1 ? copy.offersCountOne : fill(copy.offersCount, { n: rows.length })}
          </span>
        ) : null}
      </div>
      {rows.length > 0 ? <p className="text-[12px] text-ink-subtle">{copy.offersSorted}</p> : null}
      <div className="flex flex-col gap-2">{inStock.map(rowOf)}</div>
      {outOfStock.length > 0 ? (
        <div className="mt-2 flex flex-col gap-2">
          <h3 className="text-[12.5px] font-semibold text-ink-subtle">{copy.offersOutOfStock}</h3>
          {outOfStock.map(rowOf)}
        </div>
      ) : null}
      {unconfirmed.length > 0 ? (
        <div className="mt-2 flex flex-col gap-2">
          <h3 className="text-[12.5px] font-semibold text-ink-subtle">{copy.offersCheckSize}</h3>
          <p className="text-[12px] text-ink-subtle">{copy.offersCheckSizeNote}</p>
          {unconfirmed.map(rowOf)}
        </div>
      ) : null}
      {other.length > 0 ? (
        <details className="mt-2 rounded-md border border-line bg-surface p-3">
          <summary className="flex min-h-11 cursor-pointer items-center text-[12.5px] font-semibold text-ink-subtle">
            {copy.offersOtherListings} ({other.length})
          </summary>
          <p className="mt-2 text-[12px] text-ink-subtle">{copy.offersOtherListingsNote}</p>
          <div className="mt-2 flex flex-col gap-2">{other.map(rowOf)}</div>
        </details>
      ) : null}
      {showWarranty ? (
        <details className="rounded-md border border-line bg-surface p-3 text-[12px] text-ink-subtle">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-ink">{copy.warrantyExplain}</summary>
          <ul className="mt-2 flex flex-col gap-1.5">
            <li>
              <strong className="text-ink">{copy.warrantyOfficial}:</strong> {copy.warrantyOfficialNote}
            </li>
            <li>
              <strong className="text-ink">{copy.warrantyInternational}:</strong> {copy.warrantyInternationalNote}
            </li>
            <li>
              <strong className="text-ink">{copy.warrantyGrey}:</strong> {copy.warrantyGreyNote}
            </li>
            <li>
              <strong className="text-ink">{copy.warrantyUnknown}:</strong> {copy.warrantyUnknownNote}
            </li>
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function History({
  history,
  locale,
  copy,
}: {
  history: PriceHistoryRead;
  locale: Locale;
  copy: ReturnType<typeof productCopy>;
}) {
  const series = seriesOf(history, locale);
  const ninety = history.windows.find((window) => window.days === 90);
  return (
    <PriceHistoryChart
      locale={locale}
      series={series}
      average={averageOf(series, ninety)}
      guidance={guidanceOf(history, copy)}
    />
  );
}

function Alert({
  detail,
  locale,
  copy,
}: {
  detail: CatalogProductDetail;
  locale: Locale;
  copy: ReturnType<typeof productCopy>;
}) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="pdp-alert">
      <h2 id="pdp-alert" className="text-[15px] font-semibold text-ink">
        {copy.alertHeading}
      </h2>
      <div className="mt-3">
        <AlertButton key={detail.product.id} locale={locale} product={detail.product.id} />
      </div>
    </section>
  );
}

/**
 * The fold's colour value: a multi-word official name ("Deep Blue", "Cosmic
 * Orange") becomes the base colour the card counts, so the picker cannot show
 * one colour twice or claim a different count from the card.
 */
function foldColourKey(value: string | undefined): string {
  if (!value) return "";
  const direct = colourKey(value);
  if (direct) return direct;
  for (const token of value.toLowerCase().split(/[^a-z]+/)) {
    const key = colourKey(token);
    if (key) return key;
  }
  return "";
}

function valuesOf(variants: CatalogVariantSummary[], key: "storage" | "size" | "colour"): string[] {
  if (key === "colour") {
    return [
      ...new Set(
        variants
          .map((variant) => foldColourKey(variant.axes.colour))
          .filter((value): value is string => Boolean(value)),
      ),
    ];
  }
  return [...new Set(variants.map((variant) => variant.axes[key]).filter((value): value is string => Boolean(value)))];
}

function matchesAxis(
  variant: CatalogVariantSummary,
  axis: string,
  value: string,
): boolean {
  if (axis === "colour") return foldColourKey(variant.axes.colour) === value;
  return variant.axes[axis as keyof CatalogVariantSummary["axes"]] === value;
}

/** A chip is available only when a variant keeping every OTHER current axis has
 *  a fresh offer; the picker never crosses storage to find one. */
function availableFor(
  variants: CatalogVariantSummary[],
  current: Record<string, string>,
  key: "storage" | "size" | "colour",
  value: string,
): boolean {
  const others = Object.entries(current).filter(([axis]) => axis !== key);
  return variants.some(
    (variant) =>
      variant.bestTotalKwd !== null &&
      matchesAxis(variant, key, value) &&
      others.every(([axis, axisValue]) => matchesAxis(variant, axis, axisValue)),
  );
}

function swatchOf(value: string): string {
  const key = value.trim().toLowerCase();
  if (SWATCH[key]) return SWATCH[key];
  for (const part of key.split(/\s+/)) if (SWATCH[part]) return SWATCH[part];
  return "#d6c7b4";
}

/** The page this chip opens: the variant that keeps every other axis the
 *  shopper is looking at and has a fresh offer. A value with no such row has
 *  no page and stays a disabled chip. */
function hrefFor(
  variants: CatalogVariantSummary[],
  current: Record<string, string>,
  key: "storage" | "size" | "colour",
  value: string,
  locale: Locale,
): string | undefined {
  const others = Object.entries(current).filter(([axis]) => axis !== key);
  const target = variants.find(
    (variant) =>
      variant.bestTotalKwd !== null &&
      matchesAxis(variant, key, value) &&
      others.every(([axis, axisValue]) => matchesAxis(variant, axis, axisValue)),
  );
  return target ? localeHref(locale, `/product/${encodeURIComponent(target.slug)}`) : undefined;
}

function buildGroups(
  variants: CatalogVariantSummary[],
  current: Record<string, string>,
  locale: Locale,
  copy: ReturnType<typeof productCopy>,
): VariantGroup[] {
  if (variants.length < 2) return [];
  const groups: VariantGroup[] = [];
  const storage = valuesOf(variants, "storage");
  if (storage.length > 0) {
    groups.push({
      id: "storage",
      label: copy.specStorage,
      kind: "chip",
      options: storage.map((value) => ({
        value,
        label: value,
        disabled: !availableFor(variants, current, "storage", value),
        reason: copy.variantUnavailable,
        href: hrefFor(variants, current, "storage", value, locale),
      })),
    });
  }
  const size = valuesOf(variants, "size");
  if (size.length > 0) {
    groups.push({
      id: "size",
      label: copy.specSize,
      kind: "chip",
      options: size.map((value) => ({
        value,
        label: value,
        disabled: !availableFor(variants, current, "size", value),
        reason: copy.variantUnavailable,
        href: hrefFor(variants, current, "size", value, locale),
      })),
    });
  }
  const colour = valuesOf(variants, "colour");
  if (colour.length > 0) {
    groups.push({
      id: "colour",
      label: copy.specColour,
      kind: "swatch",
      options: colour.map((value) => ({
        value,
        label:
          locale === "ar"
            ? colourLabel(value, locale)
            : value.charAt(0).toUpperCase() + value.slice(1),
        swatch: swatchOf(value),
        disabled: !availableFor(variants, current, "colour", value),
        reason: copy.variantUnavailable,
        href: hrefFor(variants, current, "colour", value, locale),
      })),
    });
  }
  return groups;
}

/**
 * The catalog product page's interactive body.
 *
 * ONE painted variant: the requested product's gallery, price, offers and
 * history. The picker's other rows are summaries and navigate to their own
 * product page, so the document never carries a family's worth of offer lists
 * and price histories.
 */
export function CatalogPdpView({
  variant,
  variants,
  locale,
  nowMs,
  probe = null,
  origin,
  children,
}: {
  /** The requested product, fully read. */
  variant: CatalogVariantData;
  /** The picker's rows: id, slug, axes, best total and store count. */
  variants: CatalogVariantSummary[];
  locale: Locale;
  nowMs: number;
  probe?: string | null;
  /** Server-resolved site origin for the share URL. */
  origin: string;
  children?: React.ReactNode;
}) {
  const copy = productCopy(locale);
  const selected = variant;
  const currentColour = foldColourKey(selected.options.colour);
  const current: Record<string, string> = {
    ...(selected.options.storage ? { storage: selected.options.storage } : {}),
    ...(selected.options.size ? { size: selected.options.size } : {}),
    ...(currentColour ? { colour: currentColour } : {}),
  };
  const groups = buildGroups(variants, current, locale, copy);
  // The headline is the buybox offer; never fall back to a suspect listing.
  const best =
    selected.detail.offers.find((offer) => offer.id === selected.detail.bestOfferId) ??
    selected.detail.offers.find((offer) => !offer.suspect) ??
    null;
  const category = selected.detail.product.category;
  const showWarranty = departmentOf(category?.slug) !== "groceries";
  const similarHref = localeHref(locale, category ? categoryHref(category.slug) : "/");
  const noOffers = selected.detail.offers.length === 0;
  // A phone gallery is a swipe strip, not the whole image archive: five
  // photos cover the product without shipping 40+ <img> tags in the document.
  const shots: GalleryShot[] = selected.detail.gallery.slice(0, 5).map((image) => ({
    src: proxiedImageSrc(image.url) ?? image.url,
    retailer:
      selected.detail.offers.find((offer) => offer.retailer.slug === image.retailerSlug)?.retailer.name ??
      image.retailerSlug
        .split("-")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" "),
    stored: image.stored,
  }));
  const freshAge = selected.detail.freshness.latestOfferAt
    ? localizedAgeFromStamp(locale, selected.detail.freshness.latestOfferAt, nowMs)
    : null;

  return (
    <>
      {/* The first stored photo is the phone LCP element. Hoist its request
          into the head so it starts with the sheet instead of after the
          streamed body (the results page does the same). */}
      {shots[0]?.src.startsWith("/img/") ? (
        <link rel="preload" as="image" href={shots[0].src} fetchPriority="high" />
      ) : null}
      <link rel="preload" as="image" href={categoryArtOf(selected.title)} />
      <div
        data-pdp-layout="1"
        className="flex flex-col gap-4 lg:grid lg:grid-cols-[1.15fr_.85fr] lg:items-start lg:gap-6"
      >
        {/* Phone order is the shopping-app one (plan D3.3): the product photo
            first, then the title, the best total with its store CTA, then the
            variant picker. Desktop keeps the design spec's two columns
            (gallery left; title, variants and buybox right). */}
        <div className="lg:col-start-1 lg:row-start-1 lg:row-span-2">
          <CatalogGallery
            key={selected.detail.product.id}
            locale={locale}
            title={selected.title}
            shots={shots}
            fallbackSrc={categoryArtOf(selected.title)}
          />
        </div>
        <div className="flex flex-col gap-4 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-[88px]">
          <div className="order-1 flex flex-col gap-2">
            <div className="flex items-start justify-between gap-3">
              <h1 className="line-clamp-2 text-[24px] font-bold leading-[1.22] text-ink rtl:text-right lg:line-clamp-none" dir="auto">
                {selected.title}
              </h1>
              <ShareMenu
                product={selected.structuredProduct}
                country="KW"
                locale={locale}
                origin={origin}
                variant="pdp"
                shareTitle={selected.title}
              />
            </div>
            {selected.detail.product.brand ? (
              <p className="text-[13.5px] text-ink-subtle rtl:text-right" dir="auto">
                <bdi>{selected.detail.product.brand}</bdi>
                {selected.detail.product.specs.model_number
                  ? ` · ${selected.detail.product.specs.model_number}`
                  : ""}
              </p>
            ) : null}
            {selected.detail.storeCount > 0 && freshAge ? (
              <p className="text-[12px] text-ink-subtle">
                {selected.detail.storeCount === 1
                  ? fill(copy.freshnessOne, { x: freshAge })
                  : fill(copy.freshnessLine, { n: selected.detail.storeCount, x: freshAge })}
              </p>
            ) : null}
          </div>
          <div className="order-2 lg:order-4">
            <Buybox locale={locale} best={best} copy={copy} probe={probe} showWarranty={showWarranty} />
          </div>
          {groups.length > 0 ? (
            <div className="order-3 lg:order-3">
              <VariantPicker locale={locale} groups={groups} initial={current} />
            </div>
          ) : null}
          {/* Save/compare sit under the title on desktop; on a phone they follow
              the buybox and the picker, so the photo, title and store CTA own
              the first screen (plan D3.3 item 2). */}
          <div className="order-4 lg:order-2">
            <PdpActions locale={locale} item={selected.savedItem} />
          </div>
        </div>
        <div className="lg:col-start-2 lg:row-start-2">
          <Specs detail={selected.detail} locale={locale} />
        </div>
      </div>

      {noOffers ? (
        <EmptyState
          title={copy.noOffersTitle}
          body={copy.noOffersBody}
          actionLabel={copy.browseSimilar}
          href={similarHref}
          illustrationSrc={categoryArtOf(selected.title)}
        />
      ) : (
        <Offers detail={selected.detail} locale={locale} nowMs={nowMs} copy={copy} probe={probe} />
      )}

      {best ? (
        <PdpStickyBar
          targetId="pdp-buybox-card"
          price={formatKwd(Number(best.totalKwd), locale)}
          href={offerHref(best, probe)}
          label={copy.goToStore}
        />
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.45fr_.55fr] lg:items-start">
        <History history={selected.history} locale={locale} copy={copy} />
        <Alert detail={selected.detail} locale={locale} copy={copy} />
      </div>

      {children}
    </>
  );
}

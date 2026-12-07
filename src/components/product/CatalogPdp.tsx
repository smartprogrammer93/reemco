import { AlertButton, EmptyState, OfferRow, PriceHistoryChart, ProductCard, type HistorySeries } from "@/components/ds";
import { formatKwd, type Locale } from "@/components/ds/format";
import { paymentMarks, type WarrantyKind } from "@/components/ds/OfferRow";
import PdpActions from "@/components/product/PdpActions";
import ShareMenu from "@/components/ShareMenu";
import { CatalogGallery, type GalleryShot } from "@/components/product/CatalogGallery";
import { categoryArtOf } from "@/lib/category-art";
import type { SavedProduct } from "@/lib/shopper-list";
import type { CatalogOffer, CatalogProductDetail } from "@/lib/catalog/product-read";
import type { PriceHistoryRead, HistoryWindow } from "@/lib/catalog/history-read";
import type { SimilarProduct } from "@/lib/catalog/similar-read";
import { goHrefForOffer } from "@/lib/go";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { localeHref } from "@/lib/locale-url";
import { localizedAgeFromStamp } from "@/lib/relative-time";
import { retailerMarkSrc } from "@/lib/results/view";
import { siteOrigin } from "@/lib/site-origin";
import { buildProductStructuredData, serializeJsonLd } from "@/lib/structured-data";
import { withProbe } from "@/lib/probe-carry";
import type { LiveOffer } from "@/lib/collect/types";
import type { NormalizedProduct } from "@/types/product";
import { fill } from "@/lib/i18n";
import { localizeEta, productCopy } from "@/lib/product/copy";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_AR = ["ينا", "فبر", "مار", "أبر", "ماي", "يون", "يول", "أغس", "سبت", "أكت", "نوف", "ديس"];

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

function retailerNameBySlug(detail: CatalogProductDetail, slug: string): string {
  const offer = detail.offers.find((row) => row.retailer.slug === slug);
  if (offer) return offer.retailer.name;
  return slug
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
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
  if (points.length > 0) return points.reduce((sum, p) => sum + p.value, 0) / points.length;
  if (window?.averageKwd) return Number(window.averageKwd);
  return 0;
}

function Breadcrumb({
  locale,
  title,
  category,
}: {
  locale: Locale;
  title: string;
  category: CatalogProductDetail["product"]["category"];
}) {
  const copy = productCopy(locale);
  return (
    <nav aria-label="Breadcrumb" className="text-[12px] text-ink-subtle">
      <ol className="flex flex-wrap items-center gap-1.5">
        <li>
          <a href={localeHref(locale, "/")} className="hover:text-primary">
            {copy.home}
          </a>
        </li>
        {category ? (
          <>
            <li aria-hidden>›</li>
            <li>
              <a href={localeHref(locale, `/c/${encodeURIComponent(category.slug)}`)} className="hover:text-primary">
                {locale === "ar" ? category.nameAr ?? category.nameEn : category.nameEn}
              </a>
            </li>
          </>
        ) : null}
        <li aria-hidden>›</li>
        <li className="min-w-0 truncate text-ink-muted" aria-current="page">
          {title}
        </li>
      </ol>
    </nav>
  );
}

function Specs({ detail, locale }: { detail: CatalogProductDetail; locale: Locale }) {
  const copy = productCopy(locale);
  const specs = detail.product.specs;
  const rows: { label: string; value: string }[] = [];
  if (specs.brand) rows.push({ label: copy.specBrand, value: specs.brand });
  if (specs.model_number) rows.push({ label: copy.specModel, value: specs.model_number });
  if (specs.storage) rows.push({ label: copy.specStorage, value: specs.storage });
  if (specs.colour || specs.color) rows.push({ label: copy.specColour, value: specs.colour ?? specs.color });
  if (specs.size) rows.push({ label: copy.specSize, value: specs.size });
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
          <div key={row.label} className="flex justify-between gap-3 border-b border-line/60 py-1">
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

function Buybox({
  locale,
  best,
  copy,
  probe,
}: {
  locale: Locale;
  best: CatalogOffer | null;
  copy: ReturnType<typeof productCopy>;
  probe: string | null;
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
    <section className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-e1" aria-labelledby="pdp-buybox">
      <h2 id="pdp-buybox" className="text-[12.5px] font-semibold uppercase tracking-wide text-ink-subtle">
        {copy.bestTotal}
      </h2>
      <bdi dir="ltr" className="numeric text-[32px] font-bold leading-none text-ink">
        {formatKwd(Number(best.totalKwd), locale)}
      </bdi>
      <p className="text-[13px] text-ink-muted">
        <bdi>{best.retailer.name}</bdi> · <span>{warrantyLabel}</span>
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
        {copy.viewOffer}
      </a>
      <ul className="flex flex-wrap gap-1.5">
        <li className="rounded-xs bg-brand-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-brand-700 dark:bg-brand-950 dark:text-brand-200">
          {warrantyLabel}
        </li>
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
  if (detail.offers.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="pdp-offers">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pdp-offers" className="text-[20px] font-semibold text-ink">
          {copy.offersTitle}
        </h2>
        <span className="text-[11.5px] text-ink-subtle">
          {detail.offers.length === 1 ? copy.offersCountOne : fill(copy.offersCount, { n: detail.offers.length })}
        </span>
      </div>
      <p className="text-[12px] text-ink-subtle">{copy.offersSorted}</p>
      <div className="flex flex-col gap-2">
        {detail.offers.map((offer) => {
          const checked = localizedAgeFromStamp(locale, offer.fetchedAt, nowMs);
          return (
            <OfferRow
              key={offer.id}
              locale={locale}
              store={{ name: offer.retailer.name, markSrc: retailerMarkSrc(offer.retailer.name) }}
              total={Number(offer.totalKwd)}
              price={Number(offer.priceKwd)}
              delivery={offer.deliveryFeeKwd == null ? null : Number(offer.deliveryFeeKwd)}
              eta={offer.deliveryEta ?? copy.etaUnknown}
              warranty={warrantyOf(offer.warrantyType)}
              payments={paymentMarks(offer.paymentMethods, locale)}
              stock={offer.inStock ? "in" : "out"}
              best={offer.id === detail.bestOfferId}
              href={offerHref(offer, probe)}
              ctaLabel={copy.goToStore}
              checkedLabel={checked ? fill(copy.checked, { x: checked }) : undefined}
              stale={offer.stale}
            />
          );
        })}
      </div>
      <details className="rounded-md border border-line bg-surface p-3 text-[12px] text-ink-subtle">
        <summary className="cursor-pointer font-semibold text-ink">{copy.warrantyExplain}</summary>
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
        </ul>
      </details>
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

function Alert({ detail, locale, copy }: { detail: CatalogProductDetail; locale: Locale; copy: ReturnType<typeof productCopy> }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="pdp-alert">
      <h2 id="pdp-alert" className="text-[15px] font-semibold text-ink">
        {copy.alertHeading}
      </h2>
      <div className="mt-3">
        <AlertButton locale={locale} product={detail.product.id} />
      </div>
    </section>
  );
}

function Similar({
  similar,
  detail,
  locale,
  copy,
}: {
  similar: SimilarProduct[];
  detail: CatalogProductDetail;
  locale: Locale;
  copy: ReturnType<typeof productCopy>;
}) {
  if (similar.length === 0) return null;
  const category = detail.product.category;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="pdp-similar">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pdp-similar" className="text-[20px] font-semibold text-ink">
          {copy.similarTitle}
        </h2>
        {category ? (
          <span className="text-[12px] text-ink-subtle">
            {fill(copy.similarLead, {
              x: locale === "ar" ? category.nameAr ?? category.nameEn : category.nameEn,
            })}
          </span>
        ) : null}
      </div>
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-5">
        {similar.map((product) => (
          <li key={product.id} className="min-w-0">
            <ProductCard
              locale={locale}
              productId={product.id}
              href={localeHref(locale, `/product/${encodeURIComponent(product.slug)}`)}
              title={locale === "ar" ? product.titleAr ?? product.titleEn : product.titleEn}
              price={Number(product.priceKwd)}
              stores={[]}
              storeCount={product.storeCount}
              brand={product.brand ?? undefined}
              imageSrc={proxiedImageSrc(product.imageUrl)}
              imageAlt={product.titleEn}
              fallbackSrc={categoryArtOf(product.titleEn)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Faq({ copy }: { copy: ReturnType<typeof productCopy> }) {
  const items = [
    { q: copy.faqWarrantyQ, a: copy.faqWarrantyA },
    { q: copy.faqDeliveryQ, a: copy.faqDeliveryA },
    { q: copy.faqFreshQ, a: copy.faqFreshA },
    { q: copy.faqPaymentQ, a: copy.faqPaymentA },
  ];
  return (
    <section className="flex flex-col gap-2" aria-labelledby="pdp-faq">
      <h2 id="pdp-faq" className="text-[20px] font-semibold text-ink">
        {copy.faqTitle}
      </h2>
      {items.map((item) => (
        <details key={item.q} className="rounded-md border border-line bg-surface p-3">
          <summary className="cursor-pointer text-[13px] font-semibold text-ink">{item.q}</summary>
          <p className="mt-2 text-[12.5px] leading-[1.6] text-ink-subtle">{item.a}</p>
        </details>
      ))}
    </section>
  );
}

/**
 * The catalog product page (plan §5.3 item 3): gallery and key specs, every
 * Kuwait offer sorted by total including delivery with warranty/payment/stock,
 * the observed price history with buy guidance, a price alert, same-category
 * similar products and the questions shoppers ask.
 *
 * Server-rendered from the catalog read only: no retailer fetch on the request
 * path, no clock read during client render (every age label is derived here
 * from the request's `nowMs`).
 */
export function CatalogPdp({
  detail,
  history,
  similar,
  locale,
  nowMs,
  probe = null,
}: {
  detail: CatalogProductDetail;
  history: PriceHistoryRead;
  similar: SimilarProduct[];
  locale: Locale;
  nowMs: number;
  /** The URL-borne probe tag; it rides the offer CTAs so synthetic traffic
   *  never counts as a shopper click-out. */
  probe?: string | null;
}) {
  const copy = productCopy(locale);
  const title = locale === "ar" ? detail.product.titleAr ?? detail.product.titleEn : detail.product.titleEn;
  const shots: GalleryShot[] = detail.gallery.map((image) => ({
    src: proxiedImageSrc(image.url) ?? image.url,
    retailer: retailerNameBySlug(detail, image.retailerSlug),
    stored: image.stored,
  }));
  const best = detail.offers.find((offer) => offer.id === detail.bestOfferId) ?? null;
  const category = detail.product.category;
  const similarHref = localeHref(locale, category ? `/c/${encodeURIComponent(category.slug)}` : "/");
  const noOffers = detail.offers.length === 0;
  // Schema.org Product/Offer/AggregateOffer from the SAME painted offer rows
  // (spec P-16). The builder keeps only offers carrying their own observation
  // stamp, so no price claim outlives the 48 h freshness rule.
  const origin = siteOrigin();
  const canonicalUrl = `${origin}${localeHref(locale, `/product/${encodeURIComponent(detail.product.slug)}`)}`;
  const structuredProduct: NormalizedProduct = {
    productId: detail.product.id,
    title,
    brand: detail.product.brand ?? "",
    ...(shots[0]?.src ? { image: shots[0].src } : {}),
    offers: detail.offers.map((offer) => ({
      merchant: offer.retailer.name,
      price: Number(offer.priceKwd),
      currency: "KWD",
      url: offer.sourceUrl,
      inStock: offer.inStock,
      collectedAt: offer.fetchedAt,
      collectedAtEpochMs: Date.parse(offer.fetchedAt),
    })),
    coupons: [],
    variations: [],
    alternatives: [],
  };
  const jsonLd = buildProductStructuredData({
    product: structuredProduct,
    offers: structuredProduct.offers as unknown as LiveOffer[],
    locale,
    country: "KW",
    nowMs,
    origin,
    canonicalUrl,
  });
  // The same `SavedProduct` a shelf card writes, so the wishlist/compare
  // entry points on this page stay wired to the shopper lists.
  const savedItem: SavedProduct = {
    id: detail.product.id,
    title,
    href: `/product/${encodeURIComponent(detail.product.slug)}`,
    price: Number(best?.totalKwd ?? detail.offers[0]?.totalKwd ?? "0.000"),
    storeCount: detail.storeCount,
    ...(detail.product.brand ? { brand: detail.product.brand } : {}),
    ...(shots[0]?.src ? { imageSrc: shots[0].src } : {}),
    fallbackSrc: categoryArtOf(title),
    ...(best?.warrantyType === "official" ? { official: true } : {}),
  };

  return (
    <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-6 px-4 py-5 lg:px-6">
      {jsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
        />
      ) : null}
      <Breadcrumb locale={locale} title={title} category={category} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.15fr_.85fr] lg:items-start">
        <div className="flex flex-col gap-5">
          <CatalogGallery locale={locale} title={title} shots={shots} fallbackSrc={categoryArtOf(title)} />
          <div className="flex flex-col gap-2">
            <div className="flex items-start justify-between gap-3">
              <h1 className="text-[24px] font-bold leading-[1.22] text-ink" dir="auto">
                {title}
              </h1>
              <ShareMenu
                product={structuredProduct}
                country="KW"
                locale={locale}
                origin={origin}
                variant="pdp"
                shareTitle={title}
              />
            </div>
            {detail.product.brand ? (
              <p className="text-[13.5px] text-ink-subtle" dir="auto">
                <bdi>{detail.product.brand}</bdi>
                {detail.product.specs.model_number ? ` · ${detail.product.specs.model_number}` : ""}
              </p>
            ) : null}
            <PdpActions locale={locale} item={savedItem} />
          </div>
          <div className="lg:hidden">
            <Buybox locale={locale} best={best} copy={copy} probe={probe} />
          </div>
        </div>
        <div className="flex flex-col gap-4 lg:sticky lg:top-[88px]">
          <div className="hidden lg:block">
            <Buybox locale={locale} best={best} copy={copy} probe={probe} />
          </div>
          <Specs detail={detail} locale={locale} />
        </div>
      </div>

      {noOffers ? (
        <EmptyState
          title={copy.noOffersTitle}
          body={copy.noOffersBody}
          actionLabel={copy.browseSimilar}
          href={similarHref}
          illustrationSrc={categoryArtOf(title)}
        />
      ) : (
        <Offers detail={detail} locale={locale} nowMs={nowMs} copy={copy} probe={probe} />
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.45fr_.55fr] lg:items-start">
        <History history={history} locale={locale} copy={copy} />
        <Alert detail={detail} locale={locale} copy={copy} />
      </div>

      <Similar similar={similar} detail={detail} locale={locale} copy={copy} />
      <Faq copy={copy} />
    </div>
  );
}

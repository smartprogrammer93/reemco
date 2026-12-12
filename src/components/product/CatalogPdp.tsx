import { ProductCard } from "@/components/ds";
import { CatalogPdpView, type CatalogVariantData } from "@/components/product/CatalogPdpView";
import type { CatalogProductDetail } from "@/lib/catalog/product-read";
import type { PriceHistoryRead } from "@/lib/catalog/history-read";
import type { SimilarProduct } from "@/lib/catalog/similar-read";
import type { CatalogVariantSummary } from "@/lib/product/read-pdp";
import { variantAxesOf } from "@/lib/product/variant-options";
import { categoryArtOf } from "@/lib/category-art";
import { categoryHref } from "@/lib/categories";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { localeHref } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import { buildProductStructuredData, serializeJsonLd } from "@/lib/structured-data";
import { type Locale } from "@/lib/i18n";
import { fill } from "@/lib/fill";
import { paintedOffers } from "@/lib/product/offers";
import { productCopy } from "@/lib/product/copy";
import type { SavedProduct } from "@/lib/shopper-list";
import type { NormalizedProduct } from "@/types/product";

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
    <nav aria-label={locale === "ar" ? "مسار التنقل" : "Breadcrumb"} className="text-[12px] text-ink-subtle">
      <ol className="flex flex-wrap items-center gap-1.5">
        <li>
          <a href={localeHref(locale, "/")} className="hover:text-primary">
            {copy.home}
          </a>
        </li>
        {category ? (
          <>
            <li aria-hidden>/</li>
            <li>
              <a href={localeHref(locale, categoryHref(category.slug))} className="hover:text-primary">
                {locale === "ar" ? category.nameAr ?? category.nameEn : category.nameEn}
              </a>
            </li>
          </>
        ) : null}
        {/* The full title repeats the H1. On a phone it costs a line and reads
            as plumbing, so the crumb is desktop-only (plan D3.3). */}
        <li className="hidden min-w-0 items-center gap-1.5 md:flex">
          <span aria-hidden>/</span>
          <span className="min-w-0 truncate text-ink-muted" aria-current="page">
            {title}
          </span>
        </li>
      </ol>
    </nav>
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
          <summary className="flex min-h-11 cursor-pointer items-center text-[13px] font-semibold text-ink">{item.q}</summary>
          <p className="mt-2 text-[12.5px] leading-[1.6] text-ink-subtle">{item.a}</p>
        </details>
      ))}
    </section>
  );
}

function variantDataOf(
  detail: CatalogProductDetail,
  history: PriceHistoryRead,
  locale: Locale,
): CatalogVariantData {
  const title =
    locale === "ar" ? detail.product.titleAr ?? detail.product.titleEn : detail.product.titleEn;
  // Never fall back to a suspect listing: it is not this product's price.
  const best =
    detail.offers.find((offer) => offer.id === detail.bestOfferId) ??
    detail.offers.find((offer) => !offer.suspect) ??
    null;
  const image = detail.gallery[0]?.url;
  const savedItem: SavedProduct = {
    id: detail.product.id,
    title,
    href: `/product/${encodeURIComponent(detail.product.slug)}`,
    price: Number(best?.totalKwd ?? "0.000"),
    storeCount: detail.storeCount,
    ...(detail.product.brand ? { brand: detail.product.brand } : {}),
    ...(image ? { imageSrc: proxiedImageSrc(image) ?? image } : {}),
    fallbackSrc: categoryArtOf(title),
    ...(best?.warrantyType === "official" ? { official: true } : {}),
  };
  const structuredProduct: NormalizedProduct = {
    productId: detail.product.id,
    slug: detail.product.slug,
    title,
    brand: detail.product.brand ?? "",
    ...(image ? { image: proxiedImageSrc(image) ?? image } : {}),
    offers: paintedOffers(detail).map((offer) => ({
      merchant: offer.retailer.name,
      // The page quotes the total including delivery, so the Offer node does
      // too — never a lower listed price than the buybox shows.
      price: Number(offer.totalKwd),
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
  return {
    detail,
    history,
    title,
    savedItem,
    structuredProduct,
    options: variantAxesOf(detail.product.specs, detail.product.titleEn),
  };
}

/**
 * The catalog product page (plan §5.3 item 3): gallery and key specs, every
 * Kuwait offer sorted by total including delivery with warranty/payment/stock,
 * the observed price history with buy guidance, a price alert, same-category
 * similar products and the questions shoppers ask.
 *
 * Only the requested variant's full detail and history are read and shipped;
 * the picker's other rows are summaries and open their own page.
 */
export function CatalogPdp({
  detail,
  history,
  variants = [],
  similar,
  locale,
  nowMs,
  probe = null,
}: {
  detail: CatalogProductDetail;
  history: PriceHistoryRead;
  /** The picker's rows (id, slug, axes, best total, store count). */
  variants?: CatalogVariantSummary[];
  similar: SimilarProduct[];
  locale: Locale;
  nowMs: number;
  probe?: string | null;
}) {
  const copy = productCopy(locale);
  const baseTitle =
    locale === "ar" ? detail.product.titleAr ?? detail.product.titleEn : detail.product.titleEn;
  const origin = siteOrigin();
  const canonicalUrl = `${origin}${localeHref(locale, `/product/${encodeURIComponent(detail.product.slug)}`)}`;
  // ONE painted product: the requested row's full detail and history. The
  // picker's other rows are summaries and open their own page.
  const base = variantDataOf(detail, history, locale);
  const picker: CatalogVariantSummary[] = variants.length > 0 ? variants : [
    {
      id: detail.product.id,
      slug: detail.product.slug,
      axes: base.options,
      bestTotalKwd: detail.bestTotalKwd,
      storeCount: detail.storeCount,
    },
  ];
  const jsonLd = buildProductStructuredData({
    product: base.structuredProduct,
    offers: base.structuredProduct.offers as unknown as import("@/lib/ingest/types").LiveOffer[],
    locale,
    country: "KW",
    nowMs,
    origin,
    canonicalUrl,
    storeCount: detail.storeCount,
  });

  return (
    <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-3 px-4 py-3 md:gap-6 md:py-5 lg:px-6">
      {jsonLd ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
        />
      ) : null}
      <Breadcrumb locale={locale} title={baseTitle} category={detail.product.category} />
      <CatalogPdpView
        variant={base}
        variants={picker}
        locale={locale}
        nowMs={nowMs}
        probe={probe}
        origin={origin}
      >
        <Similar similar={similar} detail={detail} locale={locale} copy={copy} />
        <Faq copy={copy} />
      </CatalogPdpView>
    </div>
  );
}

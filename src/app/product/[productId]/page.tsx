import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import { CatalogPdp } from "@/components/product/CatalogPdp";
import ProductPageViewBeacon from "@/components/ProductPageViewBeacon";
import { loadCatalogPdp } from "@/lib/product/read-pdp";
import { paintedOffers } from "@/lib/product/offers";
import { carriedProbe } from "@/lib/probe-carry";
import { resolveResultsMarket } from "@/lib/country";
import { countryLabel } from "@/lib/results-meta";
import { fill, getStrings } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { buildShareCard, shareCardMetadata } from "@/lib/social-card";
import { siteOrigin } from "@/lib/site-origin";
import { localeAlternates, localeHref } from "@/lib/locale-url";
import { canonicalPdpSearch } from "@/lib/canonical-url";
// The catalog PDP is Tailwind + the design-system components; the legacy
// surface sheet matched no rule on the served page (CSS coverage, 0% of
// 51 KB), so it was a second render-blocking request that only delayed the
// product heading's paint.
import "../../globals.css";

/**
 * The product page reads the catalog and nothing else (plan §5.3 item 3).
 *
 * One render path: `loadCatalogPdp` resolves a catalog id, a catalog slug, or
 * an old live-scrape slug onto the catalog product. A legacy slug redirects to
 * the catalog URL; an identity the catalog does not hold is a 404. No retailer
 * is fetched on the request path, so there is no live fan-out left to render.
 *
 * The head and the body share the memoized catalog read, so the preview price
 * and the painted offer set can never disagree.
 *
 * There is deliberately NO route-level `loading.tsx`: a segment-level loading
 * boundary flushes the 200 shell (and its skeleton) before this page's read
 * resolves, so `notFound()` could only paint the not-found UI inside an
 * already-started 200 response. Without the boundary the status is decided
 * from the read, and an unknown product is a real 404 in both locales.
 */
export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ productId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}): Promise<Metadata> {
  const { productId } = await params;
  const { c, market, probe } = await searchParams;
  const locale = await resolveRequestLocale();
  const country = resolveResultsMarket(market, c, undefined, undefined);
  const marketLabel = countryLabel(country, locale);
  const strings = getStrings(locale);
  const canonicalSearch = canonicalPdpSearch({ market, c, probe });
  const catalog = await loadCatalogPdp(productId);
  if (catalog) {
    // A legacy live-scrape slug resolves onto the catalog row. Redirect here,
    // before the page shell streams, so the response is a real 308 instead of
    // a meta-refresh fallback.
    if (!catalog.fallback && productId !== catalog.detail.product.id && productId !== catalog.detail.product.slug) {
      permanentRedirect(
        localeHref(locale, `/product/${encodeURIComponent(catalog.detail.product.slug)}`),
      );
    }
    const title =
      locale === "ar"
        ? catalog.detail.product.titleAr ?? catalog.detail.product.titleEn
        : catalog.detail.product.titleEn;
    const alternates = localeAlternates({
      locale,
      origin: siteOrigin(),
      path: `/product/${encodeURIComponent(catalog.detail.product.slug)}`,
      search: canonicalSearch,
    });
    const card = buildShareCard({
      surface: "product",
      locale,
      origin: siteOrigin(),
      canonicalUrl: alternates.canonical,
      name: title,
      offers: paintedOffers(catalog.detail).map((offer) => ({
        merchant: offer.retailer.name,
        price: Number(offer.totalKwd),
        currency: "KWD",
        url: offer.sourceUrl,
        inStock: offer.inStock,
        collectedAt: offer.fetchedAt,
        collectedAtEpochMs: Date.parse(offer.fetchedAt),
      })),
      coupons: [],
      scope: country,
      nowMs: catalog.nowMs,
      requireStamp: true,
    });
    return {
      title: fill(strings.productMetaTitle, { title, country: marketLabel }),
      description: fill(strings.productMetaDescription, {
        title,
        country: marketLabel,
      }),
      alternates: { canonical: alternates.canonical, languages: alternates.languages },
      ...shareCardMetadata(card),
    };
  }
  // No catalog row: a real 404. It is thrown here, in the metadata pass that
  // runs before the shell streams, because a `notFound()` in the page body
  // would answer 200 with the loading skeleton already flushed (the route has
  // a `loading.tsx`). The slug is never echoed into a title: an unknown
  // address must not mint a titled page on the domain.
  notFound();
}

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export default async function ProductPage({
  params,
  searchParams,
}: PageProps<"/product/[productId]">) {
  const { productId } = await params;
  const { probe: probeParam } = await searchParams;
  const probe = carriedProbe(probeParam);
  const locale = await resolveRequestLocale();
  const catalog = await loadCatalogPdp(productId);
  if (!catalog) notFound();
  // An old live-scrape slug resolves onto the catalog row; send the shopper
  // (and the crawler) to the one catalog URL instead of serving it twice.
  if (!catalog.fallback && productId !== catalog.detail.product.id && productId !== catalog.detail.product.slug) {
    permanentRedirect(
      localeHref(locale, `/product/${encodeURIComponent(catalog.detail.product.slug)}`),
    );
  }
  return (
    <>
      <ProductPageViewBeacon serveKey={randomUUID()} />
      {/* og:type=product is a valid Open Graph type that Next's metadata API
          rejects, so it is emitted here and hoisted into the head. */}
      <meta property="og:type" content="product" />
      <CatalogPdp
        detail={catalog.detail}
        history={catalog.history}
        variants={catalog.variants}
        similar={catalog.similar}
        locale={locale}
        nowMs={catalog.nowMs}
        probe={probe}
      />
    </>
  );
}

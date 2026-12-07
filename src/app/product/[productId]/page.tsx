import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { randomUUID } from "node:crypto";
import ProductHero from "@/components/ProductHero";
import { CatalogPdp } from "@/components/product/CatalogPdp";
import ProductPageViewBeacon from "@/components/ProductPageViewBeacon";
import ProductStructuredData from "@/components/ProductStructuredData";
import { loadCatalogPdp } from "@/lib/product/read-pdp";
// REEA-1714 — the PDP keeps a tagged visit tagged on its comparison links.
import { ProbeProvider } from "@/components/ProbeProvider";
import { carriedProbe } from "@/lib/probe-carry";
import { PRODUCTS } from "@/lib/feed";
import { loadPdpPageData } from "@/lib/pdp-page-data";
import { catalogDb } from "@/lib/catalog/db";
import { readPromotions } from "@/lib/promotions/read";
import type { Promotion } from "@/lib/promotions/apply";
import { seedCatalogPageWithLastObservation } from "@/lib/collect/last-observation";
import {
  canonicalProductIdForSlug,
  humanizeProductSlug,
  productTitleForId,
} from "@/lib/product-canonical";
import { cleanDisplayTitle } from "@/lib/display-title";
import { resolveResultsMarket } from "@/lib/country";
import { countryLabel } from "@/lib/results-meta";
import { fill, getStrings } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
// REEA-1713 — the explicit human-probe label on the product surface: a
// `probe=human` PDP serve contributes a first-card timing sample to
// `human_probe.by_surface.product`. The label is a request fact (header or the
// reserved `?probe=` parameter), never a UA guess.
import { readProbeLabelFromRequest } from "@/lib/probe-server";
import { recordHumanProbePdpSample } from "@/lib/metrics";
import { sanitizeSearchQuery } from "@/lib/search-params";
import { buildShareCard, shareCardMetadata } from "@/lib/social-card";
import { siteOrigin } from "@/lib/site-origin";
import { localeAlternates } from "@/lib/locale-url";
// REEA-1322 — the ONE canonical/share contract: non-default market only, no
// `q`/`o`/transient params in the PDP canonical.
import { canonicalPdpSearch } from "@/lib/canonical-url";
import "../../surfaces.css";
// REEA-1395 — external app sheet, imported after surfaces.css to keep the
// emitted link order (globals last) identical to the pre-1395 document.
import "../../globals.css";

/**
 * REEA-1189 — a product page is an indexed URL too: it must carry a
 * product-specific title/description and a self-referencing canonical that
 * matches the one URL the sitemap lists. The canonical id folds a live merge
 * slug onto its catalog identity when they name the same SKU, so the same
 * product never advertises two URLs.
 *
 * REEA-1335 — the same render now carries the share-preview card (og:/twitter:
 * tags). The price asserted there is derived from the SAME painted offer set
 * the hero renders: both callers share one request-scoped resolution
 * (lib/pdp-page-data.ts), so the preview can never advertise a price the page
 * does not show (AC-4). A pending page asserts no amount and says "Collecting
 * live prices" instead.
 */
/** Prefer the retailer's collected title; keep a readable slug only when it
 *  adds a token the collected title lacks (the storage a group title omits).
 *  A UUID slug never wins: it carries no words a shopper can read. */
function preferSpecificTitle(liveTitle: string, slugTitle: string): string {
  const live = liveTitle.trim();
  if (live === "") return slugTitle;
  const tokens = (value: string) =>
    value.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 1);
  const liveTokens = tokens(live);
  const slugTokens = tokens(slugTitle);
  if (slugTokens.every((token) => liveTokens.includes(token))) return live;
  const slugCoversLive = liveTokens.length > 0 && liveTokens.every((token) => slugTokens.includes(token));
  return slugCoversLive ? slugTitle : live;
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ productId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}): Promise<Metadata> {
  const { productId } = await params;
  const { c, market, q, o, probe } = await searchParams;
  const locale = await resolveRequestLocale();
  const country = resolveResultsMarket(market, c, undefined, undefined);
  const marketLabel = countryLabel(country, locale);
  const strings = getStrings(locale);
  const carriedQuery = sanitizeSearchQuery(q) ?? "";
  const seedToken = typeof o === "string" ? o : "";
  // Catalog-first: the product page reads the catalog, so the head names the
  // retailer's real product title (never a slug) and the preview price is the
  // same offer set the page paints. A live-only identity falls through to the
  // existing resolution below.
  const catalog = await loadCatalogPdp(productId);
  if (catalog) {
    const catalogTitle =
      locale === "ar"
        ? catalog.detail.product.titleAr ?? catalog.detail.product.titleEn
        : catalog.detail.product.titleEn;
    const catalogCanonical = localeAlternates({
      locale,
      origin: siteOrigin(),
      path: `/product/${encodeURIComponent(catalog.detail.product.slug)}`,
      search: canonicalPdpSearch({ market, c, probe }),
    });
    const best =
      catalog.detail.offers.find((offer) => offer.id === catalog.detail.bestOfferId) ??
      catalog.detail.offers[0];
    const card = buildShareCard({
      surface: "product",
      locale,
      origin: siteOrigin(),
      canonicalUrl: catalogCanonical.canonical,
      name: catalogTitle,
      offers: best
        ? [
            {
              merchant: best.retailer.name,
              price: Number(best.totalKwd),
              currency: "KWD",
              url: best.sourceUrl,
              inStock: best.inStock,
              collectedAt: best.fetchedAt,
              collectedAtEpochMs: Date.parse(best.fetchedAt),
            },
          ]
        : [],
      coupons: [],
      scope: country,
      nowMs: catalog.nowMs,
      requireStamp: true,
    });
    return {
      title: fill(strings.productMetaTitle, { title: catalogTitle, country: marketLabel }),
      description: fill(strings.productMetaDescription, {
        title: catalogTitle,
        country: marketLabel,
      }),
      alternates: { canonical: catalogCanonical.canonical, languages: catalogCanonical.languages },
      ...shareCardMetadata(card),
    };
  }
  // REEA-1335 — one request-scoped resolution shared with the page body below,
  // so the preview's asserted price is derived from the SAME painted offer set
  // the hero renders (AC-4). It is resolved before the head is built because a
  // catalog-backed page takes its own title and canonical id from the catalog
  // row: the raw uuid must never become a document title.
  const data = await loadPdpPageData(productId, country, carriedQuery, seedToken);
  const canonicalId = data?.catalogBacked
    ? data.canonicalProductId
    : canonicalProductIdForSlug(productId);
  // The board review: name the retailer's real product title, never a slug.
  // A curated feed row is authoritative; otherwise the collected title wins,
  // except where the readable slug adds a token the collected title lacks
  // (a live-only "Apple iPhone 17 Pro 512GB" page keeps the storage).
  const slugTitle = humanizeProductSlug(productId);
  const liveTitle = data ? cleanDisplayTitle(data.product.title) : "";
  const metaTitle = productTitleForId(canonicalId) ?? preferSpecificTitle(liveTitle, slugTitle);
  // The share preview names the title the page actually paints.
  const productName = liveTitle || metaTitle;
  const canonicalSearch = canonicalPdpSearch({ market, c, probe });
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: `/product/${encodeURIComponent(canonicalId)}`,
    search: canonicalSearch,
  });
  const card = buildShareCard({
    surface: "product",
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    name: productName,
    offers: data?.product.offers ?? [],
    coupons: data?.product.coupons ?? [],
    scope: country,
    nowMs: data?.renderStartMs ?? Date.now(),
    // REEA-1192 — the PDP paints only rows carrying their own observation
    // stamp; a catalog seed is an identity hint, never a price claim.
    requireStamp: true,
  });
  return {
    title: fill(strings.productMetaTitle, { title: metaTitle, country: marketLabel }),
    description: fill(strings.productMetaDescription, {
      title: metaTitle,
      country: marketLabel,
    }),
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    ...shareCardMetadata(card),
  };
}

// REEA-114: identities not in the catalog resolve through the live fan-out,
// so the page must render per request (server builds), not be pre-baked.
export const dynamic = "force-dynamic";
// Same measured-walk headroom tier as the results segment (REEA-391): the
// detail page runs its own live collection on cold visits, and the QA repro
// on the health funnel measured this walk past the old 20 s ceiling too.
export const maxDuration = 45;

/**
 * Plan §5.4 — the bank-card offers and validated coupons the catalog holds for
 * the stores on this page. Read-only and tiny (a handful of rows); the PDP is
 * dynamic, so this is one indexed query, not a retailer fetch. A catalog that
 * is not configured on this host yields no rows rather than failing the page.
 */
async function loadCatalogPromotions(): Promise<Promotion[]> {
  if (!process.env.DATABASE_URL) return [];
  try {
    return await readPromotions(catalogDb(), { now: new Date() });
  } catch {
    return [];
  }
}

/* Static export: pre-render one page per catalog product. */
export function generateStaticParams() {
  return PRODUCTS.map((p) => ({ productId: p.productId }));
}

export default async function ProductPage({
  params,
  searchParams,
}: PageProps<"/product/[productId]">) {
  const { productId } = await params;
  // REEA-170: the country selection rides the link from the results list, so
  // the detail view derives its prices/alternatives from the same filtered
  // offer set. No param → unchanged behavior.
  // REEA-1713 — `probe` is read for the human-probe product-surface sample;
  // REEA-1714 — the URL-borne tag rides the hero's navigation (never the
  // canonical/JSON-LD).
  const { c, market, q, o, probe: probeParam } = await searchParams;
  const probe = carriedProbe(probeParam);
  // REEA-1177 AC 6d-2 — the PDP carries the same addressable market state as
  // the shelf it was reached from; a direct visit defaults to Kuwait.
  const country = resolveResultsMarket(market, c, undefined, undefined);
  // REEA-1140 — the results card carries the query it was collected for, so
  // the detail page re-runs the SAME live fan-out and merge map. A slug-only
  // visit (shared link, sitemap) keeps the decode-from-slug path.
  const carriedQuery = sanitizeSearchQuery(q);
  // REEA-279 — chrome locale for the detail card, the live panel and the
  // back link; cookie → Accept-Language hint → "en".
  const locale = await resolveRequestLocale();
  // REEA-1246 (Bet 7) — the click carries the offer set the shelf card
  // rendered; REEA-1211 — a catalog seed falls back to the last completed
  // observation. REEA-1335 — the SAME resolver feeds generateMetadata above,
  // so the head and the hero describe one offer set and one baked clock.
  const seedToken = typeof o === "string" ? o : "";
  // Catalog-first: a catalog product renders the new product page from the
  // catalog read — gallery, offers, warranty/payment/delivery, price history,
  // alert and same-category similar products — with no live fan-out on the
  // request path. A live-only identity keeps the existing hero path.
  const catalog = await loadCatalogPdp(productId);
  if (catalog) {
    return (
      <>
        <ProductPageViewBeacon serveKey={randomUUID()} />
        <meta property="og:type" content="product" />
        <CatalogPdp
          detail={catalog.detail}
          history={catalog.history}
          family={catalog.family}
          similar={catalog.similar}
          locale={locale}
          nowMs={catalog.nowMs}
          probe={probe}
        />
      </>
    );
  }
  const [data, promotions] = await Promise.all([
    loadPdpPageData(productId, country, carriedQuery ?? "", seedToken),
    loadCatalogPromotions(),
  ]);
  if (!data) notFound();
  const {
    product: painted,
    renderStartMs,
    stagedCollection,
    canonicalProductId,
  } = data;
  // The JSON-LD node must describe the document it is embedded in: on
  // /ar/product/<slug> that is the AR canonical URL, not the English one.
  // Built from the same canonical contract generateMetadata uses.
  const canonicalUrl = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: `/product/${encodeURIComponent(canonicalProductId)}`,
    search: canonicalPdpSearch({ market, c }),
  }).canonical;
  // REEA-248 — the live per-product collection starts during the server
  // render; the panel's first retailer offer rides the streamed HTML. The
  // static preview host keeps its old client-initiated path.
  // REEA-882 — the page keeps the full StagedProductCollection handle and
  // registers `after()` on the run's finalStage, so the invocation outlives
  // the streamed response until the WHOLE run settles.
  const firstStage = stagedCollection?.then((s) => s?.firstStage ?? null);
  // REEA-1168 AC-7 — the PDP JSON-LD awaits the SAME staged run's terminal
  // snapshot (no second fan-out). It renders in its own Suspense boundary so
  // the shell/hero flush first and the script lands when the run settles.
  const finalStage = stagedCollection?.then((s) => s?.finalStage ?? null);
  if (stagedCollection) {
    after(() =>
      stagedCollection.then(
        (s) => s?.finalStage,
        // a start that never began has no run tail to keep alive.
        () => undefined,
      ),
    );
  }

  // REEA-1713 — the product-surface half of the human-probe window read. A
  // `probe=human` PDP serve clocks request start → the first live
  // per-product collection stage that carries ≥1 offer (the PDP's first live
  // card). The timestamp is captured here (the promise resolves on the paint
  // chain) and recorded in the after() tail, so the fold can never delay the
  // response. Aggregate-only: one band integer per serve, no per-offer row.
  const humanProbe = (await readProbeLabelFromRequest(probeParam)) === "human";
  const pdpFirstCardAt: { atMs: number | null } = { atMs: null };
  if (humanProbe && firstStage) {
    firstStage.then(
      (stage) => {
        if (stage && (stage.offers?.length ?? 0) > 0 && pdpFirstCardAt.atMs === null) {
          // eslint-disable-next-line react-hooks/purity -- the .then callback runs on the paint chain, after render, not during it
          pdpFirstCardAt.atMs = Date.now();
        }
      },
      () => undefined,
    );
    after(async () => {
      try {
        await firstStage.catch(() => null);
        if (pdpFirstCardAt.atMs !== null) {
          await recordHumanProbePdpSample(
            Math.max(0, pdpFirstCardAt.atMs - renderStartMs),
          );
        }
      } catch {
        // instrumentation must never fail the shopper path
      }
    });
  }

  // REEA-1360 §3.6 — the coupon surface must be able to appear on a catalog
  // PDP. A live identity group that carries no coupon array loses the curated
  // catalog coupon extras (the same extras `withCatalogId` already fills for
  // variations/alternatives); pass them from the server render so the client
  // surface never has to bundle the catalog. A served coupon always wins.
  const catalogRow = PRODUCTS.find((p) => p.productId === canonicalProductId);
  const fallbackCoupons = catalogRow?.coupons ?? [];
  // REEA-1360 reopen (REEA-1343) — the alternatives ledger renders a 64px
  // retailer image thumb. A catalog alternative carries no image of its own;
  // its LAST VERIFIED observation does (same evidence source the PDP seed
  // uses, no extra retailer hop). Missing observation → the monogram tile.
  const alternativesWithImages = await Promise.all(
    painted.alternatives.map(async (a) => {
      if (a.image) return a;
      const row = PRODUCTS.find((p) => p.productId === a.productId);
      if (!row) return a;
      const observed = await seedCatalogPageWithLastObservation(row);
      const image = observed.image ?? observed.offers.find((o) => o.image)?.image;
      return image ? { ...a, image } : a;
    }),
  );
  const paintedWithAlternatives = {
    ...painted,
    alternatives: alternativesWithImages,
  };

  // REEA-1396 — the per-serve key for the product-detail page-view beacon:
  // generated once per server render, so one serve = one `product_view`
  // beacon. It is local memory on the client and is NOT sent with the event,
  // so the stored row stays `{ type, id, ts }` (no query, no id, no session).
  const serveKey = randomUUID();

  return (
    <>
      {/* REEA-1396 — the shopper CTR basis on this surface: the share
          affordance and the offer CTAs here fire click beacons, so the page
          that carries them must contribute a shopper page view to the same
          basis. Without this, every PDP share click was a numerator-only
          increment (the W48 170-vs-24 gap). Renders nothing. */}
      <ProductPageViewBeacon serveKey={serveKey} />
      {/* REEA-1335 AC-1 — og:type=product is a valid Open Graph type that
          Next's metadata API rejects, so it is emitted here and React hoists
          it into the document head (server-rendered; no client JS needed). */}
      <meta property="og:type" content="product" />
      <ProbeProvider probe={probe}>
        <ProductHero
          product={paintedWithAlternatives}
          country={country}
          locale={locale}
          query={carriedQuery ?? ""}
          firstStage={firstStage}
          renderStartMs={renderStartMs}
          shareOrigin={siteOrigin()}
          fallbackCoupons={fallbackCoupons}
          promotions={promotions}
          alertProductId={productId}
        />
      </ProbeProvider>
      {finalStage ? (
        <Suspense fallback={null}>
          <ProductStructuredData
            final={finalStage}
            product={painted}
            country={country}
            locale={locale}
            nowMs={renderStartMs}
            canonicalUrl={canonicalUrl}
          />
        </Suspense>
      ) : null}
    </>
  );
}

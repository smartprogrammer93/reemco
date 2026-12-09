/**
 * The product page's catalog read (plan §5.3 item 3).
 *
 * One request-scoped resolution shared by the page and its metadata, so the
 * head and the painted page describe the same product and offer set. Returns
 * null when the id/slug is not a catalog product, and the page 404s.
 *
 * No retailer fetch happens here: every value is a Postgres read. A host with
 * no catalog (the CI paint gates and the static preview) renders the bundled
 * curated row through the same catalog page instead of 404ing, so the new
 * page — not the retired live-scrape one — is what those lanes measure.
 */
import { cache } from "react";
import { catalogDb } from "@/lib/catalog/db";
import { readPriceHistory, type PriceHistoryRead } from "@/lib/catalog/history-read";
import {
  readProduct,
  type CatalogGalleryImage,
  type CatalogOffer,
  type CatalogProductDetail,
} from "@/lib/catalog/product-read";
import { readSimilarProducts, type SimilarProduct } from "@/lib/catalog/similar-read";
import { slugify } from "@/lib/catalog/slug";
import {
  MAX_FAMILY_VARIANTS,
  readFamilyVariantRows,
  readFamilyVariantSummaries,
} from "@/lib/catalog/variants-read";
import { PRODUCTS } from "@/lib/feed";
import { canonicalProductIdForSlug } from "@/lib/product-canonical";
import { variantAxesOf, type VariantAxes } from "@/lib/product/variant-options";
import type { NormalizedProduct } from "@/types/product";

/** One row of the variant picker: what a chip shows, not a whole product. */
export interface CatalogVariantSummary {
  id: string;
  slug: string;
  axes: VariantAxes;
  /** Cheapest fresh in-stock total, or null when this variant has no fresh
   *  offer (the chip stays visible and disabled, with a reason). */
  bestTotalKwd: string | null;
  storeCount: number;
}

export interface CatalogPdpData {
  detail: CatalogProductDetail;
  history: PriceHistoryRead;
  /** The picker's rows, the requested product first (bounded). Only the
   *  requested product's full detail and history are read; every other row
   *  carries its id, slug, axes and two numbers. Opening a variant is a
   *  normal navigation to that variant's own page. */
  variants: CatalogVariantSummary[];
  similar: SimilarProduct[];
  /** The request's baked clock; every age label derives from it server-side. */
  nowMs: number;
  /** True when this host has no catalog and the bundled curated row stood in.
   *  Such a page renders at the requested URL; it is not a legacy alias. */
  fallback?: boolean;
}

function feedOffer(product: NormalizedProduct, offer: NormalizedProduct["offers"][number], index: number): CatalogOffer {
  const price = Number(offer.price).toFixed(3);
  return {
    id: `${product.productId}-${index}`,
    retailer: { slug: slugify(offer.merchant) || `store-${index}`, name: offer.merchant },
    sourceUrl: offer.url,
    fetchedAt: product.scrapedAt ?? new Date().toISOString(),
    priceKwd: price,
    deliveryFeeKwd: null,
    deliveryKnown: false,
    deliveryEta: null,
    totalKwd: price,
    inStock: offer.inStock !== false,
    stale: false,
    warrantyType: "unknown",
    paymentMethods: [],
    wasPriceKwd: null,
    wasObservedAt: null,
    dropPercent: null,
    promotions: [],
  };
}

function feedDetail(product: NormalizedProduct): CatalogProductDetail {
  const offers = product.offers.map((offer, index) => feedOffer(product, offer, index));
  const best = offers.find((offer) => offer.inStock) ?? null;
  const gallery: CatalogGalleryImage[] = product.image
    ? [
        {
          id: `${product.productId}-image`,
          url: product.image,
          stored: false,
          sourceUrl: product.image,
          retailerSlug: "",
          position: 0,
        },
      ]
    : [];
  return {
    product: {
      id: product.productId,
      slug: product.productId,
      titleEn: product.title,
      titleAr: null,
      brand: product.brand || null,
      status: "active",
      accessory: false,
      category: null,
      specs: {},
    },
    gallery,
    offers,
    bestOfferId: best?.id ?? null,
    bestTotalKwd: best?.totalKwd ?? null,
    offerCount: offers.length,
    inStockOfferCount: offers.filter((offer) => offer.inStock).length,
    storeCount: new Set(offers.map((offer) => offer.retailer.slug)).size,
    freshness: {
      latestOfferAt: offers[0]?.fetchedAt ?? null,
      freshOffers: offers.length,
      staleOffers: 0,
    },
    history: {
      firstObservedAt: null,
      lastObservedAt: null,
      observationCount: 0,
      days: null,
      collecting: true,
    },
  };
}

/** The painted product as the picker's first row. Its own detail carries the
 *  axes and numbers, so it never needs the stats read. */
function summaryOfDetail(detail: CatalogProductDetail): CatalogVariantSummary {
  return {
    id: detail.product.id,
    slug: detail.product.slug,
    axes: variantAxesOf(detail.product.specs, detail.product.titleEn),
    bestTotalKwd: detail.bestTotalKwd,
    storeCount: detail.storeCount,
  };
}

/** The bundled curated row through the catalog page, for a host without a
 *  catalog. Only a curated identity qualifies; a catalog UUID stays a 404. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function feedPdp(idOrSlug: string): CatalogPdpData | null {
  if (UUID.test(idOrSlug)) return null;
  const canonicalId = canonicalProductIdForSlug(idOrSlug);
  const product =
    PRODUCTS.find((candidate) => candidate.productId === canonicalId) ??
    PRODUCTS.find((candidate) => candidate.productId === idOrSlug);
  if (!product) return null;
  const detail = feedDetail(product);
  const history: PriceHistoryRead = {
    productId: product.productId,
    currentLowestKwd: detail.offers.find((offer) => offer.inStock)?.priceKwd ?? null,
    windows: [],
    summary: detail.history,
    guidance: { verdict: "unknown", currentVsMinPercent: null, currentVsMedianPercent: null },
  };
  return {
    detail,
    history,
    variants: [summaryOfDetail(detail)],
    similar: [],
    nowMs: Date.now(),
    fallback: true,
  };
}

/** Memoized per request: metadata and the page share one catalog read. */
export const loadCatalogPdp = cache(async (idOrSlug: string): Promise<CatalogPdpData | null> => {
  if (!process.env.DATABASE_URL) return feedPdp(idOrSlug);
  const db = catalogDb();
  const now = new Date();
  const detail = await readProduct(db, idOrSlug, { now });
  // A row the catalog does not hold is a 404. A catalog that cannot answer
  // throws instead: a pool timeout or a database error is a 5xx, never
  // "not found" (the page must not tell a shopper a product stopped existing
  // because Postgres was busy). A curated legacy slug still resolves from the
  // bundled feed when the catalog has no row for it.
  if (!detail) return feedPdp(idOrSlug);
  // REEA-1843 — these three reads are independent, so they run together
  // instead of as three sequential round trips. The product page is
  // `force-dynamic` and awaits this read before painting anything, so every
  // sequential stage was pure LCP: the mobile LCP gate measured the product
  // surface at 2872 ms against its 2500 ms budget once the family rows were
  // added here.
  const [history, similar, familyRows] = await Promise.all([
    readPriceHistory(db, detail.product.id, { now }),
    readSimilarProducts(db, detail.product.id, { now, limit: 4 }),
    // The family's other rows: same `family_id` root. A product with none
    // returns just itself, and the page hides the picker.
    readFamilyVariantRows(db, detail.product.id).catch(
      () => [] as { id: string; slug: string }[],
    ),
  ]);
  const siblings = familyRows
    .filter((row) => row.id !== detail.product.id)
    .slice(0, MAX_FAMILY_VARIANTS - 1);
  // The picker's rows come from ONE read over the stats the catalog already
  // keeps. The old path read every sibling in full — gallery, offers,
  // promotions, validated drops and a whole history window — and shipped all
  // of it to the browser to paint a storage chip.
  const summaries = siblings.length
    ? await readFamilyVariantSummaries(
        db,
        [detail.product.id, ...siblings.map((row) => row.id)],
        now,
      ).catch(() => [])
    : [];
  const summaryById = new Map(summaries.map((row) => [row.id, row]));
  const variants: CatalogVariantSummary[] = [summaryOfDetail(detail)];
  for (const sibling of siblings) {
    const row = summaryById.get(sibling.id);
    if (!row) continue;
    variants.push({
      id: row.id,
      slug: row.slug,
      axes: variantAxesOf(row.attributes, row.title_en),
      bestTotalKwd: row.best_total_kwd,
      storeCount: row.store_count,
    });
  }
  return { detail, history, variants, similar, nowMs: now.getTime() };
});

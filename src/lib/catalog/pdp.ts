/**
 * Catalog-backed PDP identity (Recovery Plan §3.1, §5.3).
 *
 * The results screen reads the catalog, so every result card links a catalog
 * product id (`/product/<uuid>`). The legacy PDP resolver only knew the bundled
 * feed and the live fan-out: it decoded the uuid into a nonsense phrase, so the
 * page painted a canonical neighbour (the BenQ card opened a Lenovo AIO) or
 * nothing at all ("Page not found", with the raw uuid as the title).
 *
 * This module is the one bridge from a catalog id or slug to the identity the
 * product page paints. It reads Postgres only — no retailer fetch on the
 * request path — and every row carries the moment the ingester observed it, so
 * the page can state its own age instead of borrowing this request's clock.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { catalogDb } from "@/lib/catalog/db";
import {
  readProduct,
  type CatalogOffer,
  type CatalogProductDetail,
} from "@/lib/catalog/product-read";
import type { CollectJob } from "@/lib/collect/types";
import type { StagedProductCollection } from "@/lib/collect/runner";
import { shelfProductCollection } from "@/lib/collect/runner";
import type { LiveOffer } from "@/lib/collect/types";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

/** A stamped catalog row, shaped as the offer the PDP renderer already reads. */
function offerOf(detail: CatalogProductDetail, offer: CatalogOffer): PriceOffer & LiveOffer {
  const price = Number(offer.priceKwd);
  const wasPrice = offer.wasPriceKwd == null ? null : Number(offer.wasPriceKwd);
  const image = detail.gallery[0]?.url;
  return {
    merchant: offer.retailer.name,
    domain: domainOf(offer.sourceUrl),
    price,
    currency: "KWD",
    market: "KW",
    url: offer.sourceUrl,
    inStock: offer.inStock,
    // A was-price only when Reemco observed it ourselves (lib/catalog/validated-price).
    ...(wasPrice != null && wasPrice > price ? { wasPrice } : {}),
    ...(image ? { image } : {}),
    collectedAt: offer.fetchedAt,
    collectedAtEpochMs: Date.parse(offer.fetchedAt),
    // Collected by the ingester, not re-checked in this render: the honest
    // status is "needs verification", never a borrowed "verified" claim.
    method: "cache",
  };
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * The catalog row as the product identity the page paints. Offers older than
 * the 48 h freshness window are dropped: they never set a best price, and the
 * results card never linked a product that had none.
 */
export function catalogIdentityOf(detail: CatalogProductDetail): NormalizedProduct {
  const fresh = detail.offers.filter((offer) => !offer.stale && !offer.suspect);
  const offers = fresh.map((offer) => offerOf(detail, offer));
  const latest = fresh.reduce<string | null>(
    (newest, offer) => (newest == null || offer.fetchedAt > newest ? offer.fetchedAt : newest),
    null,
  );
  const image = detail.gallery[0]?.url;
  return {
    productId: detail.product.id,
    title: detail.product.titleEn,
    brand: detail.product.brand ?? "",
    ...(image ? { image } : {}),
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    ...(latest ? { scrapedAt: latest, scrapedAtEpochMs: Date.parse(latest) } : {}),
    // Every row is a Kuwait retailer's own offer, read from our catalog.
    marketTier: "in_market",
    kwServingRetailers: detail.storeCount,
  };
}

/**
 * Resolve a catalog id or slug to the product the page paints. `null` when the
 * host has no catalog, the id is not a catalog product, or the read fails —
 * the caller then keeps the legacy live path (fail-open, never a 500).
 */
export async function readCatalogIdentity(
  idOrSlug: string,
  db?: CatalogDb,
): Promise<NormalizedProduct | null> {
  if (!db && !process.env.DATABASE_URL) return null;
  try {
    const detail = await readProduct(db ?? catalogDb(), idOrSlug, { now: new Date() });
    return detail ? catalogIdentityOf(detail) : null;
  } catch {
    return null;
  }
}

/**
 * The terminal collection a catalog PDP renders. The catalog answer IS the
 * page's answer (plan §3.1: no retailer fetch on the request path), so the
 * shelf never ages out and a product with no fresh offer still renders its own
 * honest empty state instead of starting a fan-out.
 */
export function catalogProductShelf(
  product: NormalizedProduct,
  nowMs: number = Date.now(),
): StagedProductCollection {
  // A catalog row's stamps are the ingester's observations, which are older
  // than the crawl-shelf TTL by design; age is the label's job, not a gate.
  const shelf = shelfProductCollection(product, nowMs, { anyAge: true });
  if (shelf) return shelf;
  const stamp = new Date(nowMs).toISOString();
  const job: CollectJob = {
    jobId: `catalog-${product.productId}`,
    productId: product.productId,
    status: "complete",
    mode: "cache",
    startedAt: stamp,
    finishedAt: stamp,
    subtasks: [],
    offers: [],
  };
  const snap = Promise.resolve(job);
  return { jobId: job.jobId, firstStage: snap, finalStage: snap };
}

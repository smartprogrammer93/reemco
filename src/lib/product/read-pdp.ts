/**
 * The product page's catalog read (plan §5.3 item 3).
 *
 * One request-scoped resolution shared by the page and its metadata, so the
 * head and the painted page describe the same product and offer set. Returns
 * null when this host has no catalog or the id/slug is not a catalog product,
 * which keeps the existing live path as the fallback for such identities.
 *
 * No retailer fetch happens here: every value is a Postgres read.
 */
import { cache } from "react";
import { catalogDb } from "@/lib/catalog/db";
import { readPriceHistory, type PriceHistoryRead } from "@/lib/catalog/history-read";
import { readProduct, type CatalogProductDetail } from "@/lib/catalog/product-read";
import { readSimilarProducts, type SimilarProduct } from "@/lib/catalog/similar-read";

export interface CatalogPdpData {
  detail: CatalogProductDetail;
  history: PriceHistoryRead;
  similar: SimilarProduct[];
  /** The request's baked clock; every age label derives from it server-side. */
  nowMs: number;
}

/** Memoized per request: metadata and the page share one catalog read. */
export const loadCatalogPdp = cache(async (idOrSlug: string): Promise<CatalogPdpData | null> => {
  if (!process.env.DATABASE_URL) return null;
  try {
    const db = catalogDb();
    const now = new Date();
    const detail = await readProduct(db, idOrSlug, { now });
    if (!detail) return null;
    const [history, similar] = await Promise.all([
      readPriceHistory(db, detail.product.id, { now }),
      readSimilarProducts(db, detail.product.id, { now, limit: 4 }),
    ]);
    return { detail, history, similar, nowMs: now.getTime() };
  } catch {
    // A catalog hiccup keeps the shopper served through the live fallback.
    return null;
  }
});

/**
 * REEA-1335 — one request-scoped PDP render resolver.
 *
 * The product page's head metadata now has to assert the SAME price the hero
 * paints (AC-4). That means `generateMetadata` and the page body must resolve
 * the identical offer set, from the identical click seed, with the identical
 * baked clock — and they must not pay for the live fan-out twice. `cache()`
 * is request-scoped and Next memoizes it across `generateMetadata`, layouts,
 * pages and server components (generate-metadata docs: "React cache can be
 * used if fetch is unavailable"), so both callers share one resolution.
 *
 * The returned `stagedCollection` is the page's own per-product re-check; the
 * page keeps its existing streaming/`after()` contract around it.
 */
import { cache } from "react";
import { catalogProductShelf, readCatalogIdentity } from "@/lib/catalog/pdp";
import { seedCatalogPageWithLastObservation } from "@/lib/collect/last-observation";
import { shelfProductCollection, startProductCollectionStaged } from "@/lib/collect/runner";
import type { StagedProductCollection } from "@/lib/collect/runner";
import type { CountryCode } from "@/lib/country";
import { marketViewScope, scopeProductsByMarket } from "@/lib/market";
import { decodeClickSeed, mergeSeededOfferRows } from "@/lib/pdp-click-seed";
import { canonicalProductIdForSlug } from "@/lib/product-canonical";
import { resolveProductIdentity } from "@/lib/product-identity";
import type { NormalizedProduct } from "@/types/product";

export interface PdpPageData {
  /** The identity the page paints (click seed + last observation applied). */
  product: NormalizedProduct;
  /** One baked server render clock for the whole request. */
  renderStartMs: number;
  /** The canonical product id the page's self-referencing URL uses. */
  canonicalProductId: string;
  /**
   * True when the page was resolved from the catalog (plan §3.1): the head
   * takes its title from the catalog row, and no retailer is fetched.
   */
  catalogBacked?: boolean;
  /** The page's staged per-product collection (undefined on static export). */
  stagedCollection: Promise<StagedProductCollection | null> | undefined;
}

/**
 * Resolve everything the PDP needs. Keyed on primitives so `cache()` can
 * dedupe the metadata call and the page call inside one request.
 */
export const loadPdpPageData = cache(
  async (
    productId: string,
    country: CountryCode | null,
    carriedQuery: string,
    seedToken: string,
  ): Promise<PdpPageData | null> => {
    const renderStartMs = Date.now();
    // Recovery Plan §3.1 — catalog-first. The results screen is catalog-backed,
    // so a result card links a catalog id, and that row IS the page. Read it,
    // paint it, and never fan out from the request path; the catalog row's own
    // observation stamps state the age. A non-catalog id keeps the legacy live
    // path below (sitemap slugs, shared links).
    const catalog = await readCatalogIdentity(productId);
    if (catalog) {
      return {
        product: catalog,
        renderStartMs,
        canonicalProductId: catalog.productId,
        catalogBacked: true,
        stagedCollection: process.env.STATIC_EXPORT
          ? undefined
          : Promise.resolve(catalogProductShelf(catalog, renderStartMs)),
      };
    }
    const product = await resolveProductIdentity(
      productId,
      country,
      carriedQuery === "" ? null : carriedQuery,
    );
    if (!product) return null;
    // REEA-1246 — the click carries the offer set the shelf card rendered. A
    // token that names another productId is ignored.
    const seed =
      product.productId === productId
        ? decodeClickSeed(seedToken === "" ? undefined : seedToken, productId, renderStartMs)
        : null;
    const seeded = seed
      ? {
          ...product,
          offers: mergeSeededOfferRows(
            product.offers,
            seed.rows,
          ) as unknown as typeof product.offers,
        }
      : product;
    // Same market scope the live path applies (REEA-1142).
    const shown = scopeProductsByMarket([seeded], marketViewScope(country))[0];
    // REEA-1211 — a catalog seed with no collection stamp paints only what
    // this request's live fan-out confirms; fall back to the last completed
    // observation when the live answer is empty.
    const painted = await seedCatalogPageWithLastObservation(shown);
    // REEA-1499 — labelled bounded-staleness shelf. When every painted row is
    // still inside the crawl-shelf TTL, this request serves the shelf (the
    // same live-collected rows with their honest "checked Xm ago" stamps) and
    // starts NO per-product fan-out. A shelf older than the TTL returns null,
    // so the live re-check runs exactly as before and refreshes it.
    // REEA-1322 AC4 — a link that carries the clicked-card `o=` seed is a
    // SHARED link: the PM decision says the recipient always runs a fresh
    // collection, so the seed is only a provisional first paint and the shelf
    // short-circuit must not turn it into a terminal answer. Bypass the shelf
    // on a seeded visit; a bare sitemap URL keeps the crawl shelf.
    const seededVisit = seed !== null;
    const shelf = seededVisit
      ? null
      : shelfProductCollection(painted, renderStartMs);
    const stagedCollection: Promise<StagedProductCollection | null> | undefined =
      process.env.STATIC_EXPORT
        ? undefined
        : shelf
          ? Promise.resolve(shelf)
          : startProductCollectionStaged(painted).then(
              (s) => s,
              () => null,
            );
    return {
      product: painted,
      renderStartMs,
      canonicalProductId: canonicalProductIdForSlug(productId),
      stagedCollection,
    };
  },
);

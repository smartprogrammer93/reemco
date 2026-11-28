/**
 * REEA-1306 — server-only `ItemList` JSON-LD for a `/c/<slug>` browse surface.
 *
 * The eight category pages are the acquisition front door, yet measured on the
 * served head `bde61bef5926` every one carried ZERO `application/ld+json`
 * blocks: a crawler saw a live shelf of products with no machine-readable list.
 *
 * This component folds the SAME stage promises the streamed shelf paints
 * through the renderer's own chain (`lib/category-shelf.ts`
 * `paintedCategoryCards` — in-market-first, one bounded early single, final
 * flush), so the `ItemList` describes exactly the cards, order and product
 * URLs the document paints. It adds no fetch and no admission slot: the live
 * per-retailer offers were already collected for this request, and the
 * structured data is a projection of that result, never a bundled catalogue.
 *
 * It renders inside its own Suspense boundary, so the shell (H1, canonical,
 * browse chrome) still flushes first and the script lands when the run
 * settles. No cards painted → null (an honest empty shelf makes no list claim).
 */
import type { CountryCode } from "@/lib/country";
import { paintedCategoryCards, type CategoryStage } from "@/lib/category-shelf";
import { siteOrigin } from "@/lib/site-origin";
import { buildCategoryItemList, serializeJsonLd } from "@/lib/structured-data";

export interface CategoryStructuredDataProps {
  /** One merged category flush per stage; the page builds these promises. */
  stages: readonly Promise<CategoryStage>[];
  country: CountryCode | null;
  /** The surface's visible label (the page's H1 copy). */
  name: string;
}

export default async function CategoryStructuredData(
  props: CategoryStructuredDataProps,
) {
  let cards;
  try {
    cards = await paintedCategoryCards(props.stages, props.country);
  } catch {
    // A failed paint chain has no list to describe.
    return null;
  }
  if (cards.length === 0) return null;

  const node = buildCategoryItemList({
    name: props.name,
    cards,
    origin: siteOrigin(),
  });
  if (!node) return null;

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(node) }}
    />
  );
}

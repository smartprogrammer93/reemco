import { siteOrigin } from "@/lib/site-origin";
import { buildCategoryItemList, serializeJsonLd } from "@/lib/structured-data";
import type { CategoryView } from "@/lib/category/view";

/**
 * The category page's `ItemList` JSON-LD (docs/specs/category.md C-08).
 *
 * Server-rendered in the document, built from the SAME cards the page paints
 * (paint order, same `/product/<id>` URLs), so a crawler sees exactly the list
 * the shopper sees. An empty category makes no list claim.
 */
export function CategoryStructuredData({ view }: { view: CategoryView }) {
  const node = buildCategoryItemList({
    name: view.name,
    cards: view.cards.map((card) => ({ productId: card.id, title: card.title })),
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

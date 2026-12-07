// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryStructuredData } from "@/components/category/CategoryStructuredData";
import type { CategoryView } from "@/lib/category/view";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

const UUID = "d22c48b4-4a04-44bd-8fad-52eefb2261dc";
const SLUG = "ninja-10-in-1-air-fryer-1760w-5-7l-on400me-silver-0f3b54fe";

function view(cards: { id: string; slug: string; href: string; title: string }[]) {
  return { name: "Air fryers", cards } as unknown as CategoryView;
}

function itemList(markup: string): {
  itemListElement: { position: number; name: string; url: string }[];
} {
  const json = markup
    .replace(/^<script type="application\/ld\+json">/, "")
    .replace(/<\/script>$/, "");
  return JSON.parse(json);
}

/**
 * The category JSON-LD must name the same URL the visible card links to and
 * the sitemap lists. The view model carries both the catalog UUID (`id`, the
 * database key) and the public slug (`slug`, the `/product/<slug>` URL); the
 * structured data may only use the slug. Before this pin, the component passed
 * `card.id`, so every category advertised `/product/<uuid>` — a URL that
 * resolves to an empty live shell and contradicts the page and the sitemap.
 */
describe("category ItemList structured data", () => {
  it("links each item to the public product slug, never the catalog UUID", () => {
    const markup = renderToStaticMarkup(
      CategoryStructuredData({
        view: view([{ id: UUID, slug: SLUG, href: `/product/${SLUG}`, title: "Ninja air fryer" }]),
      }),
    );
    const node = itemList(markup);
    expect(node.itemListElement).toHaveLength(1);
    expect(node.itemListElement[0].url).toBe(`${DEFAULT_SITE_ORIGIN}/product/${SLUG}`);
    expect(markup).not.toContain(UUID);
  });

  it("makes no list claim when the shelf paints no card", () => {
    expect(CategoryStructuredData({ view: view([]) })).toBeNull();
  });
});

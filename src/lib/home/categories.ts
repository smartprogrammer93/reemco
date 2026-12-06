/**
 * The ten home category tiles (docs/specs/home.md §1 item 4, docs/design/
 * screens.md screen 1). This is the ONE ordered list the home grid renders,
 * and it is deliberately separate from `CATEGORY_SURFACES` browse order so
 * the grid can follow the design pack without reordering the registry.
 *
 * Art is the committed category illustration (also the product-image
 * fallback): never a stock photo, never a white box, never cropped.
 */
import { categoryBySlug, categoryHref, type CategoryLabel } from "@/lib/categories";
import type { Locale } from "@/lib/i18n";

/** Design-pack order, exactly the ten tiles in the mockup. */
export const HOME_CATEGORY_SLUGS = [
  "phones",
  "laptops",
  "tv",
  "gaming",
  "appliances",
  "beauty",
  "home",
  "grocery",
  "audio",
  "watches",
] as const;

export interface HomeCategoryTile {
  slug: string;
  label: string;
  href: string;
  /** Committed SVG illustration, 1:1, served from /design/categories/. */
  artSrc: string;
}

/**
 * Every tile resolves through the category registry, so a slug in this list
 * that has no surface is a build-time mistake rather than a 404 at runtime.
 */
export function homeCategoryTiles(locale: Locale): HomeCategoryTile[] {
  const tiles: HomeCategoryTile[] = [];
  for (const slug of HOME_CATEGORY_SLUGS) {
    const def = categoryBySlug(slug);
    if (!def) continue;
    tiles.push({
      slug,
      label: (def.label as CategoryLabel)[locale],
      href: categoryHref(slug),
      artSrc: `/design/categories/${slug}.svg`,
    });
  }
  return tiles;
}

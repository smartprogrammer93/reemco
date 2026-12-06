import { CategoryTile } from "@/components/ds";
import { homeCategoryTiles } from "@/lib/home/categories";
import { homeCopy } from "@/lib/home/copy";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";

/**
 * Home category grid (docs/specs/home.md §1 item 4, H-04/H-05/H-06).
 *
 * Ten committed categories with the committed SVG art: 2 × 5 at 375,
 * 5 × 2 at 1440. Every tile is real navigation to `/c/<slug>`, so the grid
 * paints with the hero and never waits on a collection. Counts are omitted
 * until the catalog can supply a real number — the tile hides the line rather
 * than inventing one.
 */
export function CategoryGrid({ locale }: { locale: Locale }) {
  const copy = homeCopy(locale);
  const tiles = homeCategoryTiles(locale);
  return (
    <section id="categories" aria-labelledby="home-categories-title" className="mt-8 md:mt-12">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2
            id="home-categories-title"
            className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
          >
            {copy.categoriesTitle}
          </h2>
          <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">{copy.categoriesSub}</p>
        </div>
      </div>
      <ul className="mt-4 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-5 md:gap-5">
        {tiles.map((tile) => (
          <li key={tile.slug} className="min-w-0">
            <CategoryTile
              locale={locale}
              href={localeHref(locale, tile.href)}
              label={tile.label}
              illustrationSrc={tile.artSrc}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

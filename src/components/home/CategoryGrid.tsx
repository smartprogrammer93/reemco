import { CategoryTile } from "@/components/ds/CategoryTile";
import { homeCategoryTiles } from "@/lib/home/categories";
import { homeCopy } from "@/lib/home/copy";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";

/**
 * Home category rail (docs/specs/home.md §1 item 4, H-04/H-05/H-06).
 *
 * Ten committed categories with the committed SVG art. At 375 this is a
 * compact horizontal snap rail, not the spec's 2 × 5 grid: the board's
 * 2026-12-06 review measured the grid pushing every product below the first
 * screen, and directed a small-tile/two-row form instead. All ten categories
 * stay reachable in one swipe; at 1440 the rail becomes the 5 × 2 grid.
 * Every tile is real navigation to `/c/<slug>`. Counts are omitted until the
 * catalog can supply a real number — the tile hides the line rather than
 * inventing one.
 */
export function CategoryGrid({ locale }: { locale: Locale }) {
  const copy = homeCopy(locale);
  const tiles = homeCategoryTiles(locale);
  return (
    <section id="categories" aria-labelledby="home-categories-title" className="mt-4 md:mt-12">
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
      <ul className="mt-4 flex list-none snap-x snap-mandatory gap-3 overflow-x-auto p-0 pb-1 md:grid md:grid-cols-5 md:gap-5 md:overflow-visible">
        {tiles.map((tile) => (
          <li key={tile.slug} className="w-[96px] shrink-0 snap-start md:w-auto md:min-w-0">
            <CategoryTile
              compact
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

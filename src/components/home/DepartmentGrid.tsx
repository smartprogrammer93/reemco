import { DepartmentArtSprite } from "@/components/ds/DepartmentArt";
import { DepartmentTile } from "@/components/ds/DepartmentTile";
import {
  departmentCopy,
  departmentHref,
  departmentLabel,
  departmentText,
  TILE_DEPARTMENTS,
} from "@/lib/department-copy";
import { getDealsMaxDropPercent, getDepartmentSummaries } from "@/lib/departments/home";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";

/** The Deals tile: every department, not a department. */
const DEALS_TILE = {
  slug: "deals",
  href: "/price-drops",
  artSymbol: "dept-art-deals",
} as const;

/**
 * The home department grid (departments plan D2): the 7 tile departments plus
 * the Deals tile, 2 × 4 at 375 and one row at 1440. The badges are the live
 * catalog counts from `readDepartmentSummaries`; a department with no stock
 * shows no badge rather than a zero or an invented number.
 *
 * Server-rendered inside a Suspense boundary with a reserved skeleton, so the
 * hero H1 stays the LCP element and the grid cannot shift when it resolves.
 */
export async function DepartmentGrid({ locale }: { locale: Locale }) {
  const copy = departmentCopy(locale);
  const [summaries, dealsMaxDrop] = await Promise.all([
    getDepartmentSummaries(),
    getDealsMaxDropPercent(),
  ]);
  const storesBySlug = new Map(summaries.map((summary) => [summary.slug, summary.storeCount]));
  return (
    <section aria-labelledby="home-departments-title" className="mt-4">
      <DepartmentArtSprite />
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2
          id="home-departments-title"
          className="text-[16px] font-semibold leading-[1.3] text-white md:text-[20px]"
        >
          {copy.homeTitle}
        </h2>
        <p className="text-[12px] leading-[1.4] text-brand-100 md:text-[13px]">{copy.homeSub}</p>
      </div>
      <ul className="mt-3 grid list-none grid-cols-2 gap-2 p-0 md:grid-cols-8 md:gap-3">
        {TILE_DEPARTMENTS.map((department) => {
          const stores = storesBySlug.get(department.slug) ?? 0;
          return (
            <li key={department.slug} className="min-w-0">
              <DepartmentTile
                locale={locale}
                href={localeHref(locale, departmentHref(department.slug))}
                label={departmentLabel(department.slug, locale)}
                symbol={`dept-art-${department.slug}`}
                badge={stores > 0 ? departmentText(copy.storeCount, { count: stores }) : undefined}
              />
            </li>
          );
        })}
        <li className="min-w-0">
          <DepartmentTile
            locale={locale}
            href={localeHref(locale, DEALS_TILE.href)}
            label={locale === "ar" ? "العروض" : "Deals"}
            symbol={DEALS_TILE.artSymbol}
            tone="accent"
            badge={
              dealsMaxDrop && dealsMaxDrop > 0
                ? departmentText(copy.upToOff, { count: dealsMaxDrop })
                : undefined
            }
          />
        </li>
      </ul>
    </section>
  );
}

/** Reserved box at the grid's final height: streaming cannot move the hero. */
export function DepartmentGridSkeleton() {
  return (
    <section className="mt-4" aria-busy="true">
      <div className="h-[22px] w-[180px] rounded-sm bg-white/20" aria-hidden />
      <ul className="mt-3 grid list-none grid-cols-2 gap-2 p-0 md:grid-cols-8 md:gap-3">
        {Array.from({ length: 8 }).map((_, index) => (
          <li key={index} className="min-h-[132px] rounded-xl bg-white/10 md:min-h-[164px]" aria-hidden />
        ))}
      </ul>
    </section>
  );
}

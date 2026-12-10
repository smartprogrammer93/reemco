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
import { storeCountPhrase } from "@/lib/count-nouns";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";

/**
 * The home department grid (departments plan D2/D3): the 7 tile departments
 * plus the Deals tile, 2 × 4 at 375 and one row at 1440, in the illustrated
 * v2 treatment. Every department tile shows its store count from the shared
 * `readDepartmentSummaries` population (the board's department store rule,
 * REEA-1873); the Deals tile carries the validated drop badge. The label and
 * badge slots are fixed, so every tile is the same height and every label
 * shares a baseline.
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
    <section
      id="departments"
      aria-labelledby="home-departments-title"
      className="mt-5 scroll-mt-16 pb-6 md:mt-6 md:pb-8"
    >
      <DepartmentArtSprite />
      {/* Heading and subtitle stack on a phone, in both languages: side by
          side in AR the line re-wrapped when the webfont arrived, which moved
          the grid below it (the measured CLS source). */}
      <div className="flex flex-col gap-1 md:flex-row md:items-end md:justify-between md:gap-2">
        <h2
          id="home-departments-title"
          className="text-[16px] font-semibold leading-[1.3] text-white md:text-[20px]"
        >
          {copy.homeTitle}
        </h2>
        <p className="text-[12px] leading-[1.4] text-brand-100 md:text-[13px]">{copy.homeSub}</p>
      </div>
      <ul className="mt-3 grid list-none grid-cols-2 gap-2 p-0 md:grid-cols-8 md:gap-3">
        {TILE_DEPARTMENTS.map((department) => (
          <li key={department.slug} className="min-w-0">
            <DepartmentTile
              href={localeHref(locale, departmentHref(department.slug))}
              label={departmentLabel(department.slug, locale)}
              symbol={`dept-art-${department.slug}`}
              badge={storeCountPhrase(storesBySlug.get(department.slug) ?? 0, locale)}
            />
          </li>
        ))}
        <li className="min-w-0">
          <DepartmentTile
            href={localeHref(locale, "/price-drops")}
            label={locale === "ar" ? "العروض" : "Deals"}
            symbol="dept-art-deals"
            tone="accent"
            badge={
              dealsMaxDrop && dealsMaxDrop > 0
                ? departmentText(copy.upToOff, { count: dealsMaxDrop })
                : copy.dealsTile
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
    <section className="mt-5 pb-6 md:mt-6 md:pb-8" aria-busy="true">
      <div className="h-[22px] w-[180px] rounded-sm bg-white/20" aria-hidden />
      <ul className="mt-3 grid list-none grid-cols-2 gap-2 p-0 md:grid-cols-8 md:gap-3">
        {Array.from({ length: 8 }).map((_, index) => (
          <li key={index} className="min-h-[176px] rounded-xl bg-white/10 md:min-h-[196px]" aria-hidden />
        ))}
      </ul>
    </section>
  );
}

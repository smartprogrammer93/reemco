import LocaleLink from "@/components/LocaleLink";
import { DealCard } from "@/components/ds/DealCard";
import { formatKwd } from "@/components/ds/format";
import { HomeThumb } from "@/components/home/HomeThumb";
import {
  departmentCopy,
  departmentHref,
  departmentLabel,
  departmentText,
} from "@/lib/department-copy";
import { getHomeDepartmentSections } from "@/lib/departments/home";
import { homeCopy, isLatinText } from "@/lib/home/copy";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";

/**
 * Home: deals, trending and the store counts grouped by department
 * (departments plan D2). One catalog read feeds every section; a department
 * with no fresh offer is skipped, never padded.
 */
export async function DepartmentSections({ locale }: { locale: Locale }) {
  const copy = departmentCopy(locale);
  const home = homeCopy(locale);
  const sections = await getHomeDepartmentSections(locale);
  const visible = sections.filter(
    (section) => section.deals.length > 0 || section.trending.length > 0 || section.storeCount > 0,
  );
  if (visible.length === 0) return null;
  return (
    <div className="mt-8 flex flex-col gap-8 md:mt-12 md:gap-10">
      {visible.map((section) => {
        const name = departmentLabel(section.slug, locale);
        const href = departmentHref(section.slug);
        const counts = (
          <span className="text-[12.5px] leading-[1.4] text-ink-subtle">
            <bdi>
              {departmentText(copy.storeCount, { count: section.storeCount })}
              {" · "}
              {departmentText(copy.productCount, { count: section.productCount })}
            </bdi>
          </span>
        );
        // A department with counts but no validated drop or trending row is a
        // directory entry, not an empty section: one compact line, no hole.
        if (section.deals.length === 0 && section.trending.length === 0) {
          return (
            <section key={section.slug} aria-labelledby={`home-dept-${section.slug}-title`}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2
                    id={`home-dept-${section.slug}-title`}
                    className="text-[16px] font-semibold leading-[1.3] text-ink md:text-[18px]"
                  >
                    <bdi>{name}</bdi>
                  </h2>
                  {counts}
                </div>
                <LocaleLink
                  href={href}
                  className="inline-flex min-h-11 items-center text-[13px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  {departmentText(copy.seeDepartment, { name })}
                </LocaleLink>
              </div>
            </section>
          );
        }
        return (
          <section key={section.slug} aria-labelledby={`home-dept-${section.slug}-title`}>
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2
                  id={`home-dept-${section.slug}-title`}
                  className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
                >
                  <bdi>{name}</bdi>
                </h2>
                <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">
                  <bdi>
                    {departmentText(copy.storeCount, { count: section.storeCount })}
                    {" · "}
                    {departmentText(copy.productCount, { count: section.productCount })}
                  </bdi>
                </p>
              </div>
              <LocaleLink
                href={href}
                className="inline-flex min-h-11 items-center text-[13px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
              >
                {departmentText(copy.seeDepartment, { name })}
              </LocaleLink>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-5">
              {section.deals[0] ? (
                <DealCard
                  locale={locale}
                  href={localeHref(locale, section.deals[0].href)}
                  title={section.deals[0].title}
                  now={section.deals[0].now}
                  was={section.deals[0].was}
                  dropLabel={section.deals[0].dropLabel}
                  store={{ name: section.deals[0].storeName }}
                  imageSrc={section.deals[0].imageSrc}
                  imageAlt={section.deals[0].imageAlt}
                  fallbackSrc={section.deals[0].fallbackSrc}
                />
              ) : null}
              <div className="flex min-w-0 flex-col gap-2">
                {section.trending.map((row) => (
                  <LocaleLink
                    key={row.href}
                    href={row.href}
                    className="flex min-h-[64px] items-center gap-3 rounded-lg border border-line bg-surface p-2"
                  >
                    <HomeThumb
                      src={row.imageSrc}
                      fallbackSrc={row.fallbackSrc}
                      alt={row.imageAlt}
                      size={48}
                      className="h-12 w-12 shrink-0 rounded-sm bg-canvas object-contain p-1"
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        dir={isLatinText(row.title) ? "ltr" : undefined}
                        className={`line-clamp-2 text-[13px] font-semibold leading-[1.3] text-ink ${
                          isLatinText(row.title) ? "text-left" : ""
                        }`}
                      >
                        {row.title}
                      </span>
                      <span className="mt-0.5 block text-[12px] text-ink-subtle">
                        {home.from}{" "}
                        <bdi className="numeric font-semibold text-ink">
                          {formatKwd(row.fromPrice, locale)}
                        </bdi>
                      </span>
                    </span>
                  </LocaleLink>
                ))}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}

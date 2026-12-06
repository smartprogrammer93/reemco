import LocaleLink from "@/components/LocaleLink";
import { EmptyState } from "@/components/ds";
import { dealsCopy } from "@/lib/deals/copy";
import { localeHref } from "@/lib/locale-url";
import type { DealsView } from "@/lib/deals/view";
import { DealRow } from "./DealRow";

/**
 * The deals page body (docs/specs/deals.md): the H1 and its validation line,
 * the category chips, the validated rows, the plain-language validation note
 * and the "View all" control. Server-rendered — the first HTML response
 * already carries the rows; no spinner and no client fetch.
 */
export function DealsBody({ view }: { view: DealsView }) {
  const copy = dealsCopy(view.locale);
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 md:px-8">
      <nav aria-label={copy.breadcrumb} className="text-[12px] text-ink-subtle">
        <ol className="flex list-none items-center gap-1.5 p-0">
          <li>
            <LocaleLink href="/" className="hover:text-primary">
              {copy.breadcrumbHome}
            </LocaleLink>
          </li>
          <li aria-hidden>/</li>
          <li className="text-ink-muted">{copy.breadcrumb}</li>
        </ol>
      </nav>

      <header className="mt-3">
        <h1 className="text-[26px] font-semibold leading-[1.15] text-ink md:text-[34px] md:leading-[1.1]">
          {view.h1}
        </h1>
        <p className="mt-2 max-w-[62ch] text-[14px] leading-[1.5] text-ink-muted md:text-[15px]">
          {view.line}
        </p>
        <p className="mt-1 text-[12.5px] leading-[1.5] text-ink-subtle">{view.freshnessLabel}</p>
      </header>

      {view.empty ? (
        <div className="mt-6">
          <EmptyState
            title={view.emptyTitle}
            body={view.emptyBody}
            actionLabel={view.emptyAction}
            href={localeHref(view.locale, "/results")}
            illustrationSrc="/design/categories/home.svg"
          />
        </div>
      ) : (
        <>
          <section aria-label={copy.chipsLabel} className="mt-4">
            <ul className="flex list-none gap-2 overflow-x-auto p-0 pb-1 md:flex-wrap md:overflow-visible">
              <li className="shrink-0">
                <LocaleLink
                  href={localeHref(view.locale, view.route)}
                  aria-current={view.activeCategory === null ? "true" : undefined}
                  className={`inline-flex min-h-11 items-center rounded-pill border px-3.5 text-[12.5px] font-semibold ${
                    view.activeCategory === null
                      ? "border-primary bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-200"
                      : "border-line-strong bg-surface text-ink hover:border-primary"
                  }`}
                >
                  {copy.allCategories}
                </LocaleLink>
              </li>
              {view.chips.map((chip) => (
                <li key={chip.slug} className="shrink-0">
                  <LocaleLink
                    href={localeHref(view.locale, chip.href)}
                    aria-current={chip.active ? "true" : undefined}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-pill border px-3.5 text-[12.5px] font-semibold ${
                      chip.active
                        ? "border-primary bg-brand-50 text-brand-800 dark:bg-brand-950 dark:text-brand-200"
                        : "border-line-strong bg-surface text-ink hover:border-primary"
                    }`}
                  >
                    {chip.label}
                    <span className="numeric text-[11px] text-ink-subtle">{chip.count}</span>
                  </LocaleLink>
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={view.h1} className="mt-4 flex flex-col gap-3">
            {view.rows.map((row) => (
              <DealRow key={row.productId} row={row} locale={view.locale} cta={copy.cta} />
            ))}
          </section>

          <aside className="mt-6 flex gap-3 rounded-lg bg-brand-50 p-4 dark:bg-brand-950/40">
            <svg
              viewBox="0 0 20 20"
              width="18"
              height="18"
              aria-hidden
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              className="mt-0.5 shrink-0 text-brand-800 dark:text-brand-200"
            >
              <circle cx="10" cy="10" r="7.5" />
              <path d="M10 6.5v4M10 13.5h.01" />
            </svg>
            <div>
              <p className="text-[13px] font-semibold text-brand-800 dark:text-brand-200">
                {view.validationTitle}
              </p>
              <p className="mt-1 text-[12.5px] leading-[1.5] text-ink-muted">
                {view.validationBody}
              </p>
            </div>
          </aside>

          <div className="mt-6 flex justify-center">
            <LocaleLink
              href={localeHref(view.locale, view.viewAllHref)}
              className="inline-flex min-h-11 items-center justify-center rounded-md border border-line-strong bg-surface px-5 text-[13px] font-semibold text-ink hover:border-primary hover:text-primary"
            >
              {view.viewAllLabel}
            </LocaleLink>
          </div>
        </>
      )}
    </div>
  );
}

import { EmptyState } from "@/components/ds/EmptyState";
import { categoryHref } from "@/lib/categories";
import { localeHref } from "@/lib/locale-url";
import { DEPARTMENTS } from "@/lib/departments";
import { departmentHref, departmentLabel } from "@/lib/department-copy";
import { EXAMPLE_QUERIES } from "@/lib/example-queries";
import { suggest } from "@/lib/search/suggest";
import type { ResultsView } from "@/lib/results/view";

const copy = {
  en: {
    title: (query: string) => `No matches for “${query}”`,
    body: "We could not find that in our Kuwait catalog. Check the spelling, or start from a department below.",
    emptyTitle: "No products in Kuwait right now",
    emptyBody:
      "The catalog is still being filled from Kuwait stores. Try a department or a search.",
    suggestionPrefix: "Did you mean",
    departmentsHeading: "Start from a department",
    examplesHeading: "Popular searches",
    browse: "Browse all products",
    categoryAction: (label: string) => `Browse ${label}`,
  },
  ar: {
    title: (query: string) => `لا نتائج لـ «${query}»`,
    body: "لم نجد ذلك في كتالوج الكويت. تحقّق من الإملاء، أو ابدأ من قسم أدناه.",
    emptyTitle: "لا توجد منتجات في الكويت الآن",
    emptyBody: "الكتالوج قيد التعبئة من متاجر الكويت. جرّب قسمًا أو عملية بحث.",
    suggestionPrefix: "هل تقصد",
    departmentsHeading: "ابدأ من قسم",
    examplesHeading: "عمليات بحث شائعة",
    browse: "تصفّح كل المنتجات",
    categoryAction: (label: string) => `تصفح ${label}`,
  },
} as const;

/**
 * Zero-result state: one card that says what happened in the shopper's own
 * words ("No matches for …", never "similar items"), then the three ways out
 * of a dead end — a spelling suggestion when the catalog recognises a near
 * miss, the departments as navigation, and real example searches.
 *
 * The suggestion is only shown when the query is a plausible typo of a catalog
 * entry. A nonsense query gets no invented "did you mean"; it gets departments.
 */
export function ResultsEmpty({ view }: { view: ResultsView }) {
  const t = copy[view.locale];
  const query = view.query.trim();
  const suggestion = query.length >= 2 ? suggest(query, view.locale, 1)[0] : undefined;
  const showSuggestion =
    suggestion !== undefined && suggestion.query.toLowerCase() !== query.toLowerCase();
  const actionHref = view.category
    ? localeHref(view.locale, categoryHref(view.category.slug))
    : localeHref(view.locale, "/");
  const actionLabel = view.category ? t.categoryAction(view.category.label) : t.browse;
  return (
    <div className="flex flex-col gap-5">
      <EmptyState
        title={query.length > 0 ? t.title(query) : t.emptyTitle}
        body={query.length > 0 ? t.body : t.emptyBody}
        actionLabel={actionLabel}
        href={actionHref}
        illustrationSrc="/design/categories/home.svg"
      />
      {showSuggestion && (
        <p className="text-center text-[13.5px] leading-[1.5] text-ink-subtle">
          {t.suggestionPrefix}{" "}
          <a
            href={localeHref(view.locale, suggestion.href)}
            className="font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-200"
          >
            {suggestion.label}
          </a>
        </p>
      )}
      <nav aria-label={t.departmentsHeading} className="flex flex-col items-center gap-2">
        <span className="text-[12.5px] font-semibold text-ink-subtle">{t.departmentsHeading}</span>
        <ul className="flex list-none flex-wrap justify-center gap-2 p-0">
          {DEPARTMENTS.map((department) => (
            <li key={department.slug}>
              <a
                href={localeHref(view.locale, departmentHref(department.slug))}
                className="inline-flex min-h-9 items-center rounded-full border border-line-strong bg-surface px-3.5 text-[13px] font-medium text-ink hover:border-primary hover:text-primary"
              >
                {departmentLabel(department.slug, view.locale)}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex flex-col items-center gap-2">
        <span className="text-[12.5px] font-semibold text-ink-subtle">{t.examplesHeading}</span>
        <div className="flex flex-wrap justify-center gap-3">
          {EXAMPLE_QUERIES[view.locale].map((example) => (
            <a
              key={example}
              href={localeHref(view.locale, `/results?q=${encodeURIComponent(example)}`)}
              className="text-[13px] text-brand-700 underline-offset-2 hover:underline dark:text-brand-200"
            >
              {example}
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}

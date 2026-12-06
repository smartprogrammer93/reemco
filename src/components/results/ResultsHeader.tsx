import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/components/ds/format";

const copy = {
  en: {
    home: "Home",
    results: "Search results",
    all: "All products",
    searchLabel: "Search products",
    searchPlaceholder: "Search products in Kuwait",
    searchButton: "Search",
  },
  ar: {
    home: "الرئيسية",
    results: "نتائج البحث",
    all: "كل المنتجات",
    searchLabel: "ابحث عن منتجات",
    searchPlaceholder: "ابحث عن منتجات في الكويت",
    searchButton: "بحث",
  },
} as const;

/**
 * The results page's fixed head: breadcrumb, H1 and the query field. It renders
 * before the catalogue answer so the largest-contentful paint is the query
 * itself, not a skeleton, and it never moves when the grid streams in.
 *
 * The search field is a plain GET form: it prefills the current query so a
 * shopper can refine it without going back to Home, and it works with no JS.
 */
export function ResultsHeader({ query, locale }: { query: string; locale: Locale }) {
  const t = copy[locale];
  const heading = query.length > 0 ? query : t.all;
  return (
    <header className="mb-3">
      <nav aria-label={locale === "ar" ? "مسار التنقل" : "Breadcrumb"} className="mb-2 text-[12px] text-ink-subtle">
        <a href={localeHref(locale, "/")} className="hover:text-primary">
          {t.home}
        </a>
        <span aria-hidden className="px-1.5">
          /
        </span>
        <span className="text-ink-muted">{query.length > 0 ? query : t.results}</span>
      </nav>
      <h1 className="text-[26px] font-bold leading-[1.15] tracking-[-0.4px] text-ink md:text-[34px]">
        {heading}
      </h1>
      <form action={localeHref(locale, "/results")} method="get" role="search" className="mt-3 flex items-center gap-2">
        <label htmlFor="results-q" className="sr-only">
          {t.searchLabel}
        </label>
        <input
          id="results-q"
          name="q"
          type="search"
          dir="auto"
          autoComplete="off"
          defaultValue={query}
          placeholder={t.searchPlaceholder}
          className="h-11 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle"
        />
        <button
          type="submit"
          className="inline-flex h-11 shrink-0 items-center justify-center rounded-md bg-primary px-4 text-[13px] font-semibold text-on-primary hover:bg-primary-hover"
        >
          {t.searchButton}
        </button>
      </form>
    </header>
  );
}

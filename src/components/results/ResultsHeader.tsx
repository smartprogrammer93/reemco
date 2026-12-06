import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/components/ds/format";

const copy = {
  en: { home: "Home", results: "Search results", all: "All products" },
  ar: { home: "الرئيسية", results: "نتائج البحث", all: "كل المنتجات" },
} as const;

/**
 * The results page's fixed head: breadcrumb + H1. It renders before the
 * catalogue answer so the largest-contentful paint is the query itself, not a
 * skeleton, and it never moves when the grid streams in.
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
    </header>
  );
}

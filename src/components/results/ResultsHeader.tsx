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
export function ResultsHeader({
  query,
  locale,
  dept,
  departmentName,
  storeSlug,
  storeName,
}: {
  query: string;
  locale: Locale;
  /** The department scope this result view is in, if the shopper picked one. */
  dept?: string | null;
  departmentName?: string | null;
  /** The store scope (`?store=`), so the page says whose catalogue it is. */
  storeSlug?: string | null;
  storeName?: string | null;
}) {
  const t = copy[locale];
  const heading = query.length > 0 ? query : storeName ?? departmentName ?? t.all;
  return (
    <header className="mb-3">
      <nav aria-label={locale === "ar" ? "مسار التنقل" : "Breadcrumb"} className="mb-2 text-[12px] text-ink-subtle">
        <a href={localeHref(locale, "/")} className="hover:text-primary">
          {t.home}
        </a>
        <span aria-hidden className="px-1.5">
          /
        </span>
        {storeSlug && storeName ? (
          <>
            <a href={localeHref(locale, `/store/${encodeURIComponent(storeSlug)}`)} className="hover:text-primary">
              <bdi>{storeName}</bdi>
            </a>
            <span aria-hidden className="px-1.5">
              /
            </span>
          </>
        ) : null}
        {dept && departmentName ? (
          <>
            <a href={localeHref(locale, `/d/${dept}`)} className="hover:text-primary">
              <bdi>{departmentName}</bdi>
            </a>
            <span aria-hidden className="px-1.5">
              /
            </span>
          </>
        ) : null}
        <span className="text-ink-muted">{query.length > 0 ? query : t.results}</span>
      </nav>
      <h1 className="text-[26px] font-bold leading-[1.15] tracking-[-0.4px] text-ink md:text-[34px]">
        {heading}
      </h1>
    </header>
  );
}

import { EmptyState } from "@/components/ds/EmptyState";
import { categoryHref } from "@/lib/categories";
import { localeHref } from "@/lib/locale-url";
import type { ResultsView } from "@/lib/results/view";

const copy = {
  en: {
    title: "No offers in Kuwait right now",
    body: (query: string) =>
      `We could not find “${query}” in stock at a Kuwait store. Try a nearby category or a broader spelling.`,
    action: "Browse products",
    categoryAction: (label: string) => `Browse ${label}`,
  },
  ar: {
    title: "لا توجد عروض في الكويت الآن",
    body: (query: string) =>
      `لم نجد «${query}» متوفرًا لدى متجر كويتي. جرّب فئة قريبة أو صياغة أوسع.`,
    action: "تصفح المنتجات",
    categoryAction: (label: string) => `تصفح ${label}`,
  },
} as const;

/**
 * Zero-result state: one card, the query echoed verbatim, one action that
 * lands on a real category page. No spinner, no "similar items" apology, no
 * invented product.
 */
export function ResultsEmpty({ view }: { view: ResultsView }) {
  const t = copy[view.locale];
  const actionHref = view.category
    ? localeHref(view.locale, categoryHref(view.category.slug))
    : localeHref(view.locale, "/");
  const actionLabel = view.category
    ? t.categoryAction(view.category.label)
    : t.action;
  return (
    <EmptyState
      title={t.title}
      body={t.body(view.query)}
      actionLabel={actionLabel}
      href={actionHref}
      illustrationSrc="/design/categories/home.svg"
    />
  );
}

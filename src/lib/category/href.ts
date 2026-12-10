/**
 * The browse-address helpers, kept out of `category/view.ts` on purpose.
 *
 * `CategoryControls` is a client component. Importing these two pure helpers
 * from the view module pulled the whole 700-line view — the catalog read, the
 * relevance and Arabic-lexicon modules, `results/view` and the category copy —
 * into the browser to build a URL string. They depend on types only.
 */
import type { Locale } from "@/lib/i18n";

export type CategorySort = "relevance" | "price" | "price_desc" | "drop" | "stores";

export function categoryViewHref(input: {
  locale: Locale;
  slug: string;
  filters?: Record<string, string[]>;
  sort?: CategorySort;
  page?: number;
  showAll?: boolean;
  /** `/d/<department>` for the department category page; `/c` by default. */
  basePath?: string;
  /** A page-level department scope to keep (a store page dept scope). */
  dept?: string | null;
}): string {
  const params = new URLSearchParams();
  if (input.dept) params.set("dept", input.dept);
  if (input.sort !== undefined && input.sort !== "relevance") params.set("sort", input.sort);
  for (const [id, values] of Object.entries(input.filters ?? {})) {
    if (values.length > 0) params.set(id, values.join(","));
  }
  if (input.page !== undefined && input.page > 1) params.set("page", String(input.page));
  if (input.showAll) params.set("all", "1");
  const qs = params.toString();
  return `${input.basePath ?? "/c"}/${input.slug}${qs ? `?${qs}` : ""}`;
}

export function toggleCategoryFacet(
  filters: Record<string, string[]>,
  id: string,
  value: string,
): Record<string, string[]> {
  const current = filters[id] ?? [];
  const next = current.includes(value)
    ? current.filter((entry) => entry !== value)
    : [...current, value];
  return { ...filters, [id]: next };
}

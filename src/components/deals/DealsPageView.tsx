import { catalogDb } from "@/lib/catalog/db";
import { readDeals, type DealsRead } from "@/lib/catalog/deals-read";
import { DEALS_PAGE_SIZE, buildDealsView, type DealsParams } from "@/lib/deals/view";
import type { Locale } from "@/lib/i18n";
import { DealsBody } from "./DealsBody";

/**
 * The shared deals page body for `/deals` and `/price-drops`. Both routes
 * render the SAME catalog read and the same view model, so they cannot show
 * different validated sets or orders (docs/specs/deals.md D-10).
 *
 * A missing database degrades to the specified empty state rather than a 500:
 * the page is a shopper surface, not a data console.
 */
export async function DealsPageView({
  route,
  locale,
  params,
}: {
  route: string;
  locale: Locale;
  params: DealsParams;
}) {
  const now = new Date();
  let read: DealsRead;
  try {
    read = await readDeals(catalogDb(), {
      now,
      limit: params.all ? 100 : DEALS_PAGE_SIZE,
      categorySlug: params.category,
    });
  } catch {
    read = {
      generatedAt: now.toISOString(),
      catalogUpdatedAt: null,
      total: 0,
      drops: [],
      categories: [],
    };
  }
  const view = buildDealsView(read, params, locale, now.getTime(), route);
  return <DealsBody view={view} />;
}

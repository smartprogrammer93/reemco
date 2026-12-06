import { catalogDb } from "@/lib/catalog/db";
import { readDeals, type DealsRead } from "@/lib/catalog/deals-read";
import { buildDealsView, type DealsParams } from "@/lib/deals/view";
import type { Locale } from "@/lib/i18n";
import { DealsBody } from "./DealsBody";

/**
 * The shared deals page body for `/deals` and `/price-drops`. Both routes
 * render the SAME catalog read and the same view model, so they cannot show
 * different validated sets or orders (docs/specs/deals.md D-10).
 *
 * The read is capped at 100 (the API's own limit) and the view owns the
 * category chips, the dedupe and the 12-row first page. The page never sends a
 * category filter to the database: chips are built from the whole validated
 * set, so a chip can never point at an empty list.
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
      limit: 100,
      categorySlug: null,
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

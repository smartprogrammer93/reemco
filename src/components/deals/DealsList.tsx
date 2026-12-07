"use client";

import type { Locale } from "@/components/ds/format";
import { LoadMore } from "@/components/infinite/LoadMore";
import { useInfiniteBatches } from "@/components/infinite/use-infinite-batches";
import type { DealsRowView } from "@/lib/deals/view";
import { DealRow } from "./DealRow";

/**
 * The validated deal rows. The server paints the batches the URL asked for;
 * the client appends the next batch in place as the shopper nears the bottom,
 * so earlier drops stay on screen and the footer stays reachable after four
 * automatic loads. The plain anchor remains for crawlers, no-JS and retries.
 */
export function DealsList({
  locale,
  initialRows,
  initialPage,
  total,
  hasMore,
  endpoint,
  baseHref,
  cta,
}: {
  locale: Locale;
  initialRows: DealsRowView[];
  initialPage: number;
  total: number;
  hasMore: boolean;
  endpoint: string;
  baseHref: string;
  cta: string;
}) {
  const pager = useInfiniteBatches<DealsRowView>({
    initialItems: initialRows,
    initialPage,
    initialTotal: total,
    initialHasMore: hasMore,
    endpoint,
    baseHref,
    locale,
    idOf: (row) => row.productId,
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3" data-product-count={pager.items.length}>
        {pager.items.map((row) => (
          <DealRow key={row.productId} row={row} locale={locale} cta={cta} />
        ))}
      </div>
      <LoadMore
        locale={locale}
        nextHref={pager.nextHref}
        hasMore={pager.hasMore}
        loading={pager.loading}
        announcement={pager.announcement}
        loaded={pager.items.length}
        sentinelRef={pager.sentinelRef}
        onLoad={pager.loadMore}
        variant="row"
      />
    </div>
  );
}

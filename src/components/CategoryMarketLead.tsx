/**
 * REEA-1296 AC2 — the page-level market-lead statement for a `/c/<slug>`
 * surface.
 *
 * A server component on purpose: it folds the SAME per-flush paint chain the
 * streaming shelf runs (lib/category-shelf.ts `paintedCategoryCards`) and
 * speaks for the cards the shopper actually gets, not for the final snapshot.
 * Measured live while building this: an earlier flush painted a Kuwait offer
 * the settled snapshot no longer carried, so a statement computed from the
 * final snapshot claimed "No Kuwait offer" above a shelf that plainly held
 * one. Reading the painted set removes that contradiction by construction.
 *
 * It renders nothing when the leading cards hold an in-market offer. When they
 * do not, it states the fallback and the markets the prices come from, so a
 * foreign figure can never read as the surface market's best price. The shelf
 * card itself already withholds the "Best price" badge on a foreign-only row;
 * this line is the page-level half of the same honesty rule.
 */
import type { CountryCode } from "@/lib/country";
import {
  categoryMarketLead,
  paintedCategoryCards,
  type CategoryStage,
} from "@/lib/category-shelf";
import {
  categoryPageCopy,
  marketLeadLabel,
  marketLeadList,
} from "@/lib/categories";
import { fill, type Locale } from "@/lib/i18n";

export interface CategoryMarketLeadProps {
  /** One merged category flush per stage; the page builds these promises. */
  stages: readonly Promise<CategoryStage>[];
  country: CountryCode | null;
  locale: Locale;
}

export default async function CategoryMarketLead({
  stages,
  country,
  locale,
}: CategoryMarketLeadProps) {
  const painted = await paintedCategoryCards(stages, country);
  const lead = categoryMarketLead(painted, country);
  if (!lead.noMarketOffer) return null;
  const copy = categoryPageCopy(locale);
  return (
    <p className="rc-cat-market-lead" role="status" data-category-no-market-offer="true">
      {fill(copy.noMarketLead, {
        market: marketLeadLabel(country, locale),
        markets: marketLeadList(lead.markets, locale),
      })}
    </p>
  );
}

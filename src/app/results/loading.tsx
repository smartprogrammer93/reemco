/**
 * Results loading state. The catalogue answer is read on the server, so the
 * flash is the same plain card skeleton the page uses as its Suspense
 * fallback: photo plate, title lines, price bar and store line, with one
 * quiet loading line. No live-store counter, no spinner, no fake price.
 *
 * The heading and count ghosts are invisible reserves: the settled h1 and
 * meta line land in their own boxes, so the streamed page cannot shift the
 * grid the shopper is already looking at.
 *
 * `data-collection-pending` is a machine marker only (never shopper copy):
 * /api/health/deep reads it to treat this first flush as not-yet-settled
 * instead of a zero-card outage. `results-viewport-reserve` keeps the footer
 * out of the first viewport while the answer loads.
 */
import { resolveRequestLocale } from "@/lib/i18n-server";
import { HeadingGhost, MetaGhost } from "@/components/SkeletonSlots";
import { ResultsSkeleton } from "@/components/results/ResultsSkeleton";
// The loading boundary renders inside the layout, so its segment graph names
// the external app sheet too (deduped with the page import).
import "../globals.css";

export default async function ResultsLoading() {
  // The flash locale follows the request's own query text (next-url on a
  // navigation, x-query-text on the initial GET), so an Arabic search never
  // flashes English loading chrome.
  const locale = await resolveRequestLocale();
  return (
    <div
      className="results-viewport-reserve mx-auto w-full space-y-4 py-6"
      style={{ maxWidth: "var(--rc-layout-max-w)", paddingInline: "var(--rc-gutter)" }}
      data-collection-pending="true"
      aria-busy="true"
    >
      <HeadingGhost />
      <MetaGhost />
      <ResultsSkeleton locale={locale} />
    </div>
  );
}

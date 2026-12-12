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
import { categoryArtOf } from "@/lib/category-art";
import { requestQueryText, resolveRequestLocale } from "@/lib/i18n-server";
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
  // The query's category illustration is the media a photo-less first card
  // paints — and the largest paint the LCP clock names. The loading shell owns
  // the head (the page body streams after it), so the preload belongs here;
  // the card preloads that name a stored photo ride the metadata instead.
  const queryText = await requestQueryText();
  const lcpArt = queryText ? categoryArtOf(queryText) : undefined;
  return (
    <div
      className="results-viewport-reserve mx-auto w-full space-y-4 py-6"
      style={{ maxWidth: "var(--rc-layout-max-w)", paddingInline: "var(--rc-gutter)" }}
      data-collection-pending="true"
      aria-busy="true"
    >
      {lcpArt ? <link rel="preload" as="image" href={lcpArt} /> : null}
      <HeadingGhost />
      <MetaGhost />
      <ResultsSkeleton locale={locale} />
    </div>
  );
}

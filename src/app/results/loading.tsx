/**
 * REEA-114 — results loading state. REEA-1362 rebuilds it as the state
 * library's collecting panel (Mizan spec §3.13 / §4.2): a 64px collection
 * strip from the first paint (`20 STORES`, `CHECKING LIVE STORES…`,
 * `aria-busy="true"`) and three reserved 64px rows (rank, 8px sunken bar +
 * 38% brand overlay, `WAITING…` 8px amber). No spinner, no fake price.
 *
 * REEA-1478 — the strip's pending line states the dispatched denominator, not
 * `0 / 20 ANSWERED`: this skeleton is part of the served document, and the
 * page's priced rows stream into that same document, so a "0 answered" claim
 * here would contradict them.
 *
 * REEA-224 identical-markup rule: the panel is the SAME module
 * ResultsClient.LoadingFallback renders, so a streamed chunk swaps into its
 * own slot instead of pushing the rows below it down. The heading and
 * coverage-line reserves stay (REEA-778 lh tier) so the settled h1 and meta
 * land in their own boxes.
 *
 * REEA-822: the container carries .results-viewport-reserve so the loading
 * flash fills the first viewport and the footer never paints inside it.
 */
import { resolveRequestLocale } from "@/lib/i18n-server";
import { HeadingGhost, MetaGhost } from "@/components/SkeletonSlots";
import { CollectionLoadingPanel } from "@/components/ResultsStateLibrary";
// REEA-1395 — the loading boundary renders inside the layout, so its segment
// graph names the external app sheet too (deduped with the page import).
import "../globals.css";

export default async function ResultsLoading() {
  // REEA-279 — the loading stamp is chrome: it comes from the table too.
  // REEA-448 G2 / REEA-447 R2 — resolveRequestLocale folds in the segment
  // query text itself (Next's own `next-url` header on navigation renders,
  // else the query forwarded by src/proxy.ts on the initial GET), so an Arabic
  // query decides the flash locale and the loading chrome never flashes
  // English under an Arabic title.
  const locale = await resolveRequestLocale();
  return (
    <div
      className="results-viewport-reserve mx-auto w-full space-y-4 py-6"
      style={{ maxWidth: "var(--rc-layout-max-w)", paddingInline: "var(--rc-gutter)" }}
    >
      <CollectionLoadingPanel locale={locale} />
      <HeadingGhost />
      {/* REEA-1773 — the coverage sentence is gone, so the flash reserves the
          count line's own box instead of a coverage-line ghost that would
          collapse after the stream. */}
      <MetaGhost />
    </div>
  );
}

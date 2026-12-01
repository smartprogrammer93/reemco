/**
 * REEA-1516 AC-1 — the page-level collection age for a `/c/<slug>` shelf.
 *
 * The category surface must state WHEN the shelf it paints was collected, in
 * the same grammar the results page already uses (`collected live 22s ago` /
 * `جُمعت مباشرة قبل 22 ثانية`), placed ABOVE the first card. Before this the
 * only age lived inside the settled summary below the cards and used the
 * sub-minute "just now" bucket, so a warm shelf 20 s old read exactly like a
 * fresh one and a crawler looking for the numeric age found none.
 *
 * The label reads the SAME final flush the shelf renders and the same baked
 * `renderStartMs` clock the cards use, so it cannot describe a different shelf
 * age than the one on screen. `just now` (or `الآن`) is reserved for a shelf
 * whose newest observation is under a second old; the 60 s+ buckets come from
 * the shared `collectedAgeLabel` ladder (60 s → `1m ago`), so a shelf older
 * than a minute never renders "just now".
 *
 * Server component: it suspends on the final stage promise the page already
 * started, so it costs no second fan-out and paints in its own boundary above
 * the shelf (the first card keeps streaming independently).
 */
import type { CategoryStage } from "@/lib/category-shelf";
import { categoryPageCopy } from "@/lib/categories";
import { collectedAgeLabel, getStrings, type Locale } from "@/lib/i18n";

export interface CategoryAgeLineProps {
  /** One merged category flush per stage; the last one is the settled shelf. */
  stages: readonly Promise<CategoryStage>[];
  locale: Locale;
  /** The page's one baked server clock, shared with every card age. */
  renderStartMs: number;
}

export default async function CategoryAgeLine({
  stages,
  locale,
  renderStartMs,
}: CategoryAgeLineProps) {
  if (stages.length === 0) return null;
  let stage: CategoryStage | null = null;
  try {
    stage = await stages[stages.length - 1];
  } catch {
    // A rejected final flush contributes no age claim (never fabricate one).
    return null;
  }
  const epochMs = stage?.collectedAtEpochMs;
  if (epochMs == null || !Number.isFinite(epochMs)) return null;
  const ageSecs = Math.max(0, Math.floor((renderStartMs - epochMs) / 1000));
  const t = getStrings(locale);
  const copy = categoryPageCopy(locale);
  // Same 0-second rule as the results subline: a collection inside the render
  // clock reads "just now"/`الآن`, never "0s ago"/`قبل 0 ثانية`.
  const age = ageSecs === 0 ? t.justNow : collectedAgeLabel(locale, ageSecs);
  return (
    <p className="rc-cat-age" data-category-age-secs={ageSecs}>
      {copy.collectedLive} <bdi>{age}</bdi>
    </p>
  );
}

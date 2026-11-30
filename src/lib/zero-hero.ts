/**
 * REEA-1430 — the zero-hero honesty decision.
 *
 * The ticket's defect is a shelf that answers a product query with its
 * accessory, and the PM's category-word amendment is its second shape: a shelf
 * with no card that answers the query at all. Both must say so instead of
 * letting a similar/accessory row read as the answer.
 *
 * This module is pure and deterministic. It reads the serve-time classifier's
 * payload fields (`intent`/`scope`) and the band counts the renderer already
 * computed; it never re-derives a classification client-side and never fetches.
 *
 * The decision is deliberately conservative:
 *  - no hero card on a known intent → one honest line;
 *  - an accessory query is NOT a "no exact match" page: its accessories are
 *    the answer (AC-5), so no line is claimed;
 *  - a feed that predates the classifier carries no `intent`, so the page
 *    keeps its existing copy instead of inventing a claim.
 */
import type { QueryIntent } from "@/types/product";

/** Which honesty sentence the shelf must state. */
export type ZeroHeroKind = "model-accessory" | "similar";

export interface ZeroHeroDecision {
  kind: ZeroHeroKind;
  /** The closest card title the line names, or null when there is none. */
  closestTitle: string | null;
}

/**
 * Decide the zero-hero line for a shelf.
 *
 * `intent` is the payload's own query intent (null on a pre-classifier feed),
 * `heroCount` the number of hero-scope cards the shelf holds, and
 * `accessoryCount` the companion cards that answered instead. When the query
 * names a model and only companions answered, the line says so explicitly
 * ("showing compatible accessories"); every other zero-hero shelf states the
 * category-word case ("showing similar items — no exact match").
 */
export function zeroHeroDecision(input: {
  intent: QueryIntent | null;
  heroCount: number;
  accessoryCount: number;
  closestTitle?: string | null;
}): ZeroHeroDecision | null {
  const { intent, heroCount, accessoryCount, closestTitle = null } = input;
  if (heroCount > 0) return null;
  // A pre-classifier feed makes no claim it cannot support.
  if (intent === null) return null;
  // An accessory query's answer IS its accessories: no hero is claimed, but
  // the page is not a dead end (AC-5).
  if (intent === "accessory") return null;
  if (intent === "model" && accessoryCount > 0) {
    return { kind: "model-accessory", closestTitle };
  }
  return { kind: "similar", closestTitle };
}

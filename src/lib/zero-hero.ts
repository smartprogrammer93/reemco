/**
 * REEA-1430 — the zero-hero honesty decision.
 *
 * The ticket's defect is a shelf that answers a product query with its
 * accessory, and the CEO-approved AC-10/AC-11 amendment is its second shape:
 * a category word ("laptop", "washing machine", "shampoo") names no exact
 * model, so the shelf must say it is showing similar items rather than imply
 * the query was answered exactly.
 *
 * This module is pure and deterministic. It reads the serve-time classifier's
 * payload fields (`intent`/`scope`) and the band counts the renderer already
 * computed; it never re-derives a classification client-side and never fetches.
 *
 * The decision is deliberately conservative:
 *  - a category word always states the similar-items line (AC-10), because no
 *    exact model was named even when in-category products lead the hero band;
 *  - a model query with no hero card states the similar-items line (AC-10)
 *    whether companions answered or not; the labelled accessory band already
 *    carries the "compatible accessories" claim (REEA-1492 — the old combined
 *    sentence repeated the no-exact-match claim in one line);
 *  - an accessory query is NOT a "no exact match" page: its accessories are
 *    the answer (AC-5), so no line is claimed;
 *  - a feed that predates the classifier carries no `intent`, so the page
 *    keeps its existing copy instead of inventing a claim;
 *  - a shelf with no card to name makes no line (the empty state owns it).
 */
import type { QueryIntent } from "@/types/product";

/** Which honesty sentence the shelf must state. */
export type ZeroHeroKind = "model-accessory" | "similar";

export interface ZeroHeroDecision {
  kind: ZeroHeroKind;
  /** The closest card title the line names, or null when there is none. */
  closestTitle: string | null;
  /** REEA-1541 AC-2 — true when the query's product type is known and no
   *  card names it, so the line says "no same-category match" rather than
   *  naming a different product. */
  noSameCategory: boolean;
}

/**
 * Decide the zero-hero line for a shelf.
 *
 * `intent` is the payload's own query intent (null on a pre-classifier feed),
 * `heroCount` the number of hero-scope cards the shelf holds, `accessoryCount`
 * the companion cards that answered instead, and `hasCards` whether the shelf
 * has any card at all to name as the closest match. When the query names a
 * model and only companions answered, the kind still records that fact
 * (`model-accessory`), but the rendered sentence is the single AC-10
 * similar-items line; a category word states that same line (AC-10) whether or
 * not in-category products lead; every other zero-hero shelf states it too.
 *
 * REEA-1541 — `noSameCategory` carries the relevance gate's verdict: a query
 * whose product type is known but absent from every card makes the line state
 * that plainly instead of naming a product that only shared a token (a book
 * under a vitamin query, a tin of popcorn under a microwave query).
 */
export function zeroHeroDecision(input: {
  intent: QueryIntent | null;
  heroCount: number;
  accessoryCount: number;
  hasCards: boolean;
  closestTitle?: string | null;
  noSameCategory?: boolean;
}): ZeroHeroDecision | null {
  const {
    intent,
    heroCount,
    accessoryCount,
    hasCards,
    closestTitle = null,
    noSameCategory = false,
  } = input;
  // A pre-classifier feed makes no claim it cannot support.
  if (intent === null) return null;
  // An accessory query's answer IS its accessories: no hero is claimed, but
  // the page is not a dead end (AC-5).
  if (intent === "accessory") return null;
  // No card to name: the empty state owns the page.
  if (!hasCards) return null;
  // REEA-1430 AC-10 — a category word names no exact model. Even when the
  // in-category products lead the hero band, the page states that it is
  // showing similar items, so it never implies an exact answer.
  if (intent === "category") {
    return { kind: "similar", closestTitle, noSameCategory };
  }
  if (heroCount > 0) return null;
  if (intent === "model" && accessoryCount > 0) {
    return { kind: "model-accessory", closestTitle, noSameCategory };
  }
  return { kind: "similar", closestTitle, noSameCategory };
}

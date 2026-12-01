/**
 * REEA-1268 — the pure projection behind a `/c/<slug>` live category shelf.
 *
 * One category surface fans out over the static seed terms in
 * `lib/categories.ts` (a live per-query retailer fan-out per term, the same
 * collection path the results page runs). This module turns the snapshots
 * that fan-out produced into the card set the shelf may paint:
 *
 *  - each term's PRIMARY shelf is derived through the renderer's own chain
 *    (`shelfSectionsFromProducts`), so the scope gate, the accessory band and
 *    the market/stock selections apply exactly as they do on /results;
 *  - the static category membership guard drops any card whose title is not
 *    this category (a supplementary term can never pad the shelf);
 *  - cards are de-duplicated by productId (one card per product, the richer
 *    offer set wins) and the caller caps the painted shelf at the category
 *    budget;
 *  - notes are merged per merchant so the coverage line counts stores, not
 *    term×store repetitions.
 *
 * Pure: no I/O, no clock read beyond the snapshots' own stamps. Client-safe
 * (the streaming shelf imports the stage type), and never invents a product.
 */
import type { CountryCode } from "@/lib/country";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import {
  CATEGORY_SHELF_CARDS,
  freshCardsForFlush,
  paintedIdsAfter,
  rankPrimaryByEffective,
  shelfSectionsFromProducts,
} from "@/lib/results-shelf";
import { offerMarket } from "@/lib/market";
import { isCategoryMember, type CategorySurface } from "@/lib/categories";
import type { NormalizedProduct } from "@/types/product";

/** One seed term's snapshot at a given flush (null when the run could not answer). */
export interface CategoryTermSnapshot {
  term: string;
  snap: LiveSearchResult | null;
}

/**
 * What one streamed category flush paints from. `cards` is the full
 * category-matched payload available at this flush (uncapped, de-duplicated);
 * the renderer caps the painted shelf and reports `cards.length` as the
 * available count in the honest "showing X of Y" line.
 */
export interface CategoryStage {
  cards: NormalizedProduct[];
  notes: LiveSearchResult["notes"];
  collectedAt?: string;
  collectedAtEpochMs?: number;
  /** True only when every term answered AND no run finalized at its budget. */
  settled: boolean;
  /** True when at least one term could not answer or finalized at the budget. */
  partial: boolean;
  answeredTerms: number;
  totalTerms: number;
}

/**
 * REEA-1296 AC2 — the market-lead state of a category shelf's leading cards.
 * A card is in-market when it carries at least one offer whose own storefront
 * currency is the surface's market (the same predicate the card renderer uses
 * for its market label). `markets` names the markets a foreign-only lead
 * prices from, in first-seen order, so the page can state them before the
 * shelf instead of letting a foreign figure read as the local best price.
 */
export interface CategoryMarketLead {
  /** True when the leading cards carry NO offer in the surface's market. */
  noMarketOffer: boolean;
  /** Markets the leading cards price from (CountryCode values). */
  markets: string[];
  /** How many leading cards were inspected. */
  examined: number;
}

/** How many leading cards the market-lead statement speaks for (AC2 top 3). */
export const CATEGORY_LEAD_CARDS = 3;

export function categoryMarketLead(
  cards: readonly NormalizedProduct[],
  scope: CountryCode | null,
  topN: number = CATEGORY_LEAD_CARDS,
): CategoryMarketLead {
  const lead = cards.slice(0, Math.max(0, topN));
  // The ALL view has no market to lead with: every storefront is in scope, so
  // the fallback statement is inert (never "No offer" on an all-markets page).
  if (scope === null) return { noMarketOffer: false, markets: [], examined: lead.length };
  const markets: string[] = [];
  let inMarket = false;
  let offersSeen = 0;
  for (const p of lead) {
    for (const o of p.offers ?? []) {
      offersSeen += 1;
      // REEA-1296 — in-market here means the surface's OWN storefront market,
      // the same KWD basis the card's `data-in-market-retailers-kw` prints.
      // `isCrossMarketOffer` treats an unknown currency as local (AED from a
      // Gulf pharmacy lane renders as "≈KD"), so it cannot answer "is this a
      // Kuwait offer". Measured live: the AED BinSina row suppressed the
      // fallback statement while every card still read 0 Kuwait retailers.
      const market = offerMarket(o.currency);
      if (market !== null && market === scope) {
        inMarket = true;
        continue;
      }
      // A foreign currency with no mapped market still names itself (the card
      // prints "AED 20.00"), so the statement never drops it silently.
      const key = market ?? o.currency.trim().toUpperCase();
      if (key !== "" && !markets.includes(key)) markets.push(key);
    }
  }
  return {
    // A lead with no priced offer at all has nothing to claim either way.
    noMarketOffer: offersSeen > 0 && !inMarket,
    markets,
    examined: lead.length,
  };
}

function newestStamp(parts: readonly CategoryTermSnapshot[]): {
  collectedAt?: string;
  collectedAtEpochMs?: number;
} {
  let best: number | null = null;
  let iso: string | undefined;
  for (const { snap } of parts) {
    if (!snap) continue;
    const epoch = snap.collectedAtEpochMs ?? Date.parse(snap.collectedAt ?? "");
    if (!Number.isFinite(epoch)) continue;
    if (best == null || epoch > best) {
      best = epoch;
      iso = snap.collectedAt ?? new Date(epoch).toISOString();
    }
  }
  return best == null ? {} : { collectedAt: iso, collectedAtEpochMs: best };
}

/**
 * Merge per-merchant notes across the category's terms. A merchant that
 * answered ANY term answered the category: a sibling term's timeout must not
 * name it as failed in the coverage line. Hits are summed so a store that
 * carries several terms' products still counts once.
 */
export function mergeCategoryNotes(
  parts: readonly CategoryTermSnapshot[],
): LiveSearchResult["notes"] {
  const rows = new Map<
    string,
    { merchant: string; hits: number; coupons?: number; error?: string }
  >();
  for (const { snap } of parts) {
    if (!snap) continue;
    for (const n of snap.notes ?? []) {
      const prev = rows.get(n.merchant);
      if (!prev) {
        rows.set(n.merchant, {
          merchant: n.merchant,
          hits: n.hits ?? 0,
          ...(n.coupons != null ? { coupons: n.coupons } : {}),
          ...(n.error ? { error: n.error } : {}),
        });
        continue;
      }
      prev.hits += n.hits ?? 0;
      if (n.coupons != null) prev.coupons = (prev.coupons ?? 0) + n.coupons;
      if (n.error && !prev.error) prev.error = n.error;
    }
  }
  for (const row of rows.values()) {
    if (row.hits > 0) delete row.error;
  }
  return [...rows.values()];
}

/**
 * Build one flush of the category shelf from the per-term snapshots that
 * landed at that flush. `expectedTerms` is the number of seed terms the page
 * started, so a run that never answered is visible as `partial` rather than
 * silently counted as an honest zero.
 */
export function mergeCategoryStage(
  parts: readonly CategoryTermSnapshot[],
  def: CategorySurface,
  country: CountryCode | null,
  showOutOfStock: boolean,
  expectedTerms: number,
): CategoryStage {
  const cards: NormalizedProduct[] = [];
  const seen = new Map<string, NormalizedProduct>();
  for (const { term, snap } of parts) {
    if (!snap) continue;
    let primary: NormalizedProduct[];
    try {
      primary = shelfSectionsFromProducts(
        snap.products,
        term,
        country,
        showOutOfStock,
      ).primary;
    } catch {
      // A malformed snapshot must not blank the shelf: fall back to its own
      // products and let the membership guard decide.
      primary = [...snap.products];
    }
    for (const p of primary) {
      if (!isCategoryMember(p.title, def)) continue;
      const existing = seen.get(p.productId);
      if (!existing) {
        seen.set(p.productId, p);
        cards.push(p);
        continue;
      }
      // One card per product. The richer live offer set wins, in the slot the
      // product already holds (never a second card for the same PDP).
      if ((p.offers?.length ?? 0) > (existing.offers?.length ?? 0)) {
        const idx = cards.indexOf(existing);
        if (idx >= 0) cards[idx] = p;
        seen.set(p.productId, p);
      }
    }
  }
  const answeredTerms = parts.filter((p) => p.snap !== null).length;
  // REEA-1296 AC2 — the merged shelf must lead with the surface's own market.
  // The per-term chain already ranks each term's primary shelf in-market first
  // (REEA-1177), but concatenating term 1's rows ahead of term 2's kept the
  // first-answering term's market order: measured live on `a62b750e910e`, a
  // foreign-only first seed buried the later Kuwait offers under the fold. One
  // ranking pass over the MERGED set (the same ranker, the category's own
  // intent as the query) makes the shelf's order a property of the whole run,
  // not of which lane happened to answer first.
  let ranked = cards;
  try {
    ranked = rankPrimaryByEffective(cards, country, def.queries[0]);
  } catch {
    // A malformed offer set must not blank the shelf; keep the merge order.
    ranked = cards;
  }
  const settled =
    parts.length >= expectedTerms &&
    answeredTerms === expectedTerms &&
    parts.every((p) => p.snap !== null && p.snap.settled !== false);
  return {
    cards: ranked,
    notes: mergeCategoryNotes(parts),
    ...newestStamp(parts),
    settled,
    partial: !settled,
    answeredTerms,
    totalTerms: expectedTerms,
  };
}

/**
 * REEA-1296 AC2 — the cards the streamed shelf ACTUALLY paints, folded over
 * the same per-flush chain the client renderer runs (in-market-first, one
 * bounded early single, final flush spends the rest). The page-level
 * market-lead statement reads this set, not the final snapshot: an earlier
 * flush may have painted a card the settled snapshot no longer carries, and a
 * statement that disagreed with the shelf would be exactly the dishonesty
 * AC4 forbids. Pure arithmetic over the stages the page already started — no
 * extra fetch, no clock read.
 */
export async function paintedCategoryCards(
  stages: readonly Promise<CategoryStage>[],
  country: CountryCode | null,
): Promise<NormalizedProduct[]> {
  const painted: NormalizedProduct[] = [];
  let paintedIds: ReadonlySet<string> = new Set<string>();
  for (let index = 0; index < stages.length; index += 1) {
    let snap: CategoryStage;
    try {
      snap = await stages[index];
    } catch {
      // A rejected flush contributes nothing — the honest state of a stage
      // that never landed (the page's own builders already fall back).
      continue;
    }
    const fresh = freshCardsForFlush(snap.cards, paintedIds, false, CATEGORY_SHELF_CARDS, {
      // REEA-1540 — the renderer runs the REEA-1238 comparison-only
      // intermediate flush and has closed the early-card window, so a
      // single-retailer card can never claim a slot the comparison cards need.
      // The fold MUST apply the identical policy or the market-lead statement
      // and the ItemList would describe a different shelf than the page
      // painted.
      comparisonFirst: true,
      inMarketFirst: country,
      finalFlush: index === stages.length - 1,
      earlySingles: 0,
    });
    painted.push(...fresh);
    paintedIds = paintedIdsAfter(paintedIds, fresh);
  }
  return painted;
}

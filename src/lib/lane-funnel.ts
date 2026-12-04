/**
 * REEA-1709 AC4 — the ONE per-lane coverage funnel: candidates_returned /
 * kept_in_scope / rendered, per query, with a basis label.
 *
 * Why this module exists: the same run published three different splits of the
 * same lanes (a strip, a rail and a coverage box) because each surface folded
 * its own population. The critique routed here is explicit: one definition,
 * one number, and the three surfaces cite the same basis block. This module is
 * that one definition. It is pure and client-safe (no React, no I/O, no store):
 * every input is a card/note the serve already carries.
 *
 * Definitions (the basis the surfaces print):
 *  - `candidates_returned` = the live adapter's own hit count for the lane
 *    (the run's `notes[].hits`; a hit is one listing the adapter returned);
 *  - `kept_in_scope` = distinct merged cards with primary/variant scope that
 *    carry an offer from the lane — the products the match/keep step kept,
 *    including the candidates the shelf trim routed to the more/similar rail;
 *  - `rendered` = distinct cards on the served page that carry an offer from
 *    the lane (primary shelf cards + rail cards this document paints).
 * A lane with `rendered > 0` is ANSWERED on every surface; a lane with
 * `kept_in_scope > 0` but `rendered = 0` is "similar items, none rendered".
 *
 * Live-data fidelity: nothing here invents a lane or a card. A lane absent
 * from the run's notes is absent from the funnel.
 */
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { NormalizedProduct } from "@/types/product";
import type { CountryCode } from "@/lib/country";
import { HOME_MARKET, marketViewScope, offerMarket } from "@/lib/market";
import { classifyProductScope } from "@/lib/scope-gate";

/** One lane's funnel row. */
export interface LaneFunnelRow {
  merchant: string;
  /** Listings the lane's live adapter returned this run (`notes[].hits`). */
  candidatesReturned: number;
  /** Distinct in-scope merged cards carrying this lane's offers. */
  keptInScope: number;
  /** Distinct cards on the served page carrying this lane's offers. */
  rendered: number;
  /** Rendered cards carrying at least one in-market (KWD) row of this lane. */
  renderedInMarket: number;
  /** The lane errored on this run (its note carries an error). */
  failed: boolean;
}

/** The whole-run funnel and the one number every surface must publish. */
export interface LaneFunnel {
  rows: LaneFunnelRow[];
  totals: {
    /**
     * REEA-1709 AC1 — the query-level candidate POPULATION: distinct merged
     * candidate cards the run produced (shelf + more/similar candidates), not
     * the sum of adapter listings. This is the number the AC1 bar reads:
     * rendered >= min(20, candidates_returned). Per-lane rows still publish
     * the adapter's own listings (the same field name, one lane's return).
     */
    candidatesReturned: number;
    /** The sum of the lanes' own returned listings (adapter depth evidence). */
    listingsReturned: number;
    /** Distinct in-scope merged cards (shelf + more/similar). */
    keptInScope: number;
    /** Distinct rendered cards on the served page. */
    rendered: number;
    /** Distinct rendered cards carrying an in-market (KWD) row. */
    renderedInMarket: number;
  };
  /** Lanes whose offers render on this page — the ANSWERED number. */
  answered: number;
  /** Lanes that carry an in-market (Kuwait) rendered row. */
  carriesInMarket: number;
  /** Lanes that render only cross-market rows. */
  shipsFromAbroad: number;
  /** Lanes that returned candidates but rendered none of them. */
  similarOnly: number;
  /** Lanes that failed this run. */
  failed: number;
  /** The basis block every surface cites. */
  basis: string;
}

/** The ONE basis label printed beside every funnel figure. */
export function funnelBasisOf(page: number): string {
  return `basis: live fan-out notes · served page ${Math.max(1, Math.floor(page) || 1)} · rendered = cards carrying the lane's offers on this page · kept_in_scope = primary/variant merged cards (shelf + more/similar rail)`;
}

function isInScope(query: string, product: NormalizedProduct): boolean {
  // The payload carries the serve-time verdict; a legacy card without it is
  // classified by the same deterministic gate, never guessed.
  if (product.productScope != null) {
    return (
      (product.productScope === "primary" || product.productScope === "variant") &&
      product.matchReason !== "related"
    );
  }
  const verdict = classifyProductScope(query, product.title);
  return (
    (verdict.productScope === "primary" || verdict.productScope === "variant") &&
    verdict.matchReason !== "related"
  );
}

function merchantsOfCard(product: NormalizedProduct): string[] {
  const out = new Set<string>();
  for (const offer of product.offers ?? []) {
    const name = offer.merchant?.trim();
    if (name) out.add(name.toLowerCase());
  }
  return [...out];
}

/**
 * REEA-1709 — fold the funnel from the SAME served snapshot and rendered card
 * set the page paints. `renderedCards` is the exact document population (the
 * primary shelf cards this page painted plus the rail cards it renders).
 */
export function laneFunnelOf(
  snap: Pick<LiveSearchResult, "products" | "notes" | "moreCandidates">,
  query: string,
  country: CountryCode | null,
  renderedCards: readonly NormalizedProduct[],
  page = 1,
): LaneFunnel {
  const view = country === undefined ? HOME_MARKET : country;
  const marketScope = marketViewScope(view);
  // The kept population is the served snapshot's in-scope cards, including the
  // candidates routed to the more/similar rail (they are kept, just not in a
  // primary slot).
  const keptByMerchant = new Map<string, Set<string>>();
  for (const card of [...snap.products, ...(snap.moreCandidates ?? [])]) {
    if (!isInScope(query, card)) continue;
    for (const merchant of merchantsOfCard(card)) {
      const ids = keptByMerchant.get(merchant) ?? new Set<string>();
      ids.add(card.productId);
      keptByMerchant.set(merchant, ids);
    }
  }
  // The rendered population is exactly the cards the document paints.
  const renderedByMerchant = new Map<string, Set<string>>();
  const inMarketRendered = new Set<string>();
  for (const card of renderedCards) {
    const merchants = merchantsOfCard(card);
    for (const merchant of merchants) {
      const ids = renderedByMerchant.get(merchant) ?? new Set<string>();
      ids.add(card.productId);
      renderedByMerchant.set(merchant, ids);
    }
    const hasInMarket = (card.offers ?? []).some((offer) => {
      const market = offerMarket(offer.currency);
      return marketScope === null ? true : market === marketScope;
    });
    if (hasInMarket) for (const merchant of merchants) inMarketRendered.add(merchant);
  }
  const rows: LaneFunnelRow[] = snap.notes.map((note) => {
    const key = note.merchant.trim().toLowerCase();
    return {
      merchant: note.merchant,
      candidatesReturned: Math.max(0, note.hits ?? 0),
      keptInScope: keptByMerchant.get(key)?.size ?? 0,
      rendered: renderedByMerchant.get(key)?.size ?? 0,
      renderedInMarket: inMarketRendered.has(key) ? (renderedByMerchant.get(key)?.size ?? 0) : 0,
      failed: Boolean(note.error),
    };
  });
  // AC1/AC4 — the query-level totals are DISTINCT CARD counts, not the sum
  // of per-lane rows: a card carrying two lanes must not count twice, or the
  // published "rendered" would overstate the page. Per-lane rows keep their
  // own counts (the adapter's listings and the lane's share of the cards).
  const candidateCards = new Set<string>();
  for (const card of [...snap.products, ...(snap.moreCandidates ?? [])]) {
    if ((card.offers?.length ?? 0) > 0) candidateCards.add(card.productId);
  }
  const keptCards = new Set<string>();
  for (const card of [...snap.products, ...(snap.moreCandidates ?? [])]) {
    if (isInScope(query, card)) keptCards.add(card.productId);
  }
  const renderedCardsSet = new Set(renderedCards.map((p) => p.productId));
  const renderedInMarketCards = new Set<string>();
  for (const card of renderedCards) {
    const hasInMarket = (card.offers ?? []).some((offer) => {
      const market = offerMarket(offer.currency);
      return marketScope === null ? true : market === marketScope;
    });
    if (hasInMarket) renderedInMarketCards.add(card.productId);
  }
  const totals = {
    candidatesReturned: candidateCards.size,
    listingsReturned: rows.reduce((n, row) => n + row.candidatesReturned, 0),
    keptInScope: keptCards.size,
    rendered: renderedCardsSet.size,
    renderedInMarket: renderedInMarketCards.size,
  };
  return {
    rows,
    totals,
    answered: rows.filter((r) => r.rendered > 0).length,
    carriesInMarket: rows.filter((r) => r.renderedInMarket > 0).length,
    shipsFromAbroad: rows.filter((r) => r.rendered > 0 && r.renderedInMarket === 0).length,
    similarOnly: rows.filter((r) => r.keptInScope > 0 && r.rendered === 0).length,
    failed: rows.filter((r) => r.failed).length,
    basis: funnelBasisOf(page),
  };
}

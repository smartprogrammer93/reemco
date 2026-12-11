/**
 * REEA-1099 — the ONE definition of a results-page shelf card.
 *
 * Why this module exists: `comparison_depth` is read against the measurement
 * plan's §4b gate as "results-page cards with ≥2 distinct named retailers ÷
 * results-page cards". The counter previously folded every product in the
 * live snapshot, which is a DIFFERENT population: it also counted the related
 * band (rendered as compact chips, explicitly NOT a result — REEA-964) and
 * products the country/stock selections drop before paint. Measured live on
 * `50cc3ae`: a two-query serve recorded 20 cards while the page painted 10.
 *
 * The renderer and the counter now share this chain, so one increment is
 * exactly the shelf the shopper's page painted — same query, same build, no
 * second definition to drift. Pure and client-safe: no React, no I/O, no
 * store.
 */
import type { CountryCode } from "@/lib/country";
import { HOME_MARKET, isCrossMarketOffer, marketViewScope, offerMarket, scopeProductsByMarket } from "@/lib/market";
// REEA-1450 — the Kuwait-first market floor: one tier predicate and one stable
// ordering, shared by the shelf ranking, the paint chain and the renderer.
import { marketTierOf, orderByMarketTier } from "@/lib/market-tier";
// REEA-1540 — comparison-first ranking: one depth verdict (the card's own
// Kuwait retailer count) shared by every ranker and the paint chain.
import { comparisonRankOf, orderByComparisonRank } from "@/lib/comparison-rank";
import { effectiveKwdOfOffer } from "@/lib/price-composition";
import { comparisonMerchantCount } from "@/lib/offer-integrity";
import { filterProductsByStock } from "@/lib/stock";
import { carriesExactModel, exactModelQuery, exactSkuKeep, modelIdentityTokens } from "@/lib/relevance";
import {
  CONFIDENCE_THRESHOLD,
  RELATED_CAP,
  matchConfidence,
  partitionByConfidence,
} from "@/lib/confidence";
import type { NormalizedProduct } from "@/types/product";
import type { LiveSearchResult } from "@/lib/collect/coverage";
// REEA-1275 — the trim keeps the revealable (filter-hidden) rows. hidden-matches
// reuses this module's `paintedShelfFromProducts`, so the two modules form a
// benign ESM cycle: both imports are function declarations resolved at call
// time, never at module-init time.
import { hiddenShelfMatches } from "@/lib/hidden-matches";
// REEA-1478 — the answered counter folds the exact offer rows the card paints,
// so it uses the card's own visible-offer projection (no second definition).
import { visibleShelfOffers } from "@/lib/results-offers";
import { recoveryShelfCards } from "@/lib/recovery-shelf";
import { isFullTitleQuery, titleCarriesModel } from "@/lib/search/phrase";

/**
 * The cards the In-stock selection must keep even when every offer is out of
 * stock: the shopper named the product by its full title (spacing-insensitive)
 * or by its model code. Its page is live and lists a store, so "No matches"
 * would be wrong; the card renders its honest out-of-stock state instead. A
 * short shelf word ("panadol") keeps the normal In-stock behaviour.
 */
function namedCardKeep(query: string): (product: NormalizedProduct) => boolean {
  const exact = exactSkuKeep(query);
  return (product) => {
    if (exact?.(product)) return true;
    if (titleCarriesModel(query, product.title)) return true;
    if (isFullTitleQuery(query, product.title)) return true;
    return product.titleAr ? isFullTitleQuery(query, product.titleAr) : false;
  };
}

/** Cards per results page. Same slice the renderer applies (REEA-114/291). */
export const RESULTS_PAGE_SIZE = 20;

/**
 * REEA-1430 — the payload's own query intent for a served set. Every card is
 * stamped at serve time, so the first one answers for the page; null means the
 * feed predates the classifier (the page then makes no zero-hero claim).
 */
export function payloadIntentOf(
  products: readonly NormalizedProduct[],
): NonNullable<NormalizedProduct["intent"]> | null {
  for (const p of products) if (p.intent) return p.intent;
  return null;
}

/** REEA-1430 — how many of these cards the classifier placed in the hero band. */
export function heroCountOf(products: readonly NormalizedProduct[]): number {
  return products.filter((p) => p.scope === "hero").length;
}

/** REEA-1430 — the closest card a zero-hero page can name: the shelf's own
 *  first card (recovery head, then accessory, then related, then the remaining
 *  primary rows). Pure; never invents a card. */
export function closestCardOf(
  ordered: readonly NormalizedProduct[],
): NormalizedProduct | null {
  return ordered.length > 0 ? ordered[0] : null;
}

/**
 * REEA-1201 (Bet 7A-2) — the three sections the honest shelf renders:
 * primary shelf cards, the labelled accessory band, and the existing related
 * band. Accessory cards NEVER enter `primary` (AC 7b-2).
 */
export interface ShelfSections {
  primary: NormalizedProduct[];
  related: NormalizedProduct[];
  accessory: NormalizedProduct[];
  /**
   * REEA-1709 — the candidates the serve-time shelf trim kept as `more`
   * (`shelfSlot: "more"`): products the lanes DID return, rendered in the
   * labelled more/similar rail below the primary shelf instead of being
   * discarded before render. Empty on feeds that predate the field.
   */
  more: NormalizedProduct[];
}

/**
 * Apply the shopper's country/stock selections, then the payload's scope
 * partition when the relevance gate supplies `productScope`; otherwise the
 * pre-7A confidence partition (the same one every existing surface uses).
 *
 * REEA-1201: the browser does NOT invent `productScope`. When the payload
 * carries it, the value is read as-is — `primary`/`variant` become shelf
 * cards, `accessory` the labelled band, `consumable` the related band. A card
 * that predates the gate keeps the existing confidence ladder for itself only,
 * so a partial rollout cannot silently demote a primary card.
 *
 * Selections apply BEFORE the partition, per snapshot, exactly as the staged
 * and plain render paths do (REEA-291/964). REEA-822: the exact-SKU keep
 * predicate rides the stock stage so a code-matched card survives the default
 * OOS drop and renders honestly as out-of-stock.
 */
export function shelfSectionsFromProducts(
  products: readonly NormalizedProduct[],
  query: string,
  country: CountryCode | null,
  showOutOfStock: boolean,
  /** Catalog search supplies its own shelf — one ranked product per row,
   *  devices before accessories (offers/popularity for a generic shelf, model
   *  identity for a brand query); the live path keeps the shipped price-first
   *  ranking. */
  preserveOrder = false,
): ShelfSections {
  // REEA-1142 AC1/AC3 — the market selection no longer DROPS other-market
  // offers (that emptied the only lane on panadol/cucumber/air fryer). Every
  // offer stays on the shelf, tagged to its market, and the card renderer
  // labels the cross-market rows and keeps them out of the headline claim.
  // The stock selection still filters exactly as before.
  const filtered = filterProductsByStock(
    scopeProductsByMarket([...products], marketViewScope(country)),
    showOutOfStock,
    namedCardKeep(query),
  );
  // REEA-1709 — the `more` candidates are NOT primary slots: they were kept
  // out of the comparison-led shelf by the serve-time trim and render in the
  // labelled rail. Splitting them before the scope partition keeps the
  // primary shelf population byte-for-byte (the R2-2/R2-7 basis).
  const more = filtered.filter((p) => p.shelfSlot === "more");
  const shelfProducts = filtered.filter((p) => p.shelfSlot !== "more");
  // A catalog answer IS the shelf: its rank already leads with the product the
  // query names and demotes accessories behind the devices (search ranking).
  // Re-partitioning it into a primary/accessory band and re-sorting the
  // accessory band by price/retailer depth made the page disagree with the
  // API it was served from — a case whose title repeats the phone's model line
  // and brand landed above the phone. The catalog rows keep their own order.
  if (preserveOrder) {
    return {
      primary: uniqueCardsByProductId(shelfProducts),
      related: [],
      accessory: [],
      more: uniqueCardsByProductId(more),
    };
  }
  const sections = hasPayloadScope(shelfProducts)
    ? scopeSections(shelfProducts, query)
    : confidenceSections(shelfProducts, query);
  // REEA-1177 AC 6a-4 — the primary shelf ranks by the SAME effective price
  // the card headline prints (lowest in-market effective first).
  // REEA-1261 AC-1 — on a brand+model query the exact model leads (see
  // rankPrimaryByEffective), so a cross-market-only exact card cannot be
  // buried under cheaper neighbours of another brand.
  const ranked = {
    ...sections,
    primary: rankPrimaryByEffective(
      sections.primary,
      marketViewScope(country),
      query,
    ),
  };
  // REEA-1178 AC1 — the page-level invariant: no two shelf cards share a
  // productId. The collector resolves group collisions (a "+ Wireless
  // Charger" bundle reusing the base phone's tuple got its own "-bundle"
  // identity), and this is the guardrail that keeps the invariant true for
  // every future merge pass: a twin id is painted once, first-ranked wins,
  // and the counter folds the SAME chain so depth can never count an artefact
  // the shopper does not see. Applied AFTER the REEA-1177 ranking so the
  // survivor is the card the page would have led with.
  // REEA-1450 — the same floor applies INSIDE every band the page renders
  // (the accessory and related lists are bands too): an in-market row precedes
  // a foreign-only row, and the existing order is preserved inside each tier.
  return {
    primary: uniqueCardsByProductId(ranked.primary),
    related: uniqueCardsByProductId(orderByMarketTier(ranked.related)),
    // REEA-1430 — a stable band order: market tier, price, then productId, so
    // the same candidate set always paints the same `data-band-rank` sequence.
    accessory: uniqueCardsByProductId(rankAccessoryByEffective(ranked.accessory)),
    // REEA-1709 — keep the SERVER's candidate order (moreCandidatesOf deals
    // one card per lane first, so page 1 covers every lane that kept a
    // candidate). Re-sorting here by market tier/price would undo that
    // coverage and push a foreign lane's only card past the page slice;
    // measured on the served head, Amazon.eg's 11 kept candidates all fell to
    // page 2 that way. Dedupe only.
    more: uniqueCardsByProductId(more),
  };
}

/* ---------------------------------------------------------------------------
 * REEA-1201 (Bet 7A-2) — the payload-scope partition.
 *
 * The relevance gate (REEA-1200) stamps `productScope` per card. The UI reads
 * that value; it never computes a scope of its own. A snapshot with no scope
 * field at all keeps the pre-7A confidence partition byte-for-byte, and a card
 * that lacks the field while its siblings carry one keeps that same confidence
 * ladder for itself only — the safe bridge while the gate rolls out.
 * ------------------------------------------------------------------------- */

/** True when at least one card carries the gate's scope decision. */
export function hasPayloadScope(products: readonly NormalizedProduct[]): boolean {
  return products.some((p) => p.productScope != null);
}

function confidenceSections(
  products: readonly NormalizedProduct[],
  query: string,
): ShelfSections {
  const sections = partitionByConfidence(query, products);
  return { primary: sections.primary, related: sections.related, accessory: [], more: [] };
}

function scopeSections(
  products: readonly NormalizedProduct[],
  query: string,
): ShelfSections {
  const primary: NormalizedProduct[] = [];
  const related: NormalizedProduct[] = [];
  const accessory: NormalizedProduct[] = [];
  for (const p of products) {
    const scope = p.productScope;
    // REEA-1200 AC 7a-6 — primary/variant scope is the in-scope set. The gate
    // never stamps a primary/variant card with `related` (an off-scope row is
    // bucketed accessory/consumable), so "no `related` card fills a primary
    // slot" holds by construction of the classifier, not by a second filter
    // here — one definition, one place.
    if (scope === "primary" || scope === "variant") {
      primary.push(p);
      continue;
    }
    if (scope === "accessory") {
      // REEA-1261 — an accessory-scoped card whose match reason is `related`
      // is not an accessory OF the queried product; it is a different product
      // that merely shared a token (a Razer Ornata V3 under "keychron v3
      // max"). It belongs in the related band the page labels "Related items
      // — not an exact match", never in the accessory band whose label claims
      // it complements the query. Genuine accessories (a case that repeats the
      // device's identity) keep the accessory band.
      if (p.matchReason === "related") {
        if (related.length < RELATED_CAP) related.push(p);
      } else {
        accessory.push(p);
      }
      continue;
    }
    if (scope === "consumable") {
      if (related.length < RELATED_CAP) related.push(p);
      continue;
    }
    // No scope on this card: keep the existing confidence ladder for it only.
    const score = matchConfidence(query, p.title);
    if (score >= CONFIDENCE_THRESHOLD) primary.push(p);
    else if (score > 0 && related.length < RELATED_CAP) related.push(p);
  }
  return { primary, related, accessory, more: [] };
}

/**
 * REEA-1177 AC 6a-4 — the primary shelf ranks by the SAME effective price the
 * card headline prints: lowest in-market effective first. Products with no
 * in-market offer (the AC 6d-3 exception) follow every local card, ordered by
 * their own effective figure; they never hold the "first card" claim.
 *
 * REEA-1261 AC-1 — the exception to that exception: on a brand+model query
 * ("keychron v3 max") the card that answers the shopper's exact model leads
 * the shelf even when its only offer is cross-market. The shopper asked for
 * THAT product; a cheaper neighbour of another brand must never push it below
 * the fold (measured live: the exact model ranked behind nine Razer cards).
 * The exact-identity tier only exists for queries that name a curated brand
 * AND a model token, so category and brand-only shelves keep the price order
 * byte-for-byte.
 *
 * REEA-1450 — the Kuwait-first floor is the OUTERMOST key, above even the
 * exact-model tier: a card with ≥1 Kuwait retailer always ranks above a card
 * with none, on every query page. The exact model still leads inside the
 * in-market tier and still leads the foreign-only band; it just cannot answer
 * a Kuwait price query from above a Kuwait card. Price order inside each
 * market tier is unchanged (the same effective key the headline prints), so
 * AC-7's in-tier ordering is preserved.
 *
 * REEA-1540 — comparison-first ranking: INSIDE an equal-relevance band (same
 * market tier, same scope role, same exact-model verdict) a card carrying ≥2
 * in-market Kuwait retailers now precedes a single-retailer card, and a
 * zero-in-market card never precedes a Kuwait card. The depth verdict is the
 * card's own printed basis (`lib/comparison-rank.ts` → the same
 * `comparisonMerchantCount` figure `data-in-market-retailers-kw` prints), so
 * this rank cannot claim a comparison the card denies. It is deliberately
 * below scope and exact-model relevance (the ACs' "at equal relevance"), and
 * above price: the cheapest single can no longer claim the slot a comparison
 * needs, while a genuinely single-retailer product keeps its `1 retailer`
 * label and stays on the page (the PM's stated trade).
 */
export function rankPrimaryByEffective(
  products: readonly NormalizedProduct[],
  scope: CountryCode | null,
  query?: string,
): NormalizedProduct[] {
  const key = (p: NormalizedProduct): number | null => {
    const inMarket = scope === null
      ? p.offers
      : p.offers.filter((o) => !isCrossMarketOffer(o, scope));
    if (inMarket.length === 0) return null;
    return Math.min(...inMarket.map((o) => effectiveKwdOfOffer(o)));
  };
  const q = query ?? "";
  const hasExactIdentity = q !== "" && exactModelQuery(q) !== null;
  const exactRank = (p: NormalizedProduct): number =>
    hasExactIdentity && carriesExactModel(q, p.title) ? 0 : 1;
  // REEA-1450 — the market tier is read from the payload's own stamped verdict
  // (the collector stamps every served card); a card that predates the stamp
  // is derived by the same pure predicate, never guessed.
  const tierRank = (p: NormalizedProduct): number =>
    (p.marketTier ?? marketTierOf(p)) === "in_market" ? 0 : 1;
  // REEA-1430 — the payload's own role decides the band: hero cards lead the
  // shelf, then in-scope products, then anything the classifier kept in the
  // primary set without a role. Inside each tier the existing exact-model and
  // best-effective ordering is preserved byte-for-byte (AC-9). Cards from a
  // feed that predates the field all rank 2, so the pre-change order stands.
  const scopeRank = (p: NormalizedProduct): number =>
    p.scope === "hero" ? 0 : p.scope === "in_scope" ? 1 : 2;
  // REEA-1540 — the in-market comparison depth of the card, from the payload's
  // own offer rows. A card the merge gave two Kuwait retailers ranks 0; one
  // retailer ranks 1; no Kuwait retailer ranks 2.
  const comparisonRank = (p: NormalizedProduct): number => comparisonRankOf(p);
  return [...products].sort((a, b) => {
    const ta = tierRank(a);
    const tb = tierRank(b);
    if (ta !== tb) return ta - tb;
    const sa = scopeRank(a);
    const sb = scopeRank(b);
    if (sa !== sb) return sa - sb;
    const ea = exactRank(a);
    const eb = exactRank(b);
    if (ea !== eb) return ea - eb;
    const ca = comparisonRank(a);
    const cb = comparisonRank(b);
    if (ca !== cb) return ca - cb;
    const ka = key(a);
    const kb = key(b);
    // REEA-1430 — QA's FAIL on served e0b2adf measured the same query's rank
    // order drifting between requests. The live candidate pool can differ (a
    // lane that answered one request may not answer the next), but a tie must
    // never depend on arrival order: productId is the stable final key, so the
    // same candidate set always renders the same shelf.
    if (ka == null && kb == null) return a.productId.localeCompare(b.productId);
    if (ka == null) return 1;
    if (kb == null) return -1;
    if (ka !== kb) return ka - kb;
    return a.productId.localeCompare(b.productId);
  });
}

/** REEA-1430 — deterministic order for the labelled accessory band: the
 *  REEA-1450 market tier first (in-market before foreign-only), then the
 *  REEA-1540 comparison depth (a card two Kuwait retailers carry precedes a
 *  single-retailer card), then the cheapest effective figure, then productId.
 *  The band is not a rank, but the same candidate set must render the same
 *  `data-band-rank` sequence (QA measured the band order drifting between
 *  requests), and a comparison card must not sit below a single merely because
 *  the single is cheaper. */
export function rankAccessoryByEffective(
  products: readonly NormalizedProduct[],
): NormalizedProduct[] {
  const key = (p: NormalizedProduct): number | null => {
    const offers = p.offers ?? [];
    if (offers.length === 0) return null;
    return Math.min(...offers.map((o) => effectiveKwdOfOffer(o)));
  };
  const tierRank = (p: NormalizedProduct): number =>
    (p.marketTier ?? marketTierOf(p)) === "in_market" ? 0 : 1;
  return [...products].sort((a, b) => {
    const ta = tierRank(a);
    const tb = tierRank(b);
    if (ta !== tb) return ta - tb;
    const ca = comparisonRankOf(a);
    const cb = comparisonRankOf(b);
    if (ca !== cb) return ca - cb;
    const ka = key(a);
    const kb = key(b);
    if (ka == null && kb == null) return a.productId.localeCompare(b.productId);
    if (ka == null) return 1;
    if (kb == null) return -1;
    if (ka !== kb) return ka - kb;
    return a.productId.localeCompare(b.productId);
  });
}

/**
 * REEA-1178 AC1 — one card per productId: drop any repeat of an id already in
 * the set (the first occurrence is the highest-ranked card). Pure and
 * client-safe; shared by the renderer chain and the depth fold so the painted
 * shelf and the counted shelf stay one population.
 */
export function uniqueCardsByProductId(
  cards: readonly NormalizedProduct[],
): NormalizedProduct[] {
  const seen = new Set<string>();
  const out: NormalizedProduct[] = [];
  for (const card of cards) {
    if (seen.has(card.productId)) continue;
    seen.add(card.productId);
    out.push(card);
  }
  return out;
}

/** The shelf cards one page of a live snapshot renders (page 1 = default). */
export function shelfCardsFromProducts(
  products: readonly NormalizedProduct[],
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): NormalizedProduct[] {
  return shelfSectionsFromProducts(products, query, country, showOutOfStock).primary.slice(
    (page - 1) * RESULTS_PAGE_SIZE,
    page * RESULTS_PAGE_SIZE,
  );
}

/**
 * REEA-1267 — the cards one page of a snapshot ACTUALLY paints, i.e. the same
 * cumulative flush chain the streamed renderer runs (StageAppend →
 * freshCardsForFlush) over a single settled snapshot. The shelf is budgeted
 * per query class (REEA-1207/REEA-1238), so "the confident in-scope set" is
 * NOT the whole primary partition: a card beyond the budget never reaches the
 * screen and must never be claimed as hidden. The hidden-match escape is
 * computed over this population so its count equals what the reveal adds.
 */
export function paintedShelfFromProducts(
  products: readonly NormalizedProduct[],
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): NormalizedProduct[] {
  const budget = shelfCardBudget(query);
  return freshCardsForFlush(
    shelfCardsFromProducts(products, query, page, country, showOutOfStock),
    new Set<string>(),
    false,
    budget,
    {
      comparisonFirst: true,
      finalFlush: true,
      singleTail: budget === CATEGORY_SHELF_CARDS ? 1 : 2,
      heroFirst: true,
    },
  );
}

/** Snapshot-level convenience wrapper over `shelfSectionsFromProducts`. */
export function resultsShelfSections(
  snap: { products: readonly NormalizedProduct[] },
  query: string,
  country: CountryCode | null,
  showOutOfStock: boolean,
  preserveOrder = false,
): ShelfSections {
  return shelfSectionsFromProducts(snap.products, query, country, showOutOfStock, preserveOrder);
}

/**
 * The results-page shelf card set for one served page. This is the population
 * the comparison-depth counter must fold: the same slice the renderer paints.
 */
export function resultsShelfCards(
  snap: { products: readonly NormalizedProduct[] },
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): NormalizedProduct[] {
  return shelfCardsFromProducts(snap.products, query, page, country, showOutOfStock);
}

/**
 * REEA-1478 — distinct merchant names of the offer rows a set of painted
 * shelf cards renders, through the card's own visible-offer projection
 * (`visibleShelfOffers`, the one definition ProductResultCard paints). The
 * counter derived from it equals the ledger by construction.
 *
 * Pure and client-safe: no fetch, no store, no bundled catalogue.
 */
export function ledgerMerchantsOfCards(
  cards: readonly NormalizedProduct[],
  country: CountryCode | null | undefined,
): string[] {
  // The card treats an undefined market as the home market (Kuwait); an
  // explicit null is the ALL view. Mirror that so the fold sees the same
  // scoping the paint does.
  const view = country === undefined ? HOME_MARKET : country;
  const merchants = new Set<string>();
  for (const card of cards) {
    for (const row of visibleShelfOffers(card, view).cardRows) {
      // A row always paints a merchant cell; a payload with a blank name still
      // paints a priced row, so fall back to the card identity.
      const name = row.merchant?.trim() || card.productId;
      if (name) merchants.add(name);
    }
  }
  // Code-unit order: deterministic on the server and the client (no locale
  // collation, so hydration cannot disagree with the served document).
  return [...merchants].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * REEA-1478 — the retailers the ledger actually paints on THIS page.
 *
 * The answered counter used to be folded from the run's notes, which count
 * every retailer that responded (including lanes that answered with no kept
 * offer). That number can never equal the ledger: on `q=washing+machine` it
 * read "16 ANSWERED" above 4 cards from 4 retailers, and at first paint it
 * read "0 / 20 ANSWERED" above priced rows.
 *
 * This helper folds the SAME cards the renderer paints — the streamed shelf's
 * budgeted flush set at first paint (`painted: true`), the converged primary
 * slice after hydration, or the recovery shelf when the primary shelf is empty
 * — and returns the distinct merchant names of the rendered offer rows. The
 * counter derived from it equals the ledger by construction, at first paint
 * and after hydration.
 *
 * Pure and client-safe: no fetch, no store, no bundled catalogue.
 */
export function ledgerMerchantsOf(
  snap: { products: readonly NormalizedProduct[]; moreCandidates?: readonly NormalizedProduct[] },
  query: string,
  page: number,
  country: CountryCode | null | undefined,
  showOutOfStock: boolean,
  painted = false,
): string[] {
  const view = country === undefined ? HOME_MARKET : country;
  const safePage = Math.max(1, Math.floor(page) || 1);
  const start = (safePage - 1) * RESULTS_PAGE_SIZE;
  const sections = resultsShelfSections(snap, query, view, showOutOfStock);
  const converged = sections.primary.slice(start, start + RESULTS_PAGE_SIZE);
  // REEA-1207/1238 — the STREAMED shelf is budgeted per query class, so at
  // first paint the served document carries only the budgeted flush set; the
  // hydrated converged view carries the primary page slice. The counter must
  // describe the document it sits in, so `painted` selects the budgeted chain.
  // REEA-1735 — "zero-primary" means the PRIMARY shelf is empty, not that this
  // PAGE's primary slice is empty: on `?page=2` the primary set is smaller
  // than one page, so the old `converged.length === 0` test pulled recovery
  // (accessory/related) rows into the counter even though page 2 paints the
  // candidate rail. The rail below is that page's painted body, and it is the
  // only population the counter may fold there.
  const paintedCards: NormalizedProduct[] =
    sections.primary.length === 0
      ? // A zero-primary page renders the recovery shelf instead; those cards
        // are <article> cards with their own offer rows, so they answer too.
        recoveryShelfCards(snap.products, query, view, showOutOfStock).map(
          (card) => card.product,
        )
      : painted
        ? paintedShelfFromProducts(snap.products, query, safePage, view, showOutOfStock)
        : converged;
  // REEA-1709 — the served document also renders the labelled more/similar
  // rail from the same snapshot; a lane whose offer paints there DID answer.
  // Folding it here is what makes the strip, the rail and the coverage line
  // publish one ANSWERED number instead of three splits of the same lanes.
  const rail = similarRailPage(
    snap,
    query,
    safePage,
    view,
    showOutOfStock,
    paintedCards.length,
  );
  return ledgerMerchantsOfCards([...paintedCards, ...rail.cards], view);
}

/* ---------------------------------------------------------------------------
 * REEA-1141 — the streamed shelf's one-card-per-product paint chain.
 *
 * Root cause of the duplicate-card regression: the per-flush boundary diffed
 * only against the IMMEDIATELY-PRIOR snapshot. A cached replay (stale-while-
 * revalidate lead / shared-layer warm) is painted by the lead flush, and when
 * a later live flush follows an EMPTY intermediate flush the adjacent diff
 * baseline is empty again, so the live shelf re-renders every product the
 * replay already painted — same productId twice, two different collectedAt
 * ages ("Checked 5 min ago" beside "Checked just now"). The live fan-out
 * carries the newest offer set for those products, so the stale shelf must be
 * REPLACED, not appended beside the fresh one.
 *
 * These helpers are the ONE definition of that chain, shared by the renderer
 * (ResultsClient's StageAppend boundaries) and the after() metrics fold, so
 * the counter can never describe a different population than the page paints:
 *  - a replay snapshot contributes nothing (the live stage paints the newest
 *    version of the same products; painting both is the duplicate),
 *  - a card already painted by ANY earlier flush is never painted again —
 *    cumulative, not adjacent, so an empty flush cannot reset the baseline.
 * Pure and dependency-light (no React, no I/O): client-safe.
 * ------------------------------------------------------------------------- */

/** What one streamed flush paints: nothing for a superseded replay, else the
 *  cards not already painted by an earlier flush. */
/**
 * REEA-1207 AC 7B-1/7B-2 — the shelf budget for this query. A category or
 * brand-only query is a COMPARISON surface: it stops at the category budget
 * (comparisons lead), so a long stream of single-retailer appends cannot bury
 * the comparison cards the shopper came for. An exact-model query keeps the
 * wider page (REEA-1175 measured those as already deep).
 */
export function shelfCardBudget(query: string): number {
  return modelIdentityTokens(query).length > 0 ? RESULTS_PAGE_SIZE : CATEGORY_SHELF_CARDS;
}

/** REEA-1207 — the category shelf budget (cards painted for one query). */
export const CATEGORY_SHELF_CARDS = 6;

/** REEA-1238 — how the streamed paint chain may spend a category shelf's
 *  slots. The category shelf is a COMPARISON surface (REEA-1207 AC 7B-1R):
 *  an intermediate flush may only claim slots with comparison cards, so the
 *  singles that answer first cannot consume the budget before the
 *  cross-retailer merge exists. The final flush then spends whatever is left
 *  on the comparison-led shelf (comparisons first, then the two singles the
 *  shelf is allowed). Exact-model shelves keep the pre-change append rule. */
export interface FlushPaintOptions {
  /** True for a comparison-led shelf. */
  comparisonFirst?: boolean;
  /** True for the LAST stage of the run (the settled/finalized snapshot). */
  finalFlush?: boolean;
  /** REEA-1238 — how many non-comparison cards the final flush may paint.
   *  The category snapshot already caps its own single tail; this keeps the
   *  wider exact-model page from drowning its comparison cards in filler. */
  singleTail?: number;
  /**
   * REEA-1275 — a LEAD flush (the exact-model seed card) may paint its
   * single-retailer card even though it is not the final stage: the shopper
   * asked for THIS model, and the cross-retailer merge it would otherwise wait
   * for may never land inside the completion budget. It never claims the
   * Best-price badge (the renderer decides that), and later live stages fold
   * the same seed idempotently, so a live answer supersedes the lead.
   */
  leadFlush?: boolean;
  /**
   * REEA-1275 — how many single-retailer cards a WIDER exact-model shelf may
   * paint in an intermediate flush (0 on the category shelf, which keeps the
   * REEA-1238 comparison-only rule). Without this, an exact-model query whose
   * first adapter answers with a single had to wait for a second merchant to
   * merge before ANY card could paint; measured on the served head, that wait
   * is most of the first-card budget. The remaining slots stay reserved for
   * comparisons, and the converged view supersedes the early single with the
   * merged card once the live answer lands.
   */
  earlySingles?: number;
  /**
   * REEA-1296 — a category shelf leads with the market it speaks for. When a
   * market scope is set, cards carrying ≥1 in-market offer are ordered first
   * (in-market comparisons, then in-market singles, then the foreign rows),
   * and while the run is still streaming only in-market cards may claim a
   * slot — except for the bounded `earlySingles` first-paint window. The
   * final flush paints the whole shelf in that same order, so a foreign-only
   * category still fills its six slots and the page states the fallback above
   * them (lib/category-shelf.ts owns that statement).
   *
   * Divergence from `comparisonFirst`, stated: a comparison card is a
   * cross-retailer merge in ANY market (a Jarir KSA + Amazon.eg pair counts),
   * so comparison-first alone can still put two foreign rows above the one
   * Kuwait offer the shopper came for. Measured live on `a62b750e910e`, five
   * of six `/c/laptops` cards were foreign while the run held Kuwait offers.
   */
  inMarketFirst?: CountryCode | null;
  /**
   * REEA-1450 — the Kuwait-first market FLOOR for a query page. Unlike the
   * REEA-1296 category lead (which allows one early foreign card so the shelf
   * starts painting), the floor is absolute: a foreign-only card may never
   * paint above an in-market card, so while the run streams NO foreign-only
   * card claims a slot and the final flush paints them after every in-market
   * card. The predicate is the payload's own `marketTier` (lib/market-tier.ts),
   * so the paint chain, the metrics fold and the rendered `data-market-tier`
   * cannot disagree. The cost is stated: a query whose only cards are
   * foreign-only waits for the finalize to paint its shelf (the pending
   * collection strip covers that window), which is exactly the trade the CEO's
   * Kuwait-first ruling accepts.
   */
  marketFloor?: boolean;
  /**
   * REEA-1430 — the shelf's first band is the hero band. When the payload
   * carries the classifier's `scope`, hero cards paint before every in-scope
   * or unclassified card, whatever their comparison/price rank; the
   * comparison-first and in-market-first policies then order WITHIN each
   * band. Absent `scope` (a feed that predates the classifier) leaves the
   * pre-change order untouched.
   */
  heroFirst?: boolean;
}

export function freshCardsForFlush(
  visible: readonly NormalizedProduct[],
  paintedIds: ReadonlySet<string>,
  replay: boolean,
  budget: number = RESULTS_PAGE_SIZE,
  opts: FlushPaintOptions = {},
): NormalizedProduct[] {
  if (replay) return [];
  // The budget is CUMULATIVE: later flushes only fill the slots the page has
  // left, so the served shelf cannot grow past the budget through appends.
  const remaining = Math.max(0, budget - paintedIds.size);
  if (remaining === 0) return [];
  const fresh: NormalizedProduct[] = [];
  // REEA-1238 — a category shelf's intermediate flush is COMPARISON-ONLY.
  // Live evidence: the first flushes painted the six cheapest single-retailer
  // cards (an early-answering lane's rows), the budget was exhausted, and the
  // final snapshot's merged comparison cards could never paint — the served
  // page read as a directory even though the run had produced comparisons.
  // Reserving every remaining slot for comparison cards until the final flush
  // makes the painted shelf track the merge instead of the arrival order.
  // The final flush paints the full comparison-led shelf, so a query with no
  // comparison still fills its ordinary category page. The comparison cards
  // paint before the singles in BOTH cases: the price-ranked `visible` order
  // (REEA-1177 AC 6a-4) would otherwise put a cheap single ahead of the
  // comparison card the category surface exists to show.
  // REEA-1275 — the seed LEAD flush is the one deliberate exception: its
  // single exact-model card paints immediately, because waiting for a merge
  // that may never come is exactly the first-card latency this ticket fixes.
  // A wider exact-model shelf also gets a bounded early-singles window
  // (`earlySingles`) for the same reason; the category shelf keeps the
  // comparison-only rule.
  const comparisonFirst = opts.comparisonFirst === true;
  const finalFlush = opts.finalFlush === true;
  const leadFlush = opts.leadFlush === true;
  const earlySingles = Math.max(0, opts.earlySingles ?? 0);
  const comparisonOnly = comparisonFirst && !finalFlush && !leadFlush && earlySingles === 0;
  const singleTail = opts.singleTail ?? Number.POSITIVE_INFINITY;
  // REEA-1296 — a market scope enables the category shelf's in-market lead.
  // `null` (the ALL view) has no market to lead with, so the option is inert.
  const marketFloor = opts.marketFloor === true;
  const inMarketScope = opts.inMarketFirst ?? (marketFloor ? HOME_MARKET : null);
  const inMarketFirst = inMarketScope !== null;
  // REEA-1238 — a card carrying two distinct retailers across the fetched set
  // (including a cross-market pair such as Danube Home + BinSina) stays in the
  // comparison BAND for paint/cap purposes, so the one-single tail can never
  // drop a pinned pair (AC 7B-2b). REEA-1540 does not change that band: it
  // orders inside it by the card's own Kuwait depth (`orderByComparisonRank`),
  // so a card two Kuwait retailers carry leads a one-Kuwait-retailer card and
  // a cross-market pair still paints. The card's `data-in-market-retailers-kw`
  // remains the printed, Kuwait-only basis.
  const isComparison = (p: NormalizedProduct): boolean =>
    comparisonMerchantCount(p.offers, null) >= 2;
  // REEA-1577 — the intermediate COMPARISON-ONLY gate must use the card's own
  // PRINTED depth (`data-in-market-retailers-kw`, Kuwait-scoped), not the
  // any-market REEA-1238 band above. QA REEA-1562 measured the residual on
  // served `9f5639b`: a card with ONE Kuwait retailer plus one cross-market row
  // (the REEA-1238 pair) passed the old any-market gate, painted in an early
  // flush, and a later Kuwait comparison appended BELOW it —
  // `/c/headphones` painted `2,2,1,5,2,2`, a 1-retailer card above a
  // 5-retailer card at equal relevance. Reserving every intermediate slot for
  // a card whose own count says >=2 (the same verdict the ranker and the
  // card's attribute read) means a 1-retailer card can only paint in the final
  // flush, whose fresh list is already depth-ordered — so the append-only
  // document can never place a 1 above a >=2. Stated trade, unchanged from
  // REEA-1238/REEA-1450: that cross-market pair waits for the finalize instead
  // of painting early. The band predicate above still governs the final
  // flush's single tail, so a pinned pair is never dropped from the shelf.
  const isDepthComparison = (p: NormalizedProduct): boolean =>
    comparisonRankOf(p) === 0;
  // REEA-1296 — in-market membership is the SAME strict basis the card's
  // `data-in-market-retailers-kw` prints and the page-level market-lead
  // statement reads: the offer's own storefront market equals the surface's
  // market (KWD for Kuwait). `isCrossMarketOffer` alone treats an unmapped
  // currency (AED from the Gulf pharmacy lanes) as local, which would let an
  // AED row lead a "No Kuwait offer" page — measured live while building this.
  // REEA-1450 — the results-page floor reads the payload's own stamped tier
  // instead, so the paint chain and the rendered `data-market-tier` are one
  // verdict: any Kuwait retailer offer row makes the card paintable, exactly
  // as the card prints it.
  const isInMarket = (p: NormalizedProduct): boolean =>
    inMarketFirst &&
    (marketFloor
      ? (p.marketTier ?? marketTierOf(p)) === "in_market"
      : (p.offers ?? []).some((o) => offerMarket(o.currency) === inMarketScope));
  const orderByPolicy = (rows: readonly NormalizedProduct[]): readonly NormalizedProduct[] => {
    if (inMarketFirst) {
      const local = rows.filter(isInMarket);
      const foreign = rows.filter((p) => !isInMarket(p));
      // In-market comparisons lead, then in-market singles; the foreign rows
      // keep their own comparison-then-single order behind them. REEA-1540 —
      // inside that band the card's own Kuwait depth orders the rows: a card
      // two Kuwait retailers carry precedes a one-retailer card, and a
      // zero-in-market card follows every Kuwait card. The depth partition is
      // stable, so the price order inside each depth band is preserved.
      return orderByComparisonRank([
        ...local.filter(isComparison),
        ...local.filter((p) => !isComparison(p)),
        ...foreign.filter(isComparison),
        ...foreign.filter((p) => !isComparison(p)),
      ]);
    }
    if (comparisonFirst) {
      // REEA-1540 — the same depth order inside the comparison-first policy
      // used by the hidden-reveal fold and the settled shelf builder: the
      // card's printed Kuwait count decides, not arrival order.
      return orderByComparisonRank([
        ...rows.filter(isComparison),
        ...rows.filter((p) => !isComparison(p)),
      ]);
    }
    // REEA-1296 — the ALL view has no market to lead with, and REEA-1540
    // leaves its ordinary price-ranked order byte-for-byte: the depth rank is
    // a property of the Kuwait-first surfaces (/results, /c/*), where the
    // caller always supplies a market policy.
    return rows;
  };
  // REEA-1430 — the hero band is the FIRST band. Hero cards paint before every
  // in-scope/unclassified card; each band keeps the existing policy order
  // (including the REEA-1450 Kuwait-first floor).
  const heroLed = opts.heroFirst === true;
  const ordered: readonly NormalizedProduct[] = heroLed
    ? [
        ...orderByPolicy(visible.filter((p) => p.scope === "hero")),
        ...orderByPolicy(visible.filter((p) => p.scope !== "hero")),
      ]
    : orderByPolicy(visible);
  // The bounded single tail only exists to stop a comparison-rich page being
  // drowned by filler. A page with no comparison at all keeps its ordinary
  // wider shelf (six category cards, or the exact-model page) — capping it to
  // one/two singles would turn a thin comparison shelf into a near-empty one.
  const hasComparison = ordered.some(isComparison);
  let singlesPainted = 0;
  for (const p of ordered) {
    if (paintedIds.has(p.productId)) continue;
    const comparison = isComparison(p);
    // REEA-1577 — the comparison-only slot is reserved on the PRINTED depth
    // basis, so a cross-market pair (1 Kuwait retailer) cannot claim an early
    // slot the Kuwait comparisons need. See `isDepthComparison` above.
    if (comparisonOnly && !isDepthComparison(p)) continue;
    // REEA-1296 — while the run streams, a category shelf reserves its slots
    // for in-market rows. A flush whose cards are all foreign paints only the
    // bounded early-single window (one first card) so the shelf still starts
    // painting; the final flush spends whatever is left on the full shelf.
    // REEA-1450 — the results-page floor closes that window for FOREIGN cards
    // only: an in-market single may still paint early (the `earlySingles`
    // window keeps first-card latency), but a foreign-only card waits for the
    // final flush's labelled band, and a foreign-only seed LEAD gets no
    // exemption either.
    if (inMarketFirst && !finalFlush && !isInMarket(p)) {
      if (marketFloor || singlesPainted >= earlySingles) continue;
      singlesPainted += 1;
    } else if (comparisonFirst && !comparisonOnly && !comparison) {
      if (!finalFlush && !leadFlush) {
        // REEA-1275 — the bounded early-singles window of a wider exact-model
        // shelf: enough for the first card to paint, while the rest of the
        // budget stays reserved for the cross-retailer merge.
        if (singlesPainted >= earlySingles) continue;
        singlesPainted += 1;
      } else if (hasComparison) {
        if (singlesPainted >= singleTail) continue;
        singlesPainted += 1;
      }
    }
    fresh.push(p);
    if (fresh.length >= remaining) break;
  }
  return fresh;
}

/** The cumulative painted-id set after one flush (unchanged for a replay). */
export function paintedIdsAfter(
  paintedIds: ReadonlySet<string>,
  fresh: readonly NormalizedProduct[],
): ReadonlySet<string> {
  if (fresh.length === 0) return paintedIds;
  const next = new Set(paintedIds);
  for (const p of fresh) next.add(p.productId);
  return next;
}

/**
 * REEA-1141 AC-4 — duplicate cards in a painted card set: cards that repeat a
 * productId already painted. Aggregate integer only (no ids leave the fold).
 * Post-fix this is 0 by construction; if the paint chain regresses it reads
 * the exact inflation so `comparison_depth` can be corrected.
 */
export function duplicateCardsOf(cards: readonly NormalizedProduct[]): number {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const p of cards) {
    if (seen.has(p.productId)) duplicates += 1;
    else seen.add(p.productId);
  }
  return duplicates;
}

/* ---------------------------------------------------------------------------
 * REEA-1162 — the late-answer fold's richness test.
 *
 * Root cause of the non-deterministic merged card (QA: base PS5 DualSense card
 * present 3/6 collections): the follow-up feed replaced the finalized shelf
 * only when the converged answer carried MORE PRODUCTS. But the merge pass
 * folds colourways into ONE card, so the converged answer is exactly the one
 * that carries MORE OFFERS while carrying FEWER products. The fold rejected it
 * and kept the stale forked shelf — sometimes (3/6), depending on how many
 * colourway cards the finalized snapshot had painted.
 *
 * Richness is therefore measured on the comparison evidence the shopper can
 * act on — offer rows — not on card count. A converged answer with more offers
 * always wins; an equal-offer answer wins when it is STRICTLY more merged
 * (fewer cards), so the settled, deduped shelf replaces the provisional one.
 * A poorer answer never replaces what is already rendered, and an exact
 * evidence tie keeps the rendered shelf.
 *
 * REEA-1154 / D4 — the tie must keep the rendered shelf. Two spellings of one
 * dispatched query are served the same memo answer, but a stale-window repeat
 * re-runs the fan-out: that sibling run can carry the SAME card and offer
 * totals with one different listing (QA measured the AR spelling swapping an
 * Amazon case). Swapping on the tie made two spellings of the same query
 * render different sets, so equal evidence now keeps what is on screen.
 * ------------------------------------------------------------------------- */

/** Total offer rows a snapshot's products carry — the comparison evidence. */
export function snapshotOfferTotal(products: readonly NormalizedProduct[]): number {
  let total = 0;
  for (const p of products) total += p.offers?.length ?? 0;
  return total;
}

/**
 * Pick the snapshot to render when a late/converged answer arrives: the one
 * with more offer evidence, else the equally-rich answer that is strictly more
 * merged (fewer cards), else the already-rendered one. Pure and client-safe:
 * same pair of snapshots, same choice, every render.
 */
export function preferRicherSnapshot<T extends { products: readonly NormalizedProduct[] }>(
  current: T | null | undefined,
  incoming: T | null | undefined,
): T | null {
  if (!incoming || !Array.isArray(incoming.products)) return current ?? null;
  if (!current || !Array.isArray(current.products)) return incoming;
  const incomingOffers = snapshotOfferTotal(incoming.products);
  const currentOffers = snapshotOfferTotal(current.products);
  if (incomingOffers > currentOffers) return incoming;
  if (incomingOffers === currentOffers && incoming.products.length < current.products.length) {
    return incoming;
  }
  return current;
}

/**
 * REEA-1430 — the sync twin of `paintedShelfCardsAcrossStages` over ALREADY
 * RESOLVED snapshots. The streamed empty-state boundary needs to know whether
 * any flush painted a card before it claims "no exact match"; the same flush
 * policy the renderer and the metrics fold apply is reused here so the answer
 * is the shelf the shopper actually saw. Pure and client-safe.
 */
export function paintedShelfFromStagesSync(
  snaps: readonly {
    products: readonly NormalizedProduct[];
    replay?: boolean;
    seedLead?: boolean;
  }[],
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): NormalizedProduct[] {
  let paintedIds: ReadonlySet<string> = new Set<string>();
  const painted: NormalizedProduct[] = [];
  const budget = shelfCardBudget(query);
  const singleTail = budget === CATEGORY_SHELF_CARDS ? 1 : 2;
  for (let index = 0; index < snaps.length; index += 1) {
    const snap = snaps[index];
    const fresh = freshCardsForFlush(
      resultsShelfCards(snap, query, page, country, showOutOfStock),
      paintedIds,
      snap.replay === true,
      budget,
      {
        comparisonFirst: true,
        finalFlush: index === snaps.length - 1,
        singleTail,
        leadFlush: snap.seedLead === true,
        // REEA-1450 — the same Kuwait-first floor the renderer and the async
        // fold apply, so this sync mirror describes the painted shelf.
        marketFloor: true,
        inMarketFirst: HOME_MARKET,
        earlySingles: budget === CATEGORY_SHELF_CARDS ? 0 : 1,
        heroFirst: true,
      },
    );
    painted.push(...fresh);
    paintedIds = paintedIdsAfter(paintedIds, fresh);
  }
  return painted;
}

/**
 * Async mirror of the streamed paint chain over a run's stage promises: the
 * exact card sequence the served document paints (see StageAppend). Used by
 * the results page's after() tail to fold the duplicate-card counter and the
 * dedupe ratio over the SAME population the shopper saw. A rejected stage
 * contributes nothing — the honest state of a flush that never landed.
 */
export async function paintedShelfCardsAcrossStages(
  stages: readonly Promise<{ products: readonly NormalizedProduct[]; replay?: boolean; seedLead?: boolean }>[],
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): Promise<NormalizedProduct[]> {
  let paintedIds: ReadonlySet<string> = new Set<string>();
  const painted: NormalizedProduct[] = [];
  const budget = shelfCardBudget(query);
  // REEA-1238 — comparison-first for every query class: the intermediate
  // flush paints comparison cards only, so an early single cannot claim the
  // slot a later merged comparison needs (they share the productId once the
  // merge lands). The final flush paints the comparison-led page plus a
  // bounded single tail (one on a category shelf, two on the wider
  // exact-model page) so the comparisons cannot be drowned by filler.
  // REEA-1275 — the seed LEAD flush is the one documented exception; this
  // fold MUST apply the same policy the renderer does or the counters
  // describe a different population than the page painted.
  const comparisonFirst = true;
  const singleTail = budget === CATEGORY_SHELF_CARDS ? 1 : 2;
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index];
    let snap: { products: readonly NormalizedProduct[]; replay?: boolean; seedLead?: boolean } | null;
    try {
      // REEA-1068 D1 — adopt through Promise.resolve so React thenables (SSR
      // prop shape) and plain promises both work here, exactly like the
      // renderer's union helper.
      snap = await Promise.resolve(stage);
    } catch {
      snap = null;
    }
    if (!snap) continue;
    // REEA-1238 — the SAME flush policy the renderer applies: a category
    // shelf's intermediate flushes only paint comparison cards, so the fold
    // can never describe a different population than the page painted.
    const fresh = freshCardsForFlush(
      resultsShelfCards(snap, query, page, country, showOutOfStock),
      paintedIds,
      snap.replay === true,
      budget,
      {
        comparisonFirst,
        finalFlush: index === stages.length - 1,
        singleTail,
        leadFlush: snap.seedLead === true,
        // REEA-1450 — the results page's Kuwait-first floor: no foreign-only
        // card paints while the run streams, and the final flush paints them
        // in the labelled band after every in-market card. The fold MUST apply
        // the renderer's own policy or the counters describe a different shelf.
        marketFloor: true,
        inMarketFirst: HOME_MARKET,
        // The `earlySingles` window still applies to IN-MARKET singles only
        // (the floor skips foreign cards unconditionally), so the exact-model
        // page keeps its first-card paint and the category shelf keeps its
        // comparison-only rule.
        earlySingles: budget === CATEGORY_SHELF_CARDS ? 0 : 1,
        heroFirst: true,
      },
    );
    painted.push(...fresh);
    paintedIds = paintedIdsAfter(paintedIds, fresh);
  }
  return painted;
}

/**
 * REEA-1275 — trim the streamed stage snapshots to what an intermediate flush
 * can still paint.
 *
 * Why: the served document serializes every stage's full cumulative snapshot
 * for hydration, and each cumulative snapshot repeats the products earlier
 * flushes already painted plus every related/accessory row (which only the
 * last stage renders). Measured on the served head, a cold `iphone 17 pro`
 * document carried ~600 KB of RSC payload for a 7-card shelf, and the browser
 * had to download/parse it before the first card could paint — the client half
 * of the miss this ticket fixes.
 *
 * The paint chain is deterministic and server-side (the same
 * `freshCardsForFlush` the renderer and the metrics fold use), so an
 * intermediate stage carries ONLY:
 *  - the cards this flush paints, and
 *  - the primary rows the ACTIVE stock selection hides (`hiddenShelfMatches`),
 *    because the in-place "show all stock" reveal (REEA-291 AC4, REEA-1114)
 *    paints them later without a refetch.
 * The LAST stage stays full: the converged view, the coverage/stamp
 * boundaries, the related/accessory bands and the structured data read it. A
 * replay paints nothing, so its products are dropped entirely. A rejected
 * stage passes through untouched (the honest "nothing landed" state), exactly
 * as before.
 *
 * The payload shape is unchanged otherwise (`replay`/`seedLead`/`settled`/
 * `kuwaitPendingStatus` ride along), so hydration, the paint chain and the
 * counters describe the same population they did before.
 *
 * REEA-1280 — the same trim also drops the two fields the RESULTS surface
 * never reads from a stage snapshot: `suggestions` (the collector fills it
 * with up to three full product objects per stage, offers and all) and
 * `responders` (server-side home-discovery only). Neither is rendered by
 * ResultsClient: the empty-state pills come from the static lexicon/strings
 * (REEA-1218) and the coverage line reads `notes`. On the served head a cold
 * `iphone 17 pro` document carried ~165 KB of repeated `suggestions` rows
 * across its stages — pure download/parse ahead of the first card. They are
 * stripped from every served stage (the LAST one too), so the streamed
 * document carries them zero times; the collector's own `final`/`converged`
 * promises (memo writes, counters) are untouched.
 */
function stripServedOnlyPayload(snap: LiveSearchResult): LiveSearchResult {
  const hasSuggestions = Array.isArray(snap.suggestions) && snap.suggestions.length > 0;
  if (!hasSuggestions && snap.responders === undefined) return snap;
  return {
    ...snap,
    suggestions: [],
    // Server-side home-discovery reads `responders`; the results client does not.
    responders: undefined,
  };
}

export function trimStagesToPaintedDiff(
  stages: readonly Promise<LiveSearchResult>[],
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): Promise<LiveSearchResult>[] {
  // The page slice is applied by the renderer over a snapshot's PRIMARY set;
  // a trimmed snapshot no longer carries the earlier pages, so page 2+ keeps
  // the full snapshots (the measured first-card surface is page 1). The unused
  // suggestion/responder payload is stripped there too (REEA-1280).
  if (page !== 1) return stages.map((stage) => stage.then(stripServedOnlyPayload));
  const budget = shelfCardBudget(query);
  const singleTail = budget === CATEGORY_SHELF_CARDS ? 1 : 2;
  let paintedIds: ReadonlySet<string> = new Set<string>();
  // Hidden (revealable) rows already carried by an earlier flush, so they ride
  // the stream once instead of once per adapter flush.
  const carriedHidden = new Set<string>();
  // The renderer paints the boundaries in ARRAY order (each boundary renders
  // inside the previous one), so the cumulative painted set must be computed
  // in that same order even when a later adapter promise happens to settle
  // first. Chain the stages instead of relying on settlement order.
  let gate: Promise<void> = Promise.resolve();
  return stages.map((stage, index) => {
    const isLast = index === stages.length - 1;
    const trimmed = gate.then(() => stage).then(
      (snap) => {
        // REEA-1709 — the last stage keeps the FULL candidate set (up to
        // MORE_CANDIDATES_CAP): the rail's heading states the total the serve
        // carries, and page 2 is a cold load that must reproduce the next
        // slice. Intermediate flushes drop it entirely (see below).
        if (isLast) return stripServedOnlyPayload(snap);
        // A replay paints nothing; its products are superseded by the live
        // stages, so the payload carries none of them.
        if (snap.replay === true) {
          return stripServedOnlyPayload({ ...snap, products: [], notes: [], moreCandidates: [] });
        }
        const earlierPainted = paintedIds;
        const fresh = freshCardsForFlush(
          resultsShelfCards(snap, query, page, country, showOutOfStock),
          earlierPainted,
          false,
          budget,
          {
            comparisonFirst: true,
            finalFlush: false,
            singleTail,
            leadFlush: snap.seedLead === true,
            // REEA-1450 — the trim must mirror the renderer's floor exactly:
            // an intermediate stage carries only the in-market cards its flush
            // can paint; foreign-only cards wait for the final stage.
            marketFloor: true,
            inMarketFirst: HOME_MARKET,
            // REEA-1430 — and the hero band paints first, as the renderer does.
            earlySingles: budget === CATEGORY_SHELF_CARDS ? 0 : 1,
            heroFirst: true,
          },
        );
        paintedIds = paintedIdsAfter(earlierPainted, fresh);
        // Keep ONLY what an intermediate flush can still paint: the fresh
        // cards this flush paints PLUS the primary rows the active stock
        // selection hides, which the in-place "show all stock" reveal
        // (REEA-291 AC4, REEA-1114) may paint later without a refetch. The
        // related/accessory bands are rendered from the LAST stage only, so
        // they are pure payload on every intermediate flush.
        // An intermediate flush never reads its own notes (the coverage line
        // reads the last stage), so dropping them is pure payload saving.
        const hidden = hiddenShelfMatches(
          snap.products,
          query,
          page,
          country,
          showOutOfStock,
        );
        const revealable = new Set<string>(fresh.map((p) => p.productId));
        for (const p of hidden.cards) {
          // A hidden row is carried ONCE, in the first flush that knows about
          // it: the client keeps every stage's snapshot, so the reveal can
          // still paint it from there without re-sending it on every flush.
          if (carriedHidden.has(p.productId)) continue;
          revealable.add(p.productId);
          carriedHidden.add(p.productId);
        }
        return stripServedOnlyPayload({
          ...snap,
          products: snap.products.filter(
            (p) => revealable.has(p.productId) && !earlierPainted.has(p.productId),
          ),
          notes: [],
          // REEA-1709 — an intermediate flush paints the primary cards only;
          // the rail lands with the final stage (no repeated candidate payload
          // on every adapter flush).
          moreCandidates: [],
        });
      },
      () => stage.then(stripServedOnlyPayload, () => stage),
    );
    gate = trimmed.then(
      () => undefined,
      () => undefined,
    );
    return trimmed;
  });
}

/* ---------------------------------------------------------------------------
 * REEA-1709 — the labelled more/similar rail.
 *
 * The board's complaint is a keep-step defect, not a card budget: the lanes
 * returned the products, the shelf trim discarded them before render, and the
 * coverage ledger then called those lanes "similar items, none matched" above a
 * two-card page. The served snapshot now carries those candidates as
 * `moreCandidates`; this section is the ONE definition of how the page turns
 * them into rendered cards:
 *  - page 1 fills the page size AFTER the primary shelf the document painted
 *    (`paintedCount`), so AC1's "renders >= min(20, candidates_returned)" is
 *    measurable from the served document;
 *  - page N > 1 is the next 20 of the same ordered candidate list, so
 *    `?page=2` is a cold-loadable, back-button-safe view (the page is a real
 *    address, never an infinite scroll);
 *  - the plan carries the total, the store count and whether the set is
 *    in-scope, so the rail can name the category it matched on and say
 *    "similar — not an exact match" only when the exact-match gate rejected
 *    those candidates.
 * Pure and client-safe: no React, no I/O, no store.
 * ------------------------------------------------------------------------- */

/** REEA-1709 — one page of the labelled more/similar rail. */
export interface SimilarRailPlan {
  /** The candidate cards this page renders below the primary shelf. */
  cards: NormalizedProduct[];
  /** The whole candidate set this serve carries (not just this page). */
  total: number;
  /** How many candidates remain after this page. */
  remaining: number;
  /** True when another page of candidates exists. */
  hasMore: boolean;
  /** Distinct stores whose offers the candidate set carries. */
  stores: number;
  /** True when every card on this page is an in-scope product. */
  allInScope: boolean;
  /** True when at least one card on this page is an in-scope product: the
   *  rail is then "More <category>" (the exact-match gate kept them), and only
   *  an all-off-scope set is labelled "Similar — not an exact match". */
  anyInScope: boolean;
  /** The category label the rail names, resolved by the caller. */
  basis: string;
}

/** The rail's basis label (one definition, printed on the surface). */
export const SIMILAR_RAIL_BASIS =
  "live fan-out · merged candidate cards kept out of the primary shelf · page slice";

/**
 * REEA-1709 — the candidate rail for one served page.
 *
 * `paintedCount` is the number of primary shelf cards this document already
 * painted on page 1; the rail fills the page size after them. On page 2+ the
 * rail is the next full page of the combined (primary + candidate) order, so a
 * cold `?page=2` renders the next 20 products and back/forward returns the
 * page-1 shelf unchanged.
 */
export function similarRailPage(
  snap: { products: readonly NormalizedProduct[]; moreCandidates?: readonly NormalizedProduct[] },
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
  paintedCount = 0,
): SimilarRailPlan {
  const safePage = Math.max(1, Math.floor(page) || 1);
  const sections = shelfSectionsFromProducts(
    [...snap.products, ...(snap.moreCandidates ?? [])],
    query,
    country,
    showOutOfStock,
  );
  const candidates = sections.more;
  const combined = [...sections.primary, ...candidates];
  const start =
    safePage === 1
      ? Math.max(0, Math.floor(paintedCount) || 0)
      : (safePage - 1) * RESULTS_PAGE_SIZE;
  const end = safePage === 1 ? RESULTS_PAGE_SIZE : safePage * RESULTS_PAGE_SIZE;
  const cards = combined.slice(start, end);
  const stores = new Set<string>();
  for (const card of candidates) {
    for (const offer of card.offers ?? []) {
      const name = offer.merchant?.trim();
      if (name) stores.add(name);
    }
  }
  const inScope = (p: NormalizedProduct): boolean => {
    if (p.productScope === "primary" || p.productScope === "variant") {
      return p.matchReason !== "related";
    }
    return false;
  };
  const allInScope = cards.every(inScope);
  const anyInScope = cards.some(inScope);
  return {
    cards,
    total: candidates.length,
    remaining: Math.max(0, combined.length - end),
    hasMore: combined.length > end,
    stores: stores.size,
    allInScope,
    anyInScope,
    basis: SIMILAR_RAIL_BASIS,
  };
}

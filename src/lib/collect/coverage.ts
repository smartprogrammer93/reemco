import type { NormalizedProduct } from "@/types/product";
import { currencyForCountry, type CountryCode } from "@/lib/country";
import {
  categoryIntent,
  curatedBrandInTitle,
  isAccessoryTitle,
  modelIdentityTokens,
  narrowDeviceLead,
  titleHasDeviceIntent,
} from "@/lib/relevance";

/**
 * REEA-437 — pure helpers shared by the LIVE collect chain (live-search.ts)
 * and the client-rendered results shell (ResultsClient.tsx). Everything here
 * must stay dependency-light: ResultsClient imports this module, so whatever
 * it pulls lands in the BROWSER bundle. live-search.ts keeps the server-only
 * machinery (node:zlib, the jsdom-backed clearance hop, the retailer
 * adapters) out of that graph; this file holds only the snapshot shape and
 * the plain-text coverage sentence. Behavior is unchanged from when both
 * lived in live-search.ts — the split is purely about graph weight.
 */

/**
 * REEA-1070 AC2 — the structured partial-response truth for one query: which
 * retailers answered, which did not, and which answered but kept no offer.
 * Derived only from the run's own live notes (never a static registry), in the
 * fixed adapter order so repeated renders read identically.
 */
export interface ResponderSummary {
  /** Every retailer this fan-out queried, in fixed adapter order. */
  queried: string[];
  /** Retailers whose adapter answered with ≥1 kept offer. */
  answered: string[];
  /** Retailers that answered successfully but kept zero offers. */
  answeredEmpty: string[];
  /** Retailers that errored, timed out, or missed the completion budget. */
  noResponse: string[];
}

export interface LiveSearchResult {
  products: NormalizedProduct[];
  /**
   * True when this snapshot came from the catalog search API instead of a
   * live per-retailer fan-out. The view builder reads it to preserve the
   * catalog's own relevance order (generic shelves rank by offers/popularity,
   * not price) and to render the accessory band below the primary shelf.
   * Additive: every existing live snapshot leaves it unset.
   */
  catalog?: boolean;
  /**
   * The department scope the catalog read applied (`/results?dept=`), or null
   * for All. The view builder renders the scoped banner from it; a live
   * snapshot leaves it absent.
   */
  department?: { slug: string; label: { en: string; ar: string } } | null;
  /** The department the query most likely wants, so its cards lead under All. */
  predictedDepartment?: string | null;
  /** The query's product type ("rice", "coffee", "phone"), or null. */
  headNoun?: string | null;
  /** The no-results relevance floor the catalog published (REEA-1881). */
  relevanceFloor?: number;
  /** The best card's relevance on this catalog answer. */
  topRelevance?: number;
  /** False when the answer holds no card above the floor (nonsense query). */
  hasRelevantResults?: boolean;
  /** Per-department match counts for the All chips row (catalog reads only). */
  departmentChips?: { slug: string; label: { en: string; ar: string }; count: number }[];
  /** The catalog's own product count for a store scope: a department page's
   *  store chip opens that scope and this page states the same number. */
  scopeProductTotal?: number | null;
  /** The retailer slug a store scope resolved to (the store facet / a
   *  department page's store chip), so paging links keep the scope. */
  storeSlug?: string | null;
  /** The store scope's display name, so the page can title it. */
  storeName?: string | null;
  /** The catalog read's cap, and whether the answer hit it (more matches). */
  readCap?: number;
  readCapped?: boolean;
  /** Per-retailer notes for the diagnostics panel; failures included.
   *  REEA-488 item 2: `coupons` counts that merchant's kept offers carrying
   *  coupon info among `hits` — coupon coverage per stage, so under-delivery
   *  by a specific adapter is measurable instead of guessed. */
  notes: {
    merchant: string;
    hits: number;
    coupons?: number;
    error?: string;
    /** REEA-1407 — the failure class the lane settled under, so diagnostics
     *  can tell a connection reset from an HTTP rejection without prose. */
    errorClass?: string;
    /** REEA-1712 — which hop answered this lane: the storefront's own GraphQL
     *  search ("graphql", POST or GET), its public product repository
     *  ("rest"), or the HTML fallback ("html"). Additive diagnostic only; the
     *  shelf render and ranking never read it. */
    hop?: string;
    /** REEA-1712 — why the lead hop did not answer, when the fallback carried
     *  the lane (e.g. "HTTP 403", a timeout, a GraphQL errors payload). */
    hopError?: string;
  }[];
  /**
   * REEA-1070 AC2 — structured responder truth for this query, stamped by
   * the live snapshot builder from the same notes the page renders. The calm
   * inline status can name both groups without re-deriving them from prose.
   */
  responders?: ResponderSummary;
  /**
   * REEA-1070 AC10 — ISO + epoch collection moment of this snapshot. The UI
   * humanises the epoch against its own clock in EN/AR; the ISO stays for
   * traceability and absolute stamps.
   */
  collectedAt?: string;
  collectedAtEpochMs?: number;
  /** Empty-match suggestion set (REEA-114); every snapshot carries its own. */
  suggestions?: NormalizedProduct[];
  /**
   * REEA-1709 — the candidate cards the lanes returned that the comparison-led
   * shelf assembly did not spend a primary slot on, stamped
   * `shelfSlot: "more"`. They are NOT discarded: the results page renders them
   * in the labelled "more/similar" rail (paginated, page 1 fills to the page
   * size) and the coverage funnel counts them as `kept_in_scope`. Absent on
   * feeds that predate the field (the page then renders only the primary shelf).
   */
  moreCandidates?: NormalizedProduct[];
  /**
   * REEA-437 — the query forms the converged run actually issued (whole query
   * first, then the trimmed-token widening), present once the widened retry
   * ran. The empty state names them so a zero answer says what was tried
   * instead of just declaring the shelf empty.
   */
  attemptedQueries?: string[];
  /**
   * REEA-1270 (Bet 3) — the bounded near-miss correction this run applied to
   * a misspelled Latin brand/model token. Present ONLY when the typed spelling
   * was corrected before the bounded retry dispatched it; the results surface
   * then names the corrected spelling explicitly ("Showing results for …"),
   * never silently substituting (R-2). Absent = the shopper's spelling was
   * dispatched as typed.
   */
  correction?: {
    from: string;
    to: string;
    tokens: { from: string; to: string }[];
  };
  /**
   * REEA-437 — false ONLY on finalized-at-budget snapshots: the completion
   * budget closed the stream while hops were still in flight, so a zero count
   * on such a snapshot is provisional (the late offers converge behind the
   * response and fold in through the follow-up feed). The heading renders its
   * skeleton for these instead of flashing "0 results" at the shopper.
   * Absent/undefined means the snapshot is the honest settled answer.
   */
  settled?: boolean;
  /**
   * REEA-793 B1 — true ONLY on snapshots whose query carries device intent
   * (brand+model shape) while ZERO device-family rows rendered and at least
   * one accessory row did: the completion budget closed before the device
   * offer landed, so the page shows the labeled pending row under the count
   * line instead of letting an accessory impersonate the Best-price slot.
   * Absent/undefined = not pending (normal pass, byte-for-byte markup).
   */
  deviceLeadPending?: boolean;
  /**
   * REEA-793 B2 — true when the rendered set carries ZERO offers from the
   * Kuwait-primary retailers (Xcite, Jarir, Eureka, Sultan Center) while
   * fallback (non-Kuwait) offers did render: the Kuwait-primary hops missed
   * the completion budget, so the page states it honestly instead of
   * silently degrading to an Egypt-only listing. Derived purely from the
   * already-rendered offer state — no extra fetch, no bundled registry.
   * REEA-835 — the flag is a property of the RENDERED SET, not of the query
   * shape: the device-intent gate stays on `deviceLeadPending` only, so a
   * first paint on ANY query can tell "no Kuwait answer yet" (and the lead
   * card can withhold the unqualified Best-price flag while the Kuwait batch
   * is still in flight).
   */
  kuwaitPendingStatus?: boolean;
  /**
   * REEA-1141 — provenance flag on a CACHED replay snapshot (stale-while-
   * revalidate lead or the shared-layer warm replay) that the live fan-out
   * running behind the response will supersede. It is not product data: the
   * snapshot is a previous live answer, honestly aged, and the streaming
   * renderer must NOT paint it as its own shelf — the live stage paints the
   * newest version of the same products, so painting the replay too would
   * render the same productId twice (the duplicate-card regression). Absent =
   * a live stage, painted normally.
   */
  replay?: boolean;
  /**
   * REEA-1275 — the LEAD flush carrying the exact-model seed card (REEA-1261's
   * last verified observation). It is not an adapter answer: it resolves as
   * soon as the seed read does, so the shopper's exact-model card paints
   * before the first retailer answers. The paint chain treats it as a LEAD:
   * its single-retailer card may take a slot an intermediate live flush would
   * reserve for comparisons (the shopper asked for THIS model, and the merge
   * may never land inside the completion budget). It never claims the
   * Best-price badge; the first LIVE flush owns that. The final/converged
   * snapshots fold the seed idempotently, so a live answer supersedes the
   * lead as soon as one exists.
   */
  seedLead?: boolean;
  /**
   * REEA-1689 — this snapshot is the LAST-GOOD STORED SHELF, served because
   * the collection could not answer inside its window (the admission cap or a
   * failed fan-out). It is never bundled data: the rows were written by a
   * previous live fan-out of this deployment, and the stamp states its own
   * collection moment and the missing lanes, so the shopper sees an honestly
   * aged PARTIAL shelf instead of a bare error page. Absent = a live answer.
   */
  lastGoodShelf?: {
    /** ISO collection moment of the stored shelf (not the serve clock). */
    at: string;
    /** Age of the shelf at serve time, in milliseconds. */
    ageMs: number;
    /** Lanes whose stored run carried an error note (or the failed live run). */
    missingLanes: string[];
    /** Why the shelf was served instead of a fresh collection. */
    reason: "admission" | "collection";
  };
}

/* Fixed presentation order for the coverage sentence — mirrors the COLLECTORS
   declaration order in live-search.ts (REEA-254 determinism: the same settled
   set reads as the same sentence on consecutive loads, whatever the completion
   order was). Kept as a plain name list so this module stays importable from
   the browser bundle; a parity test in live-search.test.ts pins it to the
   adapter list. Unknown merchants rank last, exactly like adapterRank did. */
export const COVERAGE_ORDER = [
  "Xcite",
  "Blink",
  "Eureka",
  "Sultan Center",
  "Jarir",
  "Amazon.eg",
  "Quadra Stores",
  "Next Store",
  // REEA-901 — "PC Kuwait" retired from the live rotation (deployed-egress
  // HTTP 403 on every hop shape, 36/36 adapter failures W37); the parity pin
  // keeps this list == COLLECTORS order, so the retired name leaves with its
  // collector.
  "Lulu Hypermarket",
  "Switch",
  "Wibi",
  "Astore",
  "Zayoom",
  "Yousifi",
  "Aster Pharmacy",
  "Nahdi",
  // REEA-1221 — "Ounass" is back in the rotation: its host answers again
  // (HTTP 200 on the storefront's own `/?q=` route) and its collector is
  // restored in live-search.ts. The parity pin keeps this list == COLLECTORS
  // order, so the name returns with its collector.
  "Ounass",
  "Danube Home",
  // REEA-557 first wave — appended in COLLECTORS declaration order so the
  // parity pin in live-search.test.ts keeps COVERAGE_ORDER == adapter order.
  "Alghanim Electronics",
  "BinSina",
  // REEA-723 batch tail — Nest first (per-locale Shopify SSR search), then
  // the ladder lanes in ranking order, appended in COLLECTORS declaration
  // order so the parity pin keeps COVERAGE_ORDER == adapter order.
  "Nest",
  "Bomai",
  "Hobby Center",
  "YasO",
] as const;

/**
 * REEA-1142 AC4 — the storefront market of a lane that is NOT Kuwait-primary.
 *
 * REEA-1770 — the four entries this map carried (Jarir, Nahdi, Danube Home,
 * Amazon.eg) are all DISABLED lanes now (Recovery Plan §2.5), so every lane a
 * shopper serve dispatches is a Kuwait storefront and the coverage sentence has
 * no foreign market to name. The map and its lookup are gone with them: a lane
 * that answers from another market would have to be re-introduced as a new
 * collector, and the sentence would name its market again.
 */

function coverageRank(merchant: string): number {
  const i = COVERAGE_ORDER.indexOf(merchant as (typeof COVERAGE_ORDER)[number]);
  return i < 0 ? COVERAGE_ORDER.length : i;
}

/**
 * REEA-1070 AC2 — structured responder truth from the run's own live notes.
 * Pure and deterministic: fixed adapter order, no clock, no fetch. An adapter
 * note carrying an error is a non-responder; a note with zero kept offers is
 * "answered empty"; a note with offers is an answer. The calm inline status
 * can therefore name both groups from one object instead of parsing prose.
 */
export function summarizeResponders(
  notes: LiveSearchResult["notes"],
): ResponderSummary {
  const ordered = [...notes].sort(
    (a, b) => coverageRank(a.merchant) - coverageRank(b.merchant),
  );
  const queried: string[] = [];
  const answered: string[] = [];
  const answeredEmpty: string[] = [];
  const noResponse: string[] = [];
  for (const n of ordered) {
    queried.push(n.merchant);
    if (n.error) noResponse.push(n.merchant);
    else if (n.hits > 0) answered.push(n.merchant);
    else answeredEmpty.push(n.merchant);
  }
  return { queried, answered, answeredEmpty, noResponse };
}

/**
 * REEA-290 + REEA-574 R1 — the per-query coverage sentence the results page
 * states in plain text, straight from the run's own notes (no second fetch,
 * no bundled registry — a note is only ever written by the live fan-out that
 * produced the offers on screen). Names follow the fixed adapter order above.
 *
 * R1 truth rules:
 *  - contributors ("Prices from …" / "أسعار من …") list ONLY retailers with
 *    ≥1 rendered offer row at final paint — pass the same filtered product set
 *    the grid renders (`rendered`), so a country / out-of-stock toggle that
 *    drops a merchant's last row drops its name from the sentence too;
 *  - nonResponders ("No response from …" / "لا يوجد رد من …") keep the old
 *    semantics: notes carrying an error (errored or timed-out adapters);
 *  - an adapter that answered successfully with zero rendered offers appears
 *    in NEITHER list;
 *  - an empty contributor set hides the contributor sentence entirely — an
 *    empty-result page keeps only the empty state (R3), never a phantom
 *    merchant list above zero rows. Without a rendered set (notes-only
 *    diagnostic callers) `hits` is the row count to filter on.
 *
 * REEA-1078 AC9 adds a third, separate sentence: a lane the reachability
 * record says is blocked from this egress is named as UNREACHABLE, never left
 * to read as "no offers". It is excluded from the "No response" half so one
 * lane gets one statement, and it is the one sentence that still renders on a
 * zero-row page — because that is exactly where a silent zero lies loudest.
 */
/**
 * REEA-1096 D7 — the coverage sentence as STRUCTURED parts, so the renderer
 * can isolate every Latin retailer name in `<bdi class="lat">` (the signed
 * RTL checklist's rule 5) instead of emitting one flat string that bidi glues
 * into "XciteوBlinkوEureka". The plain-text `coverageLine` below is the same
 * sentence for diagnostics/tests; both derive from this one function.
 */
export type CoveragePart =
  | { kind: "text"; value: string }
  | { kind: "names"; names: string[]; ar: boolean };

/**
 * REEA-1312 — one lane below the weekly-success floor, as derived by
 * lib/collect/lane-quarantine.ts from the measured rolling-week evidence. The
 * type lives here (not in the server-side derivation module) so the browser
 * bundle can read the shape without pulling the lane-health store graph in.
 */
export interface LaneQuarantineEntry {
  merchant: string;
  /** Attempts measured in the rolling window. */
  attempts: number;
  /** Failures measured in the rolling window. */
  failures: number;
  /** successes ÷ attempts over the window (0..1). */
  successRate: number;
  /** Named owner responsible for the re-check. */
  owner: string;
  /** UTC day ("YYYY-MM-DD") the owner re-checks the lane. */
  recheckAt: string;
  /** REEA-1407 — the floor this lane was judged against (0.95 for a
   *  must-carry lane, 0.5 for the PM §6.3 default). Absent on a legacy entry. */
  successFloor?: number;
  /** REEA-1407 — the lane's absence voids the comparison (must-carry). */
  requiredCoverage?: boolean;
  /** REEA-1407 — why a must-carry lane carries the stricter floor. */
  floorReason?: string;
  /**
   * REEA-1676 — the population the attempts/failures/successRate above were
   * measured on. `non_synthetic` is the shopper-like population the floor is
   * now scored on; `pooled` is the labelled fallback used only when the
   * shopper sample is below the sample-size guard. Absent on a legacy entry.
   */
  scoredPopulation?: "non_synthetic" | "pooled";
  /** REEA-1676 — the window days that carried the population split and were scored. */
  scoredDays?: string[];
  /** REEA-1676 — window days excluded because the population split predates them. */
  excludedDays?: string[];
}

/**
 * REEA-1312 — the request-time quarantine: lanes below the 50% weekly-success
 * floor in the measured window, plus the window/re-check facts the coverage
 * sentence states. Derived per request from live adapter results and the
 * measured window — never a hand-written list, never a bundled catalog.
 */
export interface LaneQuarantine {
  /** Lanes below the floor in the measured window, worst first. */
  lanes: LaneQuarantineEntry[];
  /** First UTC day of the measured window ("YYYY-MM-DD"). */
  windowStart: string;
  /** Last UTC day of the measured window ("YYYY-MM-DD"). */
  windowEnd: string;
  /** Re-check date for every entry in this window ("YYYY-MM-DD"). */
  recheckAt: string;
}

/**
 * REEA-1143 — aggregate coverage statement: how much work the live run did,
 * in counts only. No retailer names (AC4 Data Minimization): the named
 * sentences below still carry the lane detail, this line carries the scale —
 * "22 stores checked · 1 carries this · 2 failed · 19 empty" is what tells a
 * shopper a thin page is a thorough check, not a shallow one. Counts come from
 * the same run notes the rest of the sentence reads; nothing is invented, no
 * new identifiers, no per-store records.
 */
function coverageAggregateText(
  notes: LiveSearchResult["notes"],
  blocked: readonly string[],
  seen: ReadonlySet<string>,
  ar: boolean,
  query?: string,
  /**
   * REEA-1247 AC1 — true when this page renders ZERO offers on the primary
   * shelf (a zero-offer / filtered-empty page). In that state a lane that
   * returned hits but whose rows were all filtered away is NOT a lane that
   * "carries this": counting it made the live page say "12 carry this" above
   * "0 retailer offers". It is counted in the honest `similar` bucket instead
   * ("N had similar items, none matched"), and the rendered-offer set is not
   * read as contributors because the zero page renders no primary row at all.
   */
  zeroShelf = false,
  /**
   * REEA-1261 AC-2 — the number of EXACT-MODEL cards the shelf renders. When
   * the query names a brand+model identity, "N carry this exact model" must
   * equal the cards that answer it (tolerance 0). The lane count below cannot
   * speak for that: a Razer V3 row that answered the phrase is a lane that
   * answered, not a card that carries the exact model. Measured live on
   * `ffaf8fd`: the line said "4 carry this exact model" above a shelf whose
   * only exact-model card was the Keychron (Amazon.eg) — and zero Keychron
   * cards at all. Absent = the pre-change lane-based count.
   */
  exactModelCards?: number,
  /**
   * REEA-1294 AC1/AC2 — true when the caller supplied the rendered shelf
   * (`rendered`). On that path "N carry this" is the number of retailers whose
   * offers actually paint, never the number of lanes whose adapter returned
   * rows: a lane whose rows the market/stock selections or the shelf budget
   * dropped must not be promised to the shopper. It is counted in the honest
   * `similar` bucket instead ("had items, none matched").
   */
  renderedProvided = false,
  /**
   * REEA-1312 — the lanes this page may NOT count as part of the comparison
   * population: a lane below the 50% weekly-success floor that also failed
   * THIS run. They leave `checked` and `failed` and are counted in the honest
   * `unavailable` bucket instead ("N temporarily unavailable"). A lane that
   * answered this run is never in this set, so live evidence always wins over
   * a weekly statistic.
   */
  quarantined: ReadonlySet<string> = new Set(),
  /**
   * REEA-1329 (PM ruling on [REEA-1324](/REEA/issues/REEA-1324)) — the number
   * of DISTINCT IN-MARKET carriers whose offers paint on the rendered shelf.
   * "N carry this" is a promise to a Kuwait shopper that N shops can deliver
   * the item here; a cross-market row (a Saudi SAR row, an Egyptian EGP row)
   * is labelled with its market and is not a Kuwait carrier. On the rendered
   * path the count is this number, never `seen.size` (all markets). Absent =
   * the pre-change all-market count, byte for byte.
   */
  inMarketAnswered?: number,
  /**
   * REEA-1329 — distinct cross-market-only retailers on the rendered shelf
   * (retailers with no in-market row at all). Reported separately ("M ship
   * from abroad") and never folded into "N carry this". Absent = no clause.
   */
  crossMarketOnly?: number,
): string {
  if (notes.length === 0) return "";
  const blockedSet = new Set(blocked);
  let answered = 0;
  let empty = 0;
  let failed = 0;
  let similar = 0;
  let unavailable = 0;
  for (const n of notes) {
    if (quarantined.has(n.merchant)) {
      unavailable += 1;
      continue;
    }
    if (blockedSet.has(n.merchant)) {
      failed += 1;
      continue;
    }
    // REEA-1238 AC 7B-4 — a lane whose offers RENDERED did answer, even when
    // its note carries an error (a partial hop, or a labeled last-seen row).
    // It counts as answered, never as failed, so the aggregate "N failed" can
    // never exceed the lanes the "No response from" sentence names.
    // REEA-1247 AC1 — on a zero-offer page nothing rendered on the shelf, so
    // `seen` (which may still hold related-band rows) cannot speak for it.
    if (!zeroShelf && seen.has(n.merchant)) {
      answered += 1;
      continue;
    }
    if (n.error) failed += 1;
    else if (n.hits > 0) {
      // REEA-1294 — a lane that answered but whose rows are not on the
      // rendered shelf is not a carrier the page can promise. It had items,
      // none of which reached the shelf, so it belongs in `similar`.
      if (zeroShelf || renderedProvided) similar += 1;
      else answered += 1;
    } else empty += 1;
  }
  // REEA-1294 AC1 — the aggregate count and the "Prices from" sentence must
  // name the SAME population. The sentence is built from `seen`, so the count
  // is `seen` too; otherwise "9 carry this" could sit above one card while the
  // sentence named four merchants.
  if (renderedProvided && !zeroShelf) answered = seen.size;
  // REEA-1312 — a quarantined lane is not a comparison lane this page can
  // render, so it leaves the "N stores checked" denominator. The honest bucket
  // below still states how many were temporarily unavailable, so the smaller
  // head is explained rather than silently shrunk.
  const checked = Math.max(0, notes.length - unavailable);
  // "carries this exact model" only when the query names one (a model-number
  // identity token) and is NOT a category query. `ps5` carries a digit but is
  // a platform class ("2 carry this"), while `fold 7` is a model ("1 carries
  // this exact model").
  const q = query ?? "";
  const exact = categoryIntent(q) === null && modelIdentityTokens(q).length > 0;
  // REEA-1261 AC-2 — the exact-model sentence counts the exact-model CARDS
  // the shelf renders, not the lanes that answered the phrase. A Razer V3
  // row answers "keychron v3 max" as a lane but carries a different brand.
  // REEA-1329 — on the rendered path a generic "N carry this" counts the
  // distinct IN-MARKET carriers the shelf paints (PM ruling: a cross-market
  // row cannot deliver in Kuwait, so it must not be promised); the
  // exact-model wording keeps its card semantic, so it stays `answered`.
  const carrierCount =
    renderedProvided && !zeroShelf && typeof inMarketAnswered === "number"
      ? Math.max(0, inMarketAnswered)
      : answered;
  const carriesCount =
    exact && typeof exactModelCards === "number"
      ? Math.max(0, exactModelCards)
      : carrierCount;
  if (ar) {
    // Arabic count agreement: 1/2 take their own forms, 3–10 take the plural
    // (متاجر), 11–99 the singular accusative (متجرًا). Same rule on the
    // answering side so the line reads as Arabic, not as a number stamp.
    const head =
      checked === 1
        ? "تم فحص متجر واحد"
        : checked === 2
          ? "تم فحص متجرين"
          : checked <= 10
            ? `تم فحص ${checked} متاجر`
            : `تم فحص ${checked} متجرًا`;
    const target = exact ? "هذا الطراز بالتحديد" : "هذا";
    const renderedSomethingAr = renderedProvided && !zeroShelf && seen.size > 0;
    const carries =
      carriesCount === 0
        ? renderedSomethingAr
          ? `لا أحد يوفّر ${target} في الكويت`
          : `لا أحد يوفّر ${target}`
        : carriesCount === 1
          ? `متجر واحد يوفّر ${target}`
          : carriesCount === 2
            ? `متجران يوفّران ${target}`
            : carriesCount <= 10
              ? `${carriesCount} متاجر توفّر ${target}`
              : `${carriesCount} متجر يوفّر ${target}`;
    const parts = [head, carries];
    if (typeof crossMarketOnly === "number" && crossMarketOnly > 0) {
      // REEA-1329 — the cross-market rows are reported as their own honest
      // bucket: they carry a price but ship from abroad, so they are never
      // folded into the Kuwait "carry this" count.
      parts.push(
        crossMarketOnly === 1
          ? "متجر واحد يشحن من الخارج"
          : crossMarketOnly === 2
            ? "متجران يشحنان من الخارج"
            : crossMarketOnly <= 10
              ? `${crossMarketOnly} متاجر تشحن من الخارج`
              : `${crossMarketOnly} متجرًا يشحن من الخارج`,
      );
    }
    if (similar > 0) {
      // REEA-1247 AC1 — what those non-rendering lanes actually returned.
      parts.push(
        similar === 1
          ? "متجر واحد لديه عناصر مشابهة، لا مطابقة"
          : similar === 2
            ? "متجران لديهما عناصر مشابهة، لا مطابقة"
            : similar <= 10
              ? `${similar} متاجر لديها عناصر مشابهة، لا مطابقة`
              : `${similar} متجرًا لديها عناصر مشابهة، لا مطابقة`,
      );
    }
    if (failed > 0) parts.push(`لم يستجب ${failed}`);
    if (unavailable > 0) {
      // REEA-1312 — Arabic count agreement on the honest bucket.
      parts.push(
        unavailable === 1
          ? "متجر واحد غير متاح مؤقتًا"
          : unavailable === 2
            ? "متجران غير متاحين مؤقتًا"
            : unavailable <= 10
              ? `${unavailable} متاجر غير متاحة مؤقتًا`
              : `${unavailable} متجرًا غير متاح مؤقتًا`,
      );
    }
    if (empty > 0 && (answered > 0 || failed > 0)) parts.push(`${empty} بلا مطابقة`);
    return `${parts.join(" · ")}.`;
  }
  const head = checked === 1 ? "1 store checked" : `${checked} stores checked`;
  const carryBase = exact ? "this exact model" : "this";
  // REEA-1709 AC4 — the bare "none carry this" is a zero-rendered claim. When
  // the page DOES render cards but none of them is an in-market carrier, the
  // sentence names the market ("none carry this in Kuwait") and the
  // "ships from abroad" clause below accounts for the rendered foreign rows.
  const renderedSomething = renderedProvided && !zeroShelf && seen.size > 0;
  const carries =
    carriesCount === 0
      ? renderedSomething
        ? `none carry ${carryBase} in Kuwait`
        : `none carry ${carryBase}`
      : carriesCount === 1
        ? `1 carries ${carryBase}`
        : `${carriesCount} carry ${carryBase}`;
  const parts = [head, carries];
  if (typeof crossMarketOnly === "number" && crossMarketOnly > 0) {
    // REEA-1329 — a cross-market row carries a price but ships from abroad;
    // it is its own honest bucket, never a Kuwait "carry this" carrier.
    parts.push(
      crossMarketOnly === 1
        ? "1 ships from abroad"
        : `${crossMarketOnly} ship from abroad`,
    );
  }
  if (similar > 0) {
    // REEA-1247 AC1 — what those non-rendering lanes actually returned.
    parts.push(
      similar === 1
        ? "1 store had similar items, none matched"
        : `${similar} stores had similar items, none matched`,
    );
  }
  if (failed > 0) parts.push(`${failed} failed`);
  if (unavailable > 0) parts.push(`${unavailable} temporarily unavailable`);
  if (empty > 0 && (answered > 0 || failed > 0)) parts.push(`${empty} empty`);
  return `${parts.join(" · ")}.`;
}

export function coverageParts(
  notes: LiveSearchResult["notes"],
  locale?: "en" | "ar",
  rendered?: readonly NormalizedProduct[],
  /**
   * REEA-1078 AC9 — merchants whose zone the reachability record says is
   * blocked from this egress right now. Empty/absent = the pre-AC9 sentence,
   * byte for byte.
   */
  unreachable?: readonly string[],
  /**
   * REEA-1143 — the shopper's query, used ONLY to pick the aggregate wording
   * ("carries this exact model" vs "carries this"). Absent = the generic
   * wording; no query text ever appears in the sentence.
   */
  query?: string,
  /**
   * REEA-1247 AC1/AC2 — true when the primary shelf renders ZERO offers even
   * though the painted set may still hold related-band rows. The caller passes
   * the shelf truth explicitly because `rendered` also feeds the related band
   * (REEA-964): without this flag a zero-offer page named related-band
   * merchants under "Prices from" above a "0 retailer offers" count line.
   */
  shelfEmpty?: boolean,
  /**
   * REEA-1261 AC-2 — the exact-model cards the shelf renders (see
   * coverageAggregateText). Absent = the pre-change lane-based count.
   */
  exactModelCards?: number,
  /**
   * REEA-1312 — the request-time lane quarantine (see LaneQuarantine). A lane
   * below the weekly-success floor that also failed THIS run is named in the
   * honest "Temporarily unavailable" bucket, excluded from the "N carry this"
   * denominator and from the "failed" count, and given its re-check date.
   * Absent = the pre-change sentence, byte for byte.
   */
  quarantine?: LaneQuarantine,
  /**
   * REEA-1329 (PM ruling, [REEA-1324](/REEA/issues/REEA-1324)) — the market
   * the page speaks for. "N carry this" counts only distinct carriers IN this
   * market; a row whose storefront currency is another market (a Saudi SAR row
   * on a Kuwait search) is reported separately as "M ship from abroad".
   * Absent = Kuwait (the served default). `null` = the explicit ALL view, where
   * every offer is in scope. Absent stays byte-for-byte compatible for callers
   * whose offers carry no known foreign currency.
   */
  market?: CountryCode | null,
  /**
   * REEA-1447 AC-2 — the dispatched lanes that answered NOTHING on this serve
   * (a must-carry or zero-success lane whose live note is a failure). They are
   * excluded from the "N stores checked" denominator and from "N failed", and
   * counted in the honest "temporarily unavailable" bucket — the named-miss
   * line above the ledger says which lane is missing and why it matters.
   * Absent = the pre-change sentence, byte for byte.
   */
  missed?: readonly string[],
): CoveragePart[] {
  const ordered = [...notes].sort(
    (a, b) => coverageRank(a.merchant) - coverageRank(b.merchant),
  );
  const ar = locale === "ar";
  // REEA-1247 — a zero-offer page is the state where "N carry this" must not
  // be claimed from notes alone. It also covers the legacy `rendered === []`
  // shape (no painted set at all).
  const zeroShelf = rendered !== undefined && (rendered.length === 0 || shelfEmpty === true);
  const unreachableSet = new Set(unreachable ?? []);
  const failed: string[] = [];
  const answered: string[] = [];
  /* REEA-1068 D1 — lanes that answered the query but kept zero offers. On a
     zero-row page this is the second half of "why is the shelf empty"; it
     stays unnamed everywhere else (REEA-574 R1's success-but-empty rule). */
  const answeredEmpty: string[] = [];
  // REEA-1078 AC9 — the blocked set is derived FIRST so the zero-row branch
  // below can still speak: a blocked lane is the reason the shelf is empty,
  // and "0 results" with no explanation is exactly the defect this AC names.
  // A lane whose offers rendered (or, notes-only, that answered with rows)
  // disproves the record and keeps today's sentence untouched.
  const seen = new Set<string>();
  if (rendered) {
    for (const p of rendered) for (const o of p.offers) seen.add(o.merchant);
  }
  // REEA-1329 — split the painted carrier set by market. A merchant counts as
  // an in-market carrier only when at least one of its painted offers is
  // priced in the page market's own currency: a row quoted in AED/SAR/EGP is
  // a foreign listing however its adapter tags it (live BinSina answers AED
  // on a Kuwait search), so it cannot be promised as a Kuwait carrier. The
  // market tag is never guessed; the CURRENCY is the storefront's own stamp,
  // which is exactly what the shopper pays in. Cross-market-only merchants are
  // the ones with no in-market row at all.
  const scope: CountryCode | null = market === undefined ? "KW" : market;
  const scopeCurrency = scope === null ? null : currencyForCountry(scope);
  const inMarketSeen = new Set<string>();
  if (rendered) {
    for (const p of rendered) {
      for (const o of p.offers) {
        const currency = typeof o.currency === "string" ? o.currency.trim().toUpperCase() : "";
        if (scopeCurrency === null || currency === "" || currency === scopeCurrency) {
          inMarketSeen.add(o.merchant);
        }
      }
    }
  }
  const crossMarketOnly = [...seen].filter((m) => !inMarketSeen.has(m)).length;
  // REEA-1312 — the quarantine gate. A lane is excluded from THIS page's
  // comparison population only when BOTH facts hold: its measured rolling
  // week is below the 50% floor, and its own live note for this run is a
  // failure with no painted row. A lane that answered this run (including a
  // labeled last-seen fill that still painted) keeps its normal place, so
  // live evidence always wins over a weekly statistic.
  const quarantineNames = new Set([
    ...(quarantine?.lanes ?? []).map((l) => l.merchant),
    // REEA-1447 — a must-carry / zero-success lane that answered nothing on
    // THIS serve leaves the comparison population exactly like a weekly
    // quarantine does, so "N stores checked" cannot include it.
    ...(missed ?? []),
  ]);
  const quarantined = new Set<string>();
  for (const n of ordered) {
    if (!quarantineNames.has(n.merchant)) continue;
    if (!n.error) continue;
    if (!zeroShelf && seen.has(n.merchant)) continue;
    quarantined.add(n.merchant);
  }
  const blocked: string[] = [];
  // REEA-1207 AC 7B-4 — a note whose cause is a BLOCKED settle (no usable
  // payload from any hop, `blocked:` prefix from the shared settle point) is
  // named in the same UNREACHABLE sentence as a zone-recorded lane: the lane
  // was dispatched and produced nothing usable, so it is not "no match".
  // A lane that answered with zero rows carries no error and stays in
  // `answeredEmpty` ("No match at …") — the distinction the AC requires.
  for (const n of ordered) {
    if (seen.has(n.merchant)) continue;
    // REEA-1312 — a quarantined lane gets ONE statement (the temporarily
    // unavailable bucket), never a second "Unreachable" one.
    if (quarantined.has(n.merchant)) continue;
    const zoneBlocked = unreachableSet.has(n.merchant);
    const blockedCause = typeof n.error === "string" && n.error.startsWith("blocked:");
    // REEA-1221 — a lane that simply did not settle inside the served
    // completion budget is NOT proven unreachable: it is still being checked,
    // and the follow-up feed replaces this first paint with the converged
    // answer (measured 2026-11-26: the first paint named Lulu, Ounass and Next
    // Store "Unreachable" while the same run's converged snapshot had all three
    // answering). Only a real blocked cause or a zone record may claim the word.
    const budgetMiss =
      typeof n.error === "string" && /completion budget/i.test(n.error);
    if (budgetMiss) continue;
    // REEA-1221 — a lane that answered this run (rows parsed, no error)
    // disproves a stale zone record: the /api/echo tripwire probes PLAIN hops,
    // so a lane whose collector clears the challenge through a browser or a
    // relay still records as a blocked zone. The run's own answer wins.
    if (n.hits > 0 && !n.error) continue;
    if (!zoneBlocked && !blockedCause) continue;
    blocked.push(n.merchant);
  }
  const parts: CoveragePart[] = [];
  // REEA-1143 — the aggregate statement leads every results page: the scale
  // of the live run first (counts only), then the named lane detail. A thin
  // page can no longer hide that twenty-two stores were checked for one
  // carrier; a zero page can no longer read as a shallow miss.
  // REEA-1238 AC 7B-4 — the aggregate reads the SAME `seen` set the named
  // sentences read, so "N failed" can never exceed the lanes the "No response
  // from" sentence names: a lane that errored but still rendered prices counts
  // as answered, not failed.
  const aggregate = coverageAggregateText(
    ordered,
    blocked,
    seen,
    ar,
    query,
    zeroShelf,
    exactModelCards,
    rendered !== undefined,
    quarantined,
    inMarketSeen.size,
    crossMarketOnly,
  );
  if (aggregate !== "") parts.push({ kind: "text", value: aggregate });
  const sentence = (next: CoveragePart[]) => {
    if (parts.length > 0) parts.push({ kind: "text", value: " " });
    parts.push(...next);
  };
  // REEA-1372 — cross-market honesty in one plain sentence. When every
  // painted offer is priced in another market's currency (a Saudi SAR row on
  // a Kuwait search), the page states that no Kuwait retailer answered
  // instead of letting the aggregate's "none carry this" imply the Kuwait
  // search found nothing. The foreign rows keep their own labelled rows; this
  // sentence explains why the shelf is not a Kuwait result set.
  if (rendered && !zeroShelf && inMarketSeen.size === 0 && seen.size > 0) {
    sentence([
      {
        kind: "text",
        value: ar ? "لم يجب أي متجر كويتي." : "No Kuwait retailer answered.",
      },
    ]);
  }
  // REEA-1312 AC1/AC5 — the honest bucket NAMES the quarantined lanes and
  // states the re-check date, so a board reader on the served head can see
  // which lanes left the comparison population and when they are reviewed.
  // This is one statement per lane: a quarantined lane is removed from the
  // "Unreachable" and "No response" halves below, never named twice.
  if (quarantined.size > 0) {
    const names = [...quarantined].sort(
      (a, b) => coverageRank(a) - coverageRank(b),
    );
    const recheck = quarantine?.recheckAt;
    sentence([
      {
        kind: "text",
        value: ar ? "غير متاح مؤقتًا: " : "Temporarily unavailable: ",
      },
      { kind: "names", names, ar },
      {
        kind: "text",
        value: recheck
          ? ar
            ? ` (إعادة الفحص ${recheck}).`
            : ` (re-check ${recheck}).`
          : ".",
      },
    ]);
  }
  // AC9 — shopper copy only: no status code, no adapter internals.
  if (blocked.length > 0) {
    sentence([
      { kind: "text", value: ar ? "تعذّر الوصول إلى " : "Unreachable: " },
      { kind: "names", names: blocked, ar },
      { kind: "text", value: "." },
    ]);
  }
  if (rendered) {
    if (zeroShelf) {
      // REEA-574 rev 1 (R1) still hides the CONTRIBUTOR half on a zero-row
      // page — there are no rendered prices to vouch for, so "Prices from …"
      // would phantom a merchant above an empty shelf. REEA-1068 D1 changes
      // the failure half: a bare "No match found" for a stocked product is a
      // lie of omission, so the lanes that errored (and the lanes that
      // answered with nothing) are named as the reason the shelf is empty.
      // AC9's unreachable sentence rides the same branch for the same reason.
      // REEA-1247 AC2 — this branch now also covers a page that paints
      // related-band rows: those are suggestions, not shelf prices, so their
      // merchants are not named under "Prices from".
      for (const n of ordered) {
        if (quarantined.has(n.merchant)) continue;
        if (n.error) failed.push(n.merchant);
        else if (n.hits === 0) answeredEmpty.push(n.merchant);
      }
      // A genuine zero (every lane answered, all with nothing) needs no lane
      // list — the empty state already says "no match". The empty-answer half
      // is only the second half of an EXPLANATION: it rides a page where at
      // least one lane could not answer, and names what the rest did.
      if (failed.length === 0) answeredEmpty.length = 0;
    } else {
      // Contributor set from the rows actually on screen, in fixed adapter order.
      answered.push(
        ...[...seen].sort((a, b) => coverageRank(a) - coverageRank(b)),
      );
      // A merchant whose offers rendered DID answer — never also a gap.
      for (const n of ordered) {
        if (quarantined.has(n.merchant)) continue;
        if (n.error && !seen.has(n.merchant)) failed.push(n.merchant);
      }
    }
  } else {
    // Notes-only fallback (server diagnostics): kept-hits count is the row count.
    for (const n of ordered) {
      if (quarantined.has(n.merchant)) continue;
      if (n.error) failed.push(n.merchant);
      else if (n.hits > 0) answered.push(n.merchant); // success-but-empty: unnamed
    }
  }
  // A lane spoken for as UNREACHABLE is not ALSO reported as "no response":
  // one honest statement per lane.
  const blockedSet = new Set(blocked);
  for (let i = failed.length - 1; i >= 0; i--) {
    if (blockedSet.has(failed[i])) failed.splice(i, 1);
  }
  for (let i = answeredEmpty.length - 1; i >= 0; i--) {
    if (blockedSet.has(answeredEmpty[i])) answeredEmpty.splice(i, 1);
  }
  // REEA-279: the sentence shapes live in the static table so the stamp
  // matches the shell language; EN keeps the exact figures it had before.
  if (ar) {
    // REEA-1069 — the signed AR/RTL checklist names this sentence verbatim:
    // "الأسعار من … . لم تستجب … هذه المرة." Responders first, then the
    // non-responders, both with isolated Latin retailer names.
    if (answered.length > 0)
      sentence([
        { kind: "text", value: "الأسعار من " },
        { kind: "names", names: answered, ar },
        { kind: "text", value: "." },
      ]);
    if (failed.length > 0)
      sentence([
        { kind: "text", value: "لم تستجب " },
        { kind: "names", names: failed, ar },
        { kind: "text", value: " هذه المرة." },
      ]);
    // REEA-1068 D1 — the empty answer half, zero-row pages only.
    if (answeredEmpty.length > 0)
      sentence([
        { kind: "text", value: "لا توجد مطابقة لدى " },
        { kind: "names", names: answeredEmpty, ar },
        { kind: "text", value: "." },
      ]);
    return parts;
  }
  if (failed.length > 0)
    // REEA-468 G3 (PM copy decision): short-form scans faster at the grid
    // slot — "No response from X" pairs with the coupon badge as its
    // counterpart, instead of the longer sentence.
    sentence([
      { kind: "text", value: "No response from " },
      { kind: "names", names: failed, ar },
      { kind: "text", value: "." },
    ]);
  // REEA-1068 D1 — a lane that answered the query with zero offers is named
  // as the empty half of the explanation on a zero-row page. Everywhere else
  // it stays unnamed (REEA-574 R1's success-but-empty rule).
  if (answeredEmpty.length > 0)
    sentence([
      { kind: "text", value: "No match at " },
      { kind: "names", names: answeredEmpty, ar },
      { kind: "text", value: "." },
    ]);
  if (answered.length > 0)
    sentence([
      { kind: "text", value: "Prices from " },
      { kind: "names", names: answered, ar },
      { kind: "text", value: "." },
    ]);
  return parts;
}

/** Plain-text form of the same sentence (diagnostics/tests). */
export function coverageLine(
  notes: LiveSearchResult["notes"],
  locale?: "en" | "ar",
  rendered?: readonly NormalizedProduct[],
  unreachable?: readonly string[],
  query?: string,
  shelfEmpty?: boolean,
  exactModelCards?: number,
  quarantine?: LaneQuarantine,
  market?: CountryCode | null,
  missed?: readonly string[],
): string {
  return coverageParts(notes, locale, rendered, unreachable, query, shelfEmpty, exactModelCards, quarantine, market, missed)
    .map((p) => (p.kind === "text" ? p.value : summarizeNames(p.names, p.ar)))
    .join("");
}

/** Plain-text name list: "Xcite" / "Xcite and Blink" / "Xcite, Blink and Eureka". */
function joinNames(names: string[], ar = false): string {
  if (names.length <= 1) return names.join("");
  // REEA-1069 / signed AR checklist A5: the Arabic sentence joins every name
  // with " و" (no Latin commas), matching the designed
  // "الأسعار من Xcite وEureka وWibi." verbatim. English keeps its list comma.
  if (ar) return names.join(" و");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * REEA-1069 — the Direction A partial-response status must stay ONE calm
 * inline line at 375. The live rotation now has ~20 adapters, so listing every
 * name produced an 8-line band above the first price. Name up to three
 * responders / three non-responders and summarise the rest ("and N more" /
 * "وN أخرى"): still honest about who answered and who did not, still a single
 * neutral container, no invented names.
 */
function summarizeNames(names: string[], ar = false, max = 3): string {
  if (names.length <= max) return joinNames(names, ar);
  const shown = names.slice(0, max);
  const rest = names.length - max;
  return `${shown.join(ar ? " و" : ", ")}${ar ? ` و${rest} أخرى` : ` and ${rest} more`}`;
}

/** REEA-488 item 2 — per-merchant coupon coverage rolled up over the notes
 *  of many snapshots (one weekly export). Merchants sum across snapshots in
 *  the fixed adapter order; `coverage` is couponOffers/offers, null when the
 *  merchant kept no offers at all in the window. */
export interface MerchantCouponCoverage {
  merchant: string;
  offers: number;
  couponOffers: number;
  coverage: number | null;
}

export function aggregateCouponCoverage(
  noteSets: Iterable<LiveSearchResult["notes"]>,
): MerchantCouponCoverage[] {
  const totals = new Map<string, { offers: number; couponOffers: number }>();
  for (const notes of noteSets) {
    for (const n of notes) {
      const t = totals.get(n.merchant) ?? { offers: 0, couponOffers: 0 };
      t.offers += n.hits;
      t.couponOffers += n.coupons ?? 0;
      totals.set(n.merchant, t);
    }
  }
  return [...totals.entries()]
    .sort((a, b) => coverageRank(a[0]) - coverageRank(b[0]))
    .map(([merchant, t]) => ({
      merchant,
      offers: t.offers,
      couponOffers: t.couponOffers,
      coverage: t.offers > 0 ? t.couponOffers / t.offers : null,
    }));
}

/** REEA-488 metrics — alternatives fill rate over served products: one entry
 *  per snapshot's product list, counted as simple weekly numbers (AC: the
 *  non-empty rate on the top queries). */
export interface AlternativesFill {
  productsSeen: number;
  productsWithAlternatives: number;
  nonEmptyRate: number | null;
}

export function aggregateAlternativesFill(
  productSets: Iterable<NormalizedProduct[]>,
): AlternativesFill {
  let seen = 0;
  let filled = 0;
  for (const products of productSets) {
    for (const p of products) {
      seen += 1;
      if (p.alternatives.length > 0) filled += 1;
    }
  }
  return { productsSeen: seen, productsWithAlternatives: filled, nonEmptyRate: seen > 0 ? filled / seen : null };
}

/* REEA-793 — B1 device-first lead + B2 Kuwait coverage honesty. Pure helpers
   shared by the serve-time guard (live-search.ts) and the results shell
   (ResultsClient.tsx); same dependency-light contract as the rest of this
   module (relevance.ts is pure string logic, browser-safe). */

/** The Kuwait-primary retailers the coverage status speaks for (REEA-793 B2).
 *  Fixed list, mirrors the COVERAGE_ORDER head — a plain name list, no
 *  registry, so a merchant is counted only when its OWN live offers actually
 *  rendered.
 *
 *  REEA-1770 — Jarir left the list with its Saudi storefront (Recovery Plan
 *  §2.5). It is a DISABLED lane, so it can never answer a serve; keeping it
 *  here would let a served page read "no Kuwait answer yet" while three
 *  Kuwait-primary lanes had in fact answered. */
export const KUWAIT_PRIMARY_MERCHANTS: readonly string[] = [
  "Xcite",
  "Eureka",
  "Sultan Center",
];

/** REEA-793 B1 — does the QUERY itself carry device intent (brand+model
 *  shape)? Same predicates the client tier gate and the ranker use, applied
 *  to the query string: a curated brand word or a model-code token. Accessory
 *  queries (case, charger) never carry device intent and pass untouched. */
export function queryHasDeviceIntent(query: string): boolean {
  return titleHasDeviceIntent(query) || curatedBrandInTitle(query) !== null;
}

export interface DeviceLeadFlags {
  /** Device-intent query, zero device rows rendered, ≥1 accessory rendered. */
  deviceLeadPending: boolean;
  /** Zero Kuwait-primary hits among rendered rows, fallback rows rendered. */
  kuwaitPendingStatus: boolean;
}

/** REEA-793 — derive BOTH honesty flags from the same offer state the page
 *  renders. Pure: no fetches, no clocks, no env — the flags are a function of
 *  (query, rendered products) so a cached snapshot re-derives identically and
 *  the flags can never disagree with what is actually on screen. An empty
 *  rendered set flags neither (the provisional-zero skeleton owns that state,
 *  REEA-437 grammar). REEA-835 — `kuwaitPendingStatus` keys on the rendered
 *  set alone (ANY query: a non-device first paint must be able to say "no
 *  Kuwait answer yet" too); `deviceLeadPending` keeps its device-intent gate
 *  because its pending row only makes sense under device intent. */
export function deviceLeadFlags(
  query: string,
  products: readonly NormalizedProduct[],
): DeviceLeadFlags {
  if (products.length === 0) {
    return { deviceLeadPending: false, kuwaitPendingStatus: false };
  }
  const deviceIntent = queryHasDeviceIntent(query);
  let devices = 0;
  let accessories = 0;
  let kuwait = false;
  for (const p of products) {
    if (isAccessoryTitle(p.title)) accessories += 1;
    else devices += 1;
    if (!kuwait) {
      for (const o of p.offers) {
        if (KUWAIT_PRIMARY_MERCHANTS.includes(o.merchant)) {
          kuwait = true;
          break;
        }
      }
    }
  }
  return {
    // Device offer missed the budget: accessories rendered, devices did not.
    deviceLeadPending: deviceIntent && devices === 0 && accessories > 0,
    // Kuwait-primary missed the budget: fallback offers rendered, none of the
    // four Kuwait-primary merchants has a single rendered offer.
    kuwaitPendingStatus: kuwait === false,
  };
}

/** REEA-793 B1 — re-head a snapshot so the matching device-family offer
 *  leads: device rows (non-accessory titles) first, everything else keeping
 *  its stored order behind them. Only meaningful under a device-intent
 *  query; plain and accessory queries pass through unchanged. Pure and
 *  idempotent (stable two-pass partition, same contract as narrowSkuLead):
 *  a snapshot narrowed twice reads identical, so a memo hit of an
 *  already-narrowed snapshot cannot drift. When NO device row rendered the
 *  stored order stands — the pending-row flag above carries the honesty
 *  state, the list is never re-ranked into a fake device lead. */
export function deviceLeadSnap<T extends { title: string }>(
  query: string,
  products: readonly T[],
): T[] {
  if (!queryHasDeviceIntent(query)) return [...products];
  return narrowDeviceLead(query, products, (p) => !isAccessoryTitle(p.title));
}

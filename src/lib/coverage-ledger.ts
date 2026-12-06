/**
 * REEA-1749 — the ONE coverage ledger every shopper surface renders.
 *
 * The served results page, its summary/details block, the collection strip,
 * the 1280 rail and `/price-drops` used to fold their own population and
 * publish mutually inconsistent counts for the same live run (28 CHECKED above
 * a 20-store roster; 15+13+1 = 29 against 28; "20 of 20 stores answered" above
 * "7 ANSWERED"; a card printing "0 retailers" above three rendered rows).
 *
 * This module is the single fold. It takes the run's own live notes and the
 * exact card population the document paints and partitions every dispatched
 * lane into exactly ONE bucket:
 *
 *   CHECKED = ANSWERED + NO_OFFER + FAILED + UNAVAILABLE + EMPTY
 *
 * with COLLECTING kept outside CHECKED while the run is still in flight. The
 * invariant is enforced by `reconciles` and asserted by callers/tests.
 *
 * Definitions (all derived from live evidence, never a bundled catalogue):
 *  - ANSWERED: a lane whose own offer rows render LIVE on this page. A lane
 *    whose only rendered rows are stored/last-seen (`fromSnapshot`) is NOT
 *    answered (REEA-1749 AC4); it is UNAVAILABLE and its row keeps its own
 *    collection stamp.
 *  - NO_OFFER: the lane answered live but returned candidates that none of
 *    this page's cards paint ("similar items, none matched").
 *  - FAILED: the lane errored, or never produced a note after the run settled.
 *  - UNAVAILABLE: a must-carry / zero-success / quarantined lane that answered
 *    nothing this run, or a lane whose only rendered row is a last-good fill.
 *  - EMPTY: the lane answered live with zero offers.
 *  - COLLECTING: the lane has no note yet and the run is still in flight.
 *
 * A lane named Unreachable / not-reached is a FAILED lane that is also on the
 * egress reachability record; because ANSWERED wins over every failure bucket,
 * such a lane can never have a live rendered row on the same page.
 *
 * Pure and client-safe: no React, no I/O, no store. The server builds the
 * ledger from the same painted cards the document carries; the client re-folds
 * it from the same snapshot through this same function, so the served document
 * and the hydrated view cannot disagree.
 */
import type { CountryCode } from "@/lib/country";
import { currencyForCountry } from "@/lib/country";
import type { NormalizedProduct } from "@/types/product";
import type { CoveragePart, LiveSearchResult } from "@/lib/collect/coverage";
import { COVERAGE_ORDER } from "@/lib/collect/coverage";
import { HOME_MARKET } from "@/lib/market";
import { visibleShelfOffers } from "@/lib/results-offers";

export type CoverageBucket =
  | "answered"
  | "noOffer"
  | "failed"
  | "unavailable"
  | "empty"
  | "collecting";

export interface CoverageLedgerRow {
  merchant: string;
  bucket: CoverageBucket;
  /** A live offer row of this lane paints on the page. */
  renderedLive: boolean;
  /** Only a stored/last-seen row of this lane paints on the page. */
  storedOnly: boolean;
  /** At least one live rendered row is priced in the page's own market. */
  inMarket: boolean;
  /** The lane's note carried an error this run. */
  errored: boolean;
}

export interface CoverageLedger {
  rows: CoverageLedgerRow[];
  /** The dispatched roster this serve published (fixed adapter order). */
  roster: string[];
  rosterCount: number;
  /** Lanes with a settled bucket. CHECKED is their sum. */
  checked: number;
  answered: number;
  noOffer: number;
  failed: number;
  unavailable: number;
  empty: number;
  collecting: number;
  /** Distinct answered lanes with at least one in-market (KWD) live row. */
  inMarketAnswered: number;
  /** Answered lanes whose live rows are all cross-market (ship from abroad). */
  crossMarketOnly: number;
  /** FAILED lanes that are also named on the egress reachability record. */
  unreachable: string[];
  answeredMerchants: string[];
  noOfferMerchants: string[];
  failedMerchants: string[];
  unavailableMerchants: string[];
  emptyMerchants: string[];
  collectingMerchants: string[];
  /**
   * CHECKED === ANSWERED + NO_OFFER + FAILED + UNAVAILABLE + EMPTY and
   * CHECKED + COLLECTING === rosterCount. False is a bug, never a state.
   */
  reconciles: boolean;
  /** The ledger is terminal (no lane still collecting). */
  settled: boolean;
}

export interface CoverageLedgerInput {
  /** The run's own live notes (the same notes the shelf was built from). */
  notes: LiveSearchResult["notes"];
  /** The exact cards this document paints (primary shelf + labelled rail). */
  renderedCards?: readonly NormalizedProduct[];
  /** Dispatched roster from the server render (COVERAGE_ORDER minus retired). */
  roster?: readonly string[];
  /** Zone-recorded blocked lanes from this egress (reachability record). */
  unreachable?: readonly string[];
  /** Must-carry / zero-success lanes the server published for this serve. */
  missed?: readonly string[];
  /** Lanes below the measured weekly floor that failed this run. */
  quarantine?: readonly string[];
  /** The page's market scope; undefined = Kuwait (the served default). */
  market?: CountryCode | null;
  /** True when the primary shelf paints no card (recovery/related only). */
  shelfEmpty?: boolean;
  /**
   * REEA-1689 — the snapshot IS the last-good stored shelf (the collection
   * could not answer inside its window). Its rendered rows are stored, not
   * live answers, so they are UNAVAILABLE and never counted ANSWERED
   * (REEA-1749 AC4). Absent = a live answer.
   */
  storedShelf?: boolean;
}

function orderRank(merchant: string): number {
  const i = COVERAGE_ORDER.indexOf(merchant as (typeof COVERAGE_ORDER)[number]);
  return i < 0 ? COVERAGE_ORDER.length : i;
}

function norm(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Fold the exact rendered merchant population (live vs stored-only, in-market
 * vs cross-market) from the cards the document paints. Uses the card's own
 * visible-offer projection (`visibleShelfOffers`), the same one the renderer
 * and the answered counter read, so the ledger cannot describe rows the page
 * does not carry.
 */
export function renderedCoverageOf(
  cards: readonly NormalizedProduct[],
  country: CountryCode | null | undefined,
  storedShelf = false,
): {
  live: string[];
  storedOnly: string[];
  inMarket: string[];
} {
  const view = country === undefined ? HOME_MARKET : country;
  // The page market's own currency is the ONE in-market stamp (REEA-1329):
  // a row priced in AED/SAR/EGP is a foreign listing even when its adapter
  // tags the lane as Kuwait-serving. An unknown/empty currency is kept as the
  // pre-change local fallback (never guessed as foreign).
  const scopeCurrency = view === null ? null : currencyForCountry(view);
  const live = new Set<string>();
  const stored = new Set<string>();
  const inMarket = new Set<string>();
  for (const card of cards) {
    const projection = visibleShelfOffers(card, view);
    for (const row of projection.cardRows) {
      const name = (row.merchant ?? "").trim() || card.productId;
      if (!name) continue;
      const key = norm(name);
      // REEA-1689 — a last-good stored SHELF stamps every row stored even when
      // the row itself carries no `fromSnapshot`; it is not a live answer.
      if (storedShelf || row.fromSnapshot) stored.add(key);
      else live.add(key);
      const currency = typeof row.currency === "string" ? row.currency.trim().toUpperCase() : "";
      if (scopeCurrency === null || currency === "" || currency === scopeCurrency) {
        inMarket.add(key);
      }
    }
  }
  return {
    live: [...live],
    storedOnly: [...stored].filter((key) => !live.has(key)),
    inMarket: [...inMarket].filter((key) => live.has(key)),
  };
}

/**
 * Build the one ledger. Deterministic: fixed adapter order, no clock, no
 * fetch. Every lane in the roster (plus any note the run carries) lands in
 * exactly one bucket.
 */
export function buildCoverageLedger(input: CoverageLedgerInput): CoverageLedger {
  const rendered = input.renderedCards ? renderedCoverageOf(input.renderedCards, input.market, input.storedShelf === true) : { live: [], storedOnly: [], inMarket: [] };
  const liveSet = new Set(rendered.live.map(norm));
  const storedSet = new Set(rendered.storedOnly.map(norm));
  const inMarketSet = new Set(rendered.inMarket.map(norm));
  const unavailablePolicy = new Set([...(input.missed ?? []), ...(input.quarantine ?? [])].map(norm));
  const unreachableSet = new Set((input.unreachable ?? []).map(norm));

  // Roster: the server-published dispatch list. Any note-only merchant is
  // appended (still a lane this run queried), so the ledger never drops live
  // evidence; the published roster is the ceiling AC1 measures.
  const roster: string[] = [];
  const seenLane = new Set<string>();
  const addLane = (name: string) => {
    const key = norm(name);
    if (!key || seenLane.has(key)) return;
    seenLane.add(key);
    roster.push(name.trim());
  };
  for (const name of input.roster ?? []) addLane(name);
  for (const note of input.notes) addLane(note.merchant);
  roster.sort((a, b) => orderRank(a) - orderRank(b) || (a < b ? -1 : a > b ? 1 : 0));

  const notesByLane = new Map<string, LiveSearchResult["notes"][number]>();
  for (const note of input.notes) {
    const key = norm(note.merchant);
    if (!notesByLane.has(key)) notesByLane.set(key, note);
  }

  const rows: CoverageLedgerRow[] = roster.map((merchant) => {
    const key = norm(merchant);
    const note = notesByLane.get(key);
    const renderedLive = liveSet.has(key);
    const storedOnly = !renderedLive && storedSet.has(key);
    const inMarket = renderedLive && inMarketSet.has(key);
    const errored = Boolean(note?.error);
    let bucket: CoverageBucket;
    if (renderedLive) bucket = "answered";
    else if (unavailablePolicy.has(key)) bucket = "unavailable";
    else if (storedOnly) bucket = "unavailable";
    else if (errored) bucket = "failed";
    else if (note && (note.hits ?? 0) > 0) bucket = "noOffer";
    else if (note) bucket = "empty";
    else bucket = "collecting";
    return { merchant, bucket, renderedLive, storedOnly, inMarket, errored };
  });

  const byBucket = (bucket: CoverageBucket) =>
    rows.filter((row) => row.bucket === bucket).map((row) => row.merchant);
  const answered = rows.filter((row) => row.bucket === "answered").length;
  const noOffer = rows.filter((row) => row.bucket === "noOffer").length;
  const failed = rows.filter((row) => row.bucket === "failed").length;
  const unavailable = rows.filter((row) => row.bucket === "unavailable").length;
  const empty = rows.filter((row) => row.bucket === "empty").length;
  const collecting = rows.filter((row) => row.bucket === "collecting").length;
  const checked = answered + noOffer + failed + unavailable + empty;
  const inMarketAnswered = rows.filter((row) => row.bucket === "answered" && row.inMarket).length;
  const unreachable = rows
    .filter((row) => row.bucket === "failed" && unreachableSet.has(norm(row.merchant)))
    .map((row) => row.merchant);

  return {
    rows,
    roster,
    rosterCount: roster.length,
    checked,
    answered,
    noOffer,
    failed,
    unavailable,
    empty,
    collecting,
    inMarketAnswered,
    crossMarketOnly: Math.max(0, answered - inMarketAnswered),
    unreachable,
    answeredMerchants: byBucket("answered"),
    noOfferMerchants: byBucket("noOffer"),
    failedMerchants: byBucket("failed"),
    unavailableMerchants: byBucket("unavailable"),
    emptyMerchants: byBucket("empty"),
    collectingMerchants: byBucket("collecting"),
    reconciles: checked === answered + noOffer + failed + unavailable + empty && checked + collecting === roster.length,
    settled: collecting === 0,
  };
}

/** REEA-1749 AC3 — the summary line reads the SAME answered/checked pair. */
export function ledgerSummaryText(ledger: CoverageLedger, locale?: "en" | "ar"): string {
  if (locale === "ar") {
    return `استجاب ${ledger.answered} من ${ledger.checked} متجر`;
  }
  return `${ledger.answered} of ${ledger.checked} stores answered`;
}

/**
 * REEA-1749 AC2 — the five-label reconciliation sentence. CHECKED is printed
 * first, then exactly ANSWERED / NO OFFER / FAILED / UNAVAILABLE / EMPTY, and
 * they sum to CHECKED by construction. A still-collecting run appends
 * COLLECTING outside CHECKED.
 */
export function ledgerReconcileText(ledger: CoverageLedger, locale?: "en" | "ar"): string {
  if (locale === "ar") {
    const parts = [
      `${ledger.checked} تم التحقق`,
      `${ledger.answered} استجاب`,
      `${ledger.noOffer} بلا عرض`,
      `${ledger.failed} تعذّر`,
      `${ledger.unavailable} غير متاح`,
      `${ledger.empty} بلا مطابقة`,
    ];
    if (ledger.collecting > 0) parts.push(`${ledger.collecting} قيد الجمع`);
    return `${parts.join(" · ")}.`;
  }
  const parts = [
    `${ledger.checked} CHECKED`,
    `${ledger.answered} ANSWERED`,
    `${ledger.noOffer} NO OFFER`,
    `${ledger.failed} FAILED`,
    `${ledger.unavailable} UNAVAILABLE`,
    `${ledger.empty} EMPTY`,
  ];
  if (ledger.collecting > 0) parts.push(`${ledger.collecting} COLLECTING`);
  return `${parts.join(" · ")}.`;
}

function joinNames(names: readonly string[], ar: boolean): string {
  if (names.length <= 1) return names.join("");
  if (ar) return names.join(" و");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function namesPart(names: readonly string[], ar: boolean): CoveragePart {
  return { kind: "names", names: [...names], ar };
}

/**
 * REEA-1749 — the shopper-visible coverage parts, from the ONE ledger. The
 * five-label reconciliation comes first; the named sentences below are built
 * from the SAME buckets, so a lane named "Unreachable" or "No response" is a
 * FAILED lane (never ANSWERED) and a lane named under "Prices from" is a lane
 * whose live rows render.
 */
export function ledgerParts(
  ledger: CoverageLedger,
  locale?: "en" | "ar",
  opts: { exactModel?: boolean; shelfEmpty?: boolean } = {},
): CoveragePart[] {
  const ar = locale === "ar";
  const parts: CoveragePart[] = [
    { kind: "text", value: ledgerReconcileText(ledger, locale) },
  ];
  const sentence = (next: CoveragePart[]) => {
    parts.push({ kind: "text", value: " " });
    parts.push(...next);
  };
  // The in-market carrier split is a SUB-SPLIT of ANSWERED (it never adds a
  // bucket): inMarketAnswered + crossMarketOnly === answered.
  if (!opts.shelfEmpty && ledger.answered > 0) {
    const target = opts.exactModel ? (ar ? "هذا الطراز بالتحديد" : "this exact model") : ar ? "هذا" : "this";
    const carries =
      ledger.inMarketAnswered === 0
        ? ar
          ? `لا أحد يوفّر ${target} في الكويت`
          : `none carry ${target} in Kuwait`
        : ar
          ? `${ledger.inMarketAnswered} ${ledger.inMarketAnswered === 1 ? "متجر يوفّر" : "متاجر توفّر"} ${target} في الكويت`
          : `${ledger.inMarketAnswered} ${ledger.inMarketAnswered === 1 ? "carries" : "carry"} ${target} in Kuwait`;
    sentence([{ kind: "text", value: ar ? `${carries}.` : `${carries}.` }]);
    if (ledger.crossMarketOnly > 0) {
      sentence([
        {
          kind: "text",
          value: ar
            ? `${ledger.crossMarketOnly} ${ledger.crossMarketOnly === 1 ? "متجر يشحن" : "متاجر تشحن"} من الخارج.`
            : `${ledger.crossMarketOnly} ${ledger.crossMarketOnly === 1 ? "ships" : "ship"} from abroad.`,
        },
      ]);
    }
  }
  if (ledger.unavailableMerchants.length > 0) {
    sentence([
      { kind: "text", value: ar ? "غير متاح مؤقتًا: " : "Temporarily unavailable: " },
      namesPart(ledger.unavailableMerchants, ar),
      { kind: "text", value: "." },
    ]);
  }
  if (ledger.unreachable.length > 0) {
    sentence([
      { kind: "text", value: ar ? "تعذّر الوصول إلى " : "Unreachable: " },
      namesPart(ledger.unreachable, ar),
      { kind: "text", value: "." },
    ]);
  }
  const noResponse = ledger.failedMerchants.filter((name) => !ledger.unreachable.includes(name));
  if (noResponse.length > 0) {
    sentence([
      { kind: "text", value: ar ? "لم تستجب " : "No response from " },
      namesPart(noResponse, ar),
      { kind: "text", value: ar ? " هذه المرة." : "." },
    ]);
  }
  // The empty-answer half is the second half of an EXPLANATION: it rides a
  // page where at least one lane could not answer (REEA-1068 D1).
  if (opts.shelfEmpty && ledger.failed > 0 && ledger.emptyMerchants.length > 0) {
    sentence([
      { kind: "text", value: ar ? "لا توجد مطابقة لدى " : "No match at " },
      namesPart(ledger.emptyMerchants, ar),
      { kind: "text", value: "." },
    ]);
  }
  if (!opts.shelfEmpty && ledger.answeredMerchants.length > 0) {
    sentence([
      { kind: "text", value: ar ? "الأسعار من " : "Prices from " },
      namesPart(ledger.answeredMerchants, ar),
      { kind: "text", value: "." },
    ]);
  }
  return parts;
}

/** Plain-text form (diagnostics/tests): the same sentence, names joined. */
export function ledgerLine(
  ledger: CoverageLedger,
  locale?: "en" | "ar",
  opts: { exactModel?: boolean; shelfEmpty?: boolean } = {},
): string {
  return ledgerParts(ledger, locale, opts)
    .map((part) => (part.kind === "text" ? part.value : joinNames(part.names, part.ar)))
    .join("");
}

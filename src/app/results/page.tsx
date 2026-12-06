import ResultsClient from "@/components/ResultsClient";
import ResultsPageViewBeacon from "@/components/ResultsPageViewBeacon";
import ResultsStructuredData from "@/components/ResultsStructuredData";
// REEA-1689 — the explicit PARTIAL stamp a degraded serve paints above the
// last-good shelf (shelf time, age, missing lanes, same-query re-check).
import PartialShelfStamp from "@/components/PartialShelfStamp";
import { Suspense } from "react";
import { collectLiveResultsStagedAdmitted } from "@/lib/collect/live-search";
import type { AdapterTelemetry, LiveSearchResult, LiveSearchStages } from "@/lib/collect/live-search";
// REEA-1261 AC-1/AC-2 — the exact-model card folded into every served
// snapshot: the same stored last observation the PDP seeds with, and the
// idempotent merge that never overrides a fresher live row.
import { exactModelShelfSeed } from "@/lib/collect/last-observation";
import { withExactModelCard } from "@/lib/exact-model-seed";
import { COLD_RECORDING_CAP_MS, recordSearchOutcome, searchOutcomeFromSnapshot, serveOutcomeOf } from "@/lib/metrics";
// REEA-1237 (PM scope extension) — per-week aggregate {term, count} rows for
// the zero-offer / filtered-empty Pareto. Aggregate-only, shopper serves only.
import { recordQueryTerm } from "@/lib/query-terms";
// REEA-1099 — the ONE results-page shelf card definition the renderer uses;
// the comparison-depth counter folds over this same set.
import { resultsShelfCards } from "@/lib/results-shelf";
// REEA-1451 — the Kuwait-answer and coupon-coverage fold, computed from the
// SAME shelf slice the renderer paints (lib/coverage-metrics.ts), so the
// weekly coverage numbers can never describe a different population.
import { couponCoverageOf, kuwaitAnswerOf } from "@/lib/coverage-metrics";
// REEA-1334 — the zero-exact-match recovery shelf population, folded from the
// SAME served snapshot the renderer paints (no second fan-out, no query text).
import { recoveryShelfCards } from "@/lib/recovery-shelf";
// REEA-1141 AC-4 — the served streamed shelf's paint chain and its duplicate
// fold: the SAME helpers the StageAppend boundaries run, so the counter can
// never describe a different population than the page painted.
import { paintedShelfCardsAcrossStages, duplicateCardsOf, ledgerMerchantsOfCards, similarRailPage } from "@/lib/results-shelf";
// REEA-1709 — the ONE per-lane coverage funnel (candidates_returned /
// kept_in_scope / rendered) the strip, rail and coverage box all publish.
import { laneFunnelOf } from "@/lib/lane-funnel";
// REEA-1749 — the ONE server-side coverage ledger every shopper surface reads.
import { buildCoverageLedger } from "@/lib/coverage-ledger";
// REEA-1589 — the ONE listing identity the match-drop fold compares the
// answered offers against the served cards on.
import { normalizedListingUrlOf } from "@/lib/collect/types";
// REEA-1275 — the served stream carries ONLY the cards each flush paints, not
// every cumulative snapshot; the last stage stays full for the converged view.
import { trimStagesToPaintedDiff } from "@/lib/results-shelf";
// REEA-1114 AC6 — the false-empty numerator: the SAME filter-aware
// classification the empty state renders, folded into one aggregate counter.
import { hiddenShelfMatches } from "@/lib/hidden-matches";
// REEA-1078 S2 — the serve path applies the persisted dead-lane retirement set
// on top of the static retirement (see lib/collect/lane-health.ts).
import { DEFAULT_RETIRED_LANES, readLaneRetirement, recordLaneAttempts } from "@/lib/collect/lane-health";
// REEA-1312 — lane health SLO + quarantine: derived from the same per-lane
// daily evidence the retirement read already loads (no new store read/write).
import { computeLaneQuarantine, LANE_REQUIRED_FLOORS, zeroSuccessBreaches } from "@/lib/collect/lane-quarantine";
// REEA-1078 AC9 — lane reachability from the same zone status /api/echo reports.
import { readUnreachableLanes } from "@/lib/collect/zone-status";
import { COVERAGE_ORDER } from "@/lib/collect/coverage";
// REEA-1746 — the crawler serve's lane budget and the clock it is judged
// against live in leaf modules so the page path, the dispatch and the policy
// cite ONE definition (see lib/collect/completion-clock.ts and
// lib/collect/crawler-lane-budget.ts for the measured rationale).
import { CRAWLER_COMPLETION_BUDGET_MS as CRAWLER_CLOCK_MS } from "@/lib/collect/completion-clock";
import { crawlerServeLaneSkips } from "@/lib/collect/crawler-lane-budget";
import { MARKET_COOKIE, resolveResultsMarket } from "@/lib/country";
import {
  countCrossMarketOffers,
  HOME_MARKET,
  marketViewScope,
  scopeProductsByMarket,
} from "@/lib/market";
import { getStrings, LOCALE_COOKIE, resolveUiLocale } from "@/lib/i18n";
import { urlLocaleOf } from "@/lib/i18n-server";
import { isRefreshSignal, REFRESH_COOKIE } from "@/lib/query-cache";
import { buildResultsMeta } from "@/lib/results-meta";
import { buildQueryShareCard, shareCardMetadata } from "@/lib/social-card";
import { siteOrigin } from "@/lib/site-origin";
import { localeAlternates } from "@/lib/locale-url";
// REEA-1322 — the ONE canonical/search contract for a filtered results view.
import { canonicalResultsSearch } from "@/lib/canonical-url";
import { sanitizeSearchQuery, sanitizePage } from "@/lib/search-params";
// REEA-1411 AC-3 — the query-level alias record rides the served payload so a
// probe can name the alias hit instead of inferring it from the render.
import { resolvedQueryOf } from "@/lib/arabic-lexicon";
import { filterProductsByStock, resolveResultsStock } from "@/lib/stock";
import { appendEvents } from "@/lib/event-store";
import { isBotUserAgent } from "@/lib/bot-ua";
// REEA-1703 — yield between the after() tail's synchronous fold and the
// collection continuations it follows (see lib/collect/event-loop.ts).
import { yieldToEventLoop } from "@/lib/collect/event-loop";
// REEA-1463 — explicit probe-serve identification. A smoke/QA harness labels
// its request (header or reserved `?probe=1`); the predicate never guesses a
// User-Agent, and the label is folded into the aggregate `probe_serves`
// counter instead of being recorded as shopper demand.
import { PROBE_HEADER, isProbeLabel, probeLabelOf } from "@/lib/probe";
// REEA-1714 — the URL-borne probe tag this serve carries, threaded to every
// internal link and search form so results → PDP → next search stays tagged.
import { carriedProbe } from "@/lib/probe-carry";
import { buildRenderEvents } from "@/lib/metrics-events";
// REEA-1395 — the results document gets the app sheet as a hashed external
// asset (one <link>, no stylesheet body). /results deliberately keeps globals
// alone; surfaces.css stays on the surface routes.
import "../globals.css";
import { partitionByConfidence } from "@/lib/confidence";
import { exactSkuKeep } from "@/lib/relevance";
import { randomUUID } from "node:crypto";
import type { NormalizedProduct } from "@/types/product";
import type { Metadata } from "next";
import { after } from "next/server";
import { cookies, headers } from "next/headers";

type ResultsSearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

/**
 * REEA-400 — each results query is its own indexed landing surface: the
 * title carries the query ("<query> prices in <country> - Reemco"; Arabic:
 * "أسعار <query> في الكويت - ريمكو") plus a short matching description.
 * Composition is the pure buildResultsMeta helper on the same request-time
 * signals the page body already reads (rc_locale / rc_market cookies, the
 * coarse Accept-Language hint, `?q=` / `?c=`); the empty-query fallback keeps
 * a market-scoped title instead of a bare "Results" shell. Replaces the old
 * static `metadata` object — one export per segment (generate-metadata docs).
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: ResultsSearchParams;
}): Promise<Metadata> {
  const params = await searchParams;
  const query = sanitizeSearchQuery(params.q) ?? "";
  const hint = await readPreferenceHint();
  const country = resolveResultsMarket(params.market, params.c, hint.cookie, hint.acceptLanguage);
  // REEA-448 G2 — the query text is the third link of the chain: with no
  // cookie and no Accept-Language header, an Arabic-script query decides the
  // session, so "آيفون" gets the Arabic title template instead of the mixed
  // "آيفون prices in Kuwait - Reemco".
  // REEA-1321 — the URL prefix wins over the cookie preference chain.
  const locale = hint.urlLocale ?? resolveUiLocale(hint.localeCookie, hint.acceptLanguage, query);
  const meta = buildResultsMeta({ query, country, locale });
  // REEA-1168 AC-3 — the query surface keeps ONE canonical shape: /results?q=
  // (never the /search duplicate). REEA-1322 — a non-default FILTERED view is
  // self-canonical: the canonical now carries the explicit `market` and
  // `stock` selections (and page 2+ names its page), so a copied address
  // declares the view it reproduces instead of canonicalising back to the
  // unfiltered shelf. The pinned defaults (KW, in-stock) are omitted, invalid
  // or unknown values are ignored, and the reserved `sort`/`verified`/
  // `coupons` params never enter the canonical. The query keeps the site's
  // canonical `%20` encoding (the sitemap/canonical form; `+` decodes to the
  // same query, so the encoding is not a different view).
  const canonicalSearch = canonicalResultsSearch({
    q: params.q,
    page: params.page,
    market: params.market,
    c: params.c,
    stock: params.stock,
    oos: params.oos,
    // REEA-1714 AC4 — accepted and ignored; the tag never enters the canonical.
    probe: params.probe,
  });
  // REEA-1321 — self-referencing canonical per locale plus the reciprocal
  // en/ar/x-default set: AR canonicalises to /ar/results..., never to the EN
  // URL (which made Google treat AR as a duplicate of EN), and both locales
  // advertise the same alternates so the pair is reciprocal.
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: "/results",
    search: canonicalSearch,
  });
  // REEA-1398 — the search shelf is the landing page for shared links, so it
  // carries the same OG/Twitter set as home/category/PDP. The card is built
  // from the SAME query/locale-scoped title and description above (never a
  // generic site-wide card) and its image is the existing `/api/og` pending
  // state: the head is emitted before the live fan-out lands, so blocking on
  // the collection here would cost the first-card budget. No amount is
  // asserted — "Collecting live prices" is the honest claim at head time.
  const card = buildQueryShareCard({
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    title: meta.title,
    description: meta.description,
    name: query || getStrings(locale).allProducts,
  });
  return {
    title: meta.title,
    description: meta.description,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    ...shareCardMetadata(card),
  };
}

/**
 * REEA-114 — results are collected LIVE at query time. This handler runs per
 * request: the retailer search fan-out happens now, and its hits ARE the
 * served result set (no seed/snapshot arrays on this path). Every product
 * carries a real scrapedAt (collection completion), so freshness chips show
 * true ages that keep aging after render.
 *
 * REEA-178 — the handler no longer blocks on the FULL collection: it starts
 * the same per-retailer live fan-out, hands the per-stage promises to
 * ResultsClient, and lets the Suspense boundaries flush a merged-so-far
 * snapshot as each adapter answers, so the first price shows well before the
 * slowest hop finishes. The final stage carries the exact full-ranked
 * snapshot the blocking path produced — both paths share one final results-
 * render, live-per-query fetch preserved, no bundled/static snapshot.
 */
export const dynamic = "force-dynamic";
// Ceiling for the whole query-time walk. REEA-398: the RESPONSE closes on the
// per-query completion budget (~2.8 s since REEA-693 item 1, ~1.8 s since
// REEA-756), but the hops still in flight
// at finalize keep running behind it via after()/allSettled — hop ceiling
// LIVE_SEARCH_BUDGET_MS plus converge and cache write-through — and the
// follow-up feed reads that same run right after. The ceiling keeps the whole
// behind-the-response tail inside the same warm window — same headroom tier
// as the probe's 45 s. At 20 s the platform closed the stream right when the
// last staged boundary was flushing (React #412 "Connection closed" + error
// card; QA REEA-391), which truncated exactly the converged snapshot the
// shopper is waiting for.
export const maxDuration = 45;

/** Request-time preference layers (REEA-280). Both reads are request-time
 *  APIs, so on a prerendered/static host they fall back silently to the
 *  pre-feature "All" default instead of failing the shell render. */
async function readPreferenceHint(): Promise<{
  cookie: string | undefined;
  localeCookie: string | undefined;
  acceptLanguage: string | null;
  refresh: boolean;
  userAgent: string | null;
  /** REEA-1463 — the explicit probe label (never a UA guess). */
  probe: boolean;
  /** REEA-1713 — the raw documented probe header value, so the page can tell
   *  the synthetic label (`1`) from the human label (`human`). */
  probeHeader: string | null;
  /** REEA-1321 — the locale the URL states (/ar...), which wins over cookies. */
  urlLocale: "en" | "ar" | undefined;
}> {
  try {
    const cookieStore = await cookies();
    const headersList = await headers();
    return {
      cookie: cookieStore.get(MARKET_COOKIE)?.value,
      localeCookie: cookieStore.get(LOCALE_COOKIE)?.value,
      acceptLanguage: headersList.get("accept-language"),
      // REEA-291 AC4 — the one-shot Refresh signal rides the same request-time
      // cookie read: this render re-collects live instead of taking the memo.
      refresh: isRefreshSignal(cookieStore.get(REFRESH_COOKIE)?.value),
      // REEA-965 — read for the shared bot-traffic decision only (FR-3.2);
      // the UA string itself is never stored on any event.
      userAgent: headersList.get("user-agent"),
      // REEA-1463 — the explicit probe label, read from the documented header
      // only. A probe is a known caller; the UA string is not consulted for
      // this decision. REEA-1713 — the raw value rides too, because `human`
      // is a different population from the synthetic `1`.
      probe: isProbeLabel(headersList.get(PROBE_HEADER)),
      probeHeader: headersList.get(PROBE_HEADER),
      // REEA-1321 — the URL prefix is the source of truth (the proxy sets
      // x-locale only for /ar...), so a prefixed request renders AR even when
      // rc_locale says EN (AC3), and a bare request keeps the cookie chain.
      urlLocale: urlLocaleOf(headersList),
    };
  } catch {
    return { cookie: undefined, localeCookie: undefined, acceptLanguage: null, refresh: false, userAgent: null, probe: false, probeHeader: null, urlLocale: undefined };
  }
}

/**
 * REEA-1275 — the serve-path store reads are latency guardrails, not
 * merchandise. Lane retirement (REEA-1078) and zone reachability (REEA-1078
 * AC9) are awaited BEFORE the fan-out and the shell, so a slow shared store
 * used to add its whole latency to both. The exact-model seed read (REEA-1261)
 * is the third: it only paints one card, so it must not hold the shell or an
 * adapter flush. All three are bounded here and fail OPEN: the static
 * retirement still applies inside the collector, a missing reachability record
 * simply withholds its label, and a slow seed degrades to "no seed this serve".
 * A store blip can cost one serve's labels or seed; it must never delay the
 * first card.
 * REEA-1516 AC-2 — the two lane reads also sit in front of the fan-out start,
 * and the fan-out start is what the document-close clock is measured from, so
 * their bound is a tail term too. Lowered 250 -> 120 ms: the reads are
 * instance-memoized for a minute, so only a store hiccup ever spends it, and a
 * timeout degrades to the static retirement / no reachability label exactly as
 * before.
 */
const LANE_READ_BUDGET_MS = 120;
const SEED_READ_BUDGET_MS = 400;
/**
 * REEA-1722 — the crawler serve's after() tail budget.
 *
 * A crawler reads the finished document and never runs the follow-up feed, so
 * nothing in its path can use the converged answer or the late-hop telemetry
 * that the tail normally waits for. Holding the invocation to the 8.2 s
 * allSettled cap under a burst kept that tail's synchronous folds (the shelf
 * chain, the duplicate/coverage folds and the store writes) competing with the
 * renders of the requests behind it — the same event-loop pressure the ticket
 * measures on the static probe. A crawler serve therefore records from the
 * SERVED document plus whatever telemetry landed inside this short budget, and
 * a late hop that misses it still lands in the memo/follow-up for the next
 * serve. Shopper serves keep the full bounded tail unchanged.
 *
 * REEA-1703 — the 2.5 s bound was still a fixed latency tax: QA's cold
 * crawler matrix measured a tight 7.6–7.8 s p75, because the served document
 * closes on the 1.5 s completion clock and the tail then added its own wait
 * on top. A crawler document is final and its counters fold from the served
 * snapshot, so the tail only needs a short grace for a hop that was already
 * landing; 500 ms keeps that grace without putting the serve past the signal.
 */
const CRAWLER_TAIL_BUDGET_MS = 500;
const CRAWLER_TELEMETRY_BUDGET_MS = 500;
// REEA-1746 — the crawler document's completion clock (2.5 s) and the lane
// budget judged against it live in leaf modules so the page path, the dispatch
// and the lane policy cite ONE definition: the rationale is recorded in
// lib/collect/completion-clock.ts and lib/collect/crawler-lane-budget.ts.
const CRAWLER_COMPLETION_BUDGET_MS = CRAWLER_CLOCK_MS;

/** REEA-1722 — the telemetry shape a crawler tail falls back to when its
 *  bounded wait misses: no attempts, no failures, no late-answer or cause
 *  evidence. The shipped shape is unchanged (REEA-1659). */
const EMPTY_ADAPTER_TELEMETRY: AdapterTelemetry = {
  attempts: {},
  failures: {},
  answeredOffers: {},
  answeredAfterFinalize: {},
  answeredAfterTail: {},
  failureCauses: {},
};

async function boundedRead<T>(read: Promise<T>, fallback: T, budgetMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), budgetMs);
  });
  try {
    return await Promise.race([read.catch(() => fallback), deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * REEA-1275 — the LEAD flush: the exact-model seed card (REEA-1261's last
 * verified observation) as its own snapshot, resolved as soon as the seed read
 * does. It is painted before any retailer answers, so the shopper's exact
 * model does not wait on the 1.8 s completion budget for a cross-retailer
 * merge that may never arrive. It is flagged `seedLead` so the paint chain
 * lets its single card take a slot and withholds the Best-price badge (no
 * retailer has answered yet). The same seed is folded idempotently into every
 * live stage, so a live answer supersedes it as soon as one exists.
 */
function seedLeadSnapshot(seed: NormalizedProduct | null): LiveSearchResult {
  return {
    products: seed ? [seed] : [],
    notes: [],
    settled: false,
    seedLead: true,
  };
}

export default async function ResultsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  // REEA-283 — one clock reading per server render. It rides the streamed
  // props and hydration reuses the serialized value, so the freshness chip's
  // minute figure is identical in the served HTML and after hydration.
  // eslint-disable-next-line react-hooks/purity -- intentional single clock read per server render (REEA-283); hydration reuses the serialized value.
  const renderStartMs = Date.now();
  const query = sanitizeSearchQuery(params.q) ?? "";
  // REEA-965 — per-query-execution random id (FR-3.1): generated once per
  // render, rides the streamed props so client click events join the same
  // query execution's server-side search_performed. It is the ONLY
  // identifier any v1 event carries — no user/session/IP/fingerprint field
  // exists in the schema (AC-8). randomUUID is deterministic-per-call, not a
  // render-output clock, so no purity directive is needed here.
  const queryId = randomUUID();
  const page = sanitizePage(params.page);
  // REEA-170 — optional country selection (`?c=`); null keeps today's behavior.
  // REEA-280 — with no explicit param the default is the persisted market
  // choice from the language-preference cookie, then the coarse
  // Accept-Language hint (ar-KW/en-KW → KW), so a Kuwait shopper lands on
  // KWD-first local offers instead of a mixed KWD/SAR/EGP list. One tap on a
  // pill overwrites the hint and persists across sessions.
  const hint = await readPreferenceHint();
  // REEA-1463 — one explicit probe decision for this serve: the documented
  // header, or the reserved `?probe=1` parameter for a shell/curl probe. The
  // UA predicate is a separate, unchanged signal (bot_serves); a probe label
  // wins over it for the Pareto/zero-offer exclusion, so a browser-UA probe
  // cannot enter shopper demand.
  // REEA-1713 — the explicit label is now a TAXONOMY, not a boolean:
  // `synthetic` (`1`/`true`/`yes`) keeps the REEA-1463 treatment unchanged,
  // while `human` is a REAL PERSON — counted in the shopper population and in
  // the labelled `human_probe` accumulator, and never in `probe_serves`.
  const probeParam = Array.isArray(params.probe) ? params.probe[0] : params.probe;
  const probeLabel = probeLabelOf(hint.probeHeader, probeParam);
  const probeHuman = probeLabel === "human";
  const probeServe = probeLabel === "synthetic";
  // REEA-1714 — carry the raw tag (not the probe PREDICATE) through the flow.
  // The predicate above stays owned by REEA-1463/REEA-1713; this value is only
  // the URL token, so `probe=human` is preserved on every internal link.
  // Absent → null, so an untagged visit never gains one (AC3).
  const probe = carriedProbe(probeParam);
  // REEA-1703 — one bot decision per serve, read BEFORE the fan-out. A crawler
  // reads the completed document, not a progressive paint, so its run skips
  // the per-retailer intermediate snapshots (see collapseStages in
  // lib/collect/live-search). The same fact still rides the metrics fold
  // below; the UA string itself is never stored.
  // REEA-1713 — the explicit HUMAN label BEATS the bot-UA predicate. A real
  // browser whose UA trips the bot gate must not vanish from the probe
  // population; the label is a request fact, the UA is a guess. Bot precedence
  // still wins for the synthetic label (a curl-driven `?probe=1` is a bot
  // serve today — unchanged).
  const botServe = isBotUserAgent(hint.userAgent) && !probeHuman;
  const country = resolveResultsMarket(params.market, params.c, hint.cookie, hint.acceptLanguage);
  // REEA-279 — the same request-time read resolves the chrome locale: the
  // rc_locale cookie wins, then the coarse Accept-Language hint, then the
  // Arabic-script query text (REEA-448 G2), then "en" — the same call the
  // metadata above makes, so chrome and title never fork on locale.
  // REEA-1321 — same precedence as the metadata: a /ar URL renders Arabic
  // even when the cookie says EN, so chrome and title never fork on locale.
  const locale = hint.urlLocale ?? resolveUiLocale(hint.localeCookie, hint.acceptLanguage, query);
  // REEA-186 — stock selection (`?oos=1` shows out-of-stock listings).
  // Default hides them; the ResultsClient view applies it BEFORE slicing each
  // staged snapshot so counts and pages match the visible set. Offers stay
  // live-collected; this only selects among the freshly fetched set.
  const showOutOfStock = resolveResultsStock(params.stock, params.oos);

  // Fan-out starts here; rendering does not wait for the slowest adapter.
  // REEA-291 AC4/AC5 — the collection is the FULL live answer for the query;
  // the country/stock selections are applied by ResultsClient as render-time
  // filters over this already-loaded payload, so changing a toggle needs no
  // second round-trip. That also makes the memoized answer per QUERY exactly
  // right: one live fan-out serves every market view, so the response cache
  // keys on the normalized query string only and never forks on viewer-side
  // signals. Coverage notes describe the whole fan-out the page actually ran.
  // The ONE exception is the explicit Refresh action (REFRESH_COOKIE), which
  // always re-runs the live collection so its timestamps move.
  // REEA-871 — the latency-band clock: wall-clock from fan-out start (this
  // moment, immediately before the staged collection is kicked off) to the
  // after() recording below. Read once per render, server-side only; the raw
  // value never leaves the counter fold (only its band is stored).
  // eslint-disable-next-line react-hooks/purity -- intentional single clock read per server render (REEA-283 pattern); not a render output.
  const fanoutStartMs = Date.now();
  // REEA-1078 S2 — retired lanes never enter this fan-out. REEA-1078 AC9 — the
  // coverage sentence names a blocked lane as unreachable instead of letting
  // its silent zero read as a coverage statement. Both reads are small shared-
  // store GETs memoized per instance for a minute and are issued together so
  // they cannot serialize extra latency onto the fan-out (AC-8); either one
  // fails OPEN (nothing extra retired / no label) so instrumentation can never
  // blank a search.
  // REEA-1275 — and they are BOUNDED: a slow store used to delay both the
  // shell and the fan-out by its whole latency, which is exactly the
  // first-card budget this ticket spends. Fail-open as before.
  const [retirement, unreachableLanes] = await Promise.all([
    boundedRead(
      readLaneRetirement(),
      { retired: [], readmitted: [], evidence: {} },
      LANE_READ_BUDGET_MS,
    ),
    boundedRead(readUnreachableLanes(), [] as string[], LANE_READ_BUDGET_MS),
  ]);
  const { retired: retiredLanes, readmitted: readmittedLanes } = retirement;
  // REEA-1362 — the dispatched lane population for the state library's strip:
  // the fixed adapter presentation order minus the lanes this serve retires.
  // Presentation only (the run's own notes remain the source of truth for who
  // answered); it lets the collecting strip name the retailer it waits on and
  // reserve the 0 / N count from the first paint.
  const dispatchRetired = new Set<string>([
    ...DEFAULT_RETIRED_LANES.filter((lane) => !readmittedLanes.includes(lane)),
    ...retiredLanes,
  ]);
  // REEA-1746 — a crawler serve does not ask the lanes whose own hop chain
  // cannot answer inside the crawler document clock (lib/collect/
  // crawler-lane-budget.ts), so the strip's dispatched population must be the
  // SAME set the fan-out used: otherwise a crawler document would reserve
  // capacity for a lane that was never contacted. Shopper serves are unchanged.
  const crawlerSkip = new Set(botServe ? crawlerServeLaneSkips() : []);
  const queriedLanes = COVERAGE_ORDER.filter(
    (lane) => !dispatchRetired.has(lane) && !crawlerSkip.has(lane),
  );
  // REEA-1312 — the lane-health quarantine (PM §6.3: a lane below 50% weekly
  // success is named, excluded from the comparison population, and given an
  // owner + re-check date). It is derived from the SAME per-lane daily evidence
  // the retirement read already loaded (the same attempts/failures fold the
  // weekly panel publishes), so this costs no extra store round trip and no new
  // per-query write. The live-adapter overlay is applied at coverage time: a
  // lane that answers THIS run keeps its normal place. Fail-open: an
  // unreachable store yields empty evidence, so nothing extra is quarantined.
  const laneQuarantine = computeLaneQuarantine(
    { version: 1, lanes: retirement.evidence },
    fanoutStartMs,
  );
  // REEA-1447 AC-2 — the must-carry policy and the lanes measured at literal
  // zero in today's bucket, read from the SAME evidence this serve already
  // loaded (no extra store read). The client renderer intersects these with
  // the serve's own live notes, so a lane that answered is never called a miss
  // and a lane that was not dispatched is never counted either.
  const mustCarryLanes = LANE_REQUIRED_FLOORS.map((f) => f.merchant);
  const zeroSuccessLanes = zeroSuccessBreaches(
    { version: 1, lanes: retirement.evidence },
    fanoutStartMs,
  ).map((b) => b.merchant);
  // REEA-1261 AC-1/AC-2 — the exact-model card, read CONCURRENTLY with the
  // fan-out (it is one small shared-store GET; issuing it here keeps it off
  // the critical path). It is the same evidence the PDP seeds with
  // (lib/collect/last-observation): the catalog supplies the identity, the
  // store supplies the last COMPLETED live observation, marked "cache" so the
  // card reads "Needs verification" and never claims this run's cross-check.
  // Null for category/brand-only/model-only queries and when no fresh stored
  // observation exists — then the live fan-out's answer stands untouched.
  const exactSeedPromise = query
    ? exactModelShelfSeed(query, renderStartMs)
    : Promise.resolve(null);
  // REEA-1133 — the page-path fan-out goes through the process-wide admission
  // cap with a bounded, FAIL-CLOSED wait (src/lib/collect/inflight.ts), so N
  // distinct queries queue behind the ceiling instead of each multiplying the
  // retailer lanes. A render that cannot be admitted serves an honest pending
  // shell and the same run is deferred behind the response: the follow-up feed
  // (REEA-398) still folds its live answer into the open page.
  // REEA-1703 — a bot/crawler serve asks for the single final stage: it reads
  // the completed document, so the per-retailer intermediate merges (up to 23
  // full-cohort rank passes per serve) are pure event-loop cost there. Shopper
  // serves keep the progressive stream unchanged.
  const staged = await collectLiveResultsStagedAdmitted(query, {
    refresh: hint.refresh,
    locale,
    retiredLanes,
    readmittedLanes,
    collapseStages: botServe,
    // REEA-1703 — a crawler's document must carry the grid: give its single
    // final stage the longer settle window defined above. Shopper serves keep
    // the shipped stream clock.
    ...(botServe ? { deadlineMs: CRAWLER_COMPLETION_BUDGET_MS } : {}),
  });
  // REEA-1275 — the seed read is NOT awaited on the shell path any more. It
  // becomes the LEAD flush (resolves as soon as the read does) and is folded
  // into the snapshots that outlive the paint (the final document and the
  // converged answer) through the same bounded promise, so neither the shell
  // nor an adapter flush is ever held behind a store read that only paints one
  // card. The read is bounded too: a slow store degrades to "no seed this
  // serve" (fail-open), never to a delayed first card.
  // REEA-1261 — fold the exact-model card into the snapshots this serve can
  // paint. The helper is idempotent: a snapshot that already carries the
  // identity (the live fan-out answered with it) is returned unchanged, so
  // this can never duplicate a card or override a fresher live row. The
  // after() fold reads the SAME wrapped promises, so `comparison_depth` counts
  // exactly the shelf the shopper's page painted (REEA-1099).
  const boundedSeed = boundedRead(exactSeedPromise, null, SEED_READ_BUDGET_MS);
  const withExactModel = (snap: LiveSearchResult): Promise<LiveSearchResult> =>
    boundedSeed
      .then((seed) =>
        seed === null
          ? snap
          : {
              ...snap,
              products: withExactModelCard(snap.products, seed, query),
            },
      )
      .catch(() => snap);
  // REEA-1275 — a FRESH memo hit is the one serve that already has a live
  // answer to paint immediately: painting the lead there would claim the
  // productId before the fresher memo row could paint. The lead is therefore
  // reserved for every serve that runs a live fan-out (cold, refresh
  // re-collection, stale-while-revalidate) and for the fail-closed pending
  // shell. A stale/replay serve is NOT a fresh memo hit: its stages carry the
  // flagged replay plus the live chain.
  const freshMemoHit =
    staged.serveKind === "warm" && staged.stages.length === 1;
  const seedLeadStage: Promise<LiveSearchResult> = freshMemoHit
    ? Promise.resolve(seedLeadSnapshot(null))
    : boundedSeed
        .then((seed) => seedLeadSnapshot(seed))
        .catch(() => seedLeadSnapshot(null));
  const liveStages = staged.stages;
  // REEA-1275 — the seed lead rides index 0 so the exact-model card paints in
  // the first flush; the live stages keep their arrival order behind it. Only
  // the LAST live stage is folded: the lead already paints the seed for the
  // intermediate flushes, and the last stage is the one the converged view and
  // the structured-data fallback read.
  // REEA-1722 — a crawler document is FINAL at its completion clock.
  //
  // `settled: false` means "this serve closed on the completion budget while
  // hops were still in flight" — for a shopper page that is honest, because
  // the follow-up feed keeps folding late answers into the open document. A
  // crawler never runs that feed: the document it reads IS the answer. Leaving
  // the flag set made a complete live answer (with its honest coverage line)
  // present as a pending shell — QA's burst counted 17/20 documents as pending
  // on the served head, and `/api/health`'s funnel walk reads the same marker.
  //
  // Only the RENDERER's stage chain is stamped; the metrics fold keeps reading
  // `seededStaged.final`/`allSettled` (below), so the serve-outcome/pending
  // counters keep their REEA-921 definition and a truncated crawler serve is
  // still recorded as truncated.
  const asFinalCrawlerDocument = (snap: LiveSearchResult): LiveSearchResult =>
    botServe
      ? {
          ...snap,
          settled: snap.settled === false ? true : snap.settled,
          // REEA-1722 — a stale memo replay is paint-SUPPRESSED for a shopper
          // because the live deepening stages that follow it paint the newest
          // version of the same cards (REEA-1141). A crawler's document has no
          // such follow-up: the labelled replay IS its answer (the crawl-shelf
          // policy: bounded staleness, "checked Xm ago"), so it must paint.
          replay: false,
        }
      : snap;
  const servedStages = [
    seedLeadStage,
    ...liveStages.map((stage, index) =>
      index === liveStages.length - 1
        ? stage
            .then((snap) => withExactModel(snap))
            .then((snap) => asFinalCrawlerDocument(snap))
        : stage,
    ),
  ];
  // REEA-1275 — trim every intermediate stage to the cards it actually paints
  // (the last stage stays full). This is the client-side half of the
  // first-card budget: the served document no longer re-serializes the whole
  // cumulative shelf once per adapter flush.
  const seededStaged: LiveSearchStages = {
    ...staged,
    stages: trimStagesToPaintedDiff(servedStages, query, page, country, showOutOfStock),
    final: staged.final.then((snap) => withExactModel(snap)),
    converged: staged.converged.then((snap) => withExactModel(snap)),
    allSettled: staged.allSettled.then((snap) => (snap ? withExactModel(snap) : snap)),
  };
  // REEA-1307 — shopper-visible TTV: record when the FIRST card-bearing stage
  // in the renderer's own paint order is ready to stream. The trimmed stage
  // chain is that paint order (see trimStagesToPaintedDiff), so the first
  // trimmed stage carrying a product is the first-card flush; the hook runs
  // when that snapshot resolves, before React serializes it into the streamed
  // document. A serve whose served document carries no card (zero offers,
  // pending shell) leaves the clock null and records no TTV sample — the
  // follow-up paint is not on the serve clock and must not fabricate one.
  const firstCardFlushRef: { atMs: number | null } = { atMs: null };
  const stagesWithFirstCardClock = seededStaged.stages.map((stage) =>
    stage.then((snap) => {
      if (firstCardFlushRef.atMs === null && snap.products.length > 0) {
        // eslint-disable-next-line react-hooks/purity -- deferred stage hook, not render output
        firstCardFlushRef.atMs = Date.now();
      }
      return snap;
    }),
  );
  const servedStaged: LiveSearchStages = { ...seededStaged, stages: stagesWithFirstCardClock };
  // REEA-398 — keep the hops still in flight alive BEHIND the finalized
  // response: after() runs the run's allSettled chain once the document is
  // sent, so late offers converge into the cache and the follow-up feed
  // (which the hydrated page reads to fold them in in place) instead of
  // dying when the stream closes on the completion budget. Same single
  // live fan-out; no second round of requests.
  after(async () => {
    // REEA-1078 — the serve clock is read on ENTRY to the deferred tail (the
    // document has been sent by the time after() runs). For a warm memo hit
    // that elapsed time is the shopper's serve latency; for a cold serve the
    // recording below reads the collection clock after allSettled instead.
    // eslint-disable-next-line react-hooks/purity -- deferred after() tail, not render output.
    const afterEntryMs = Date.now();
    // REEA-1148 — bounded converged wait: resolves with the converged
    // snapshot when the chain lands inside the structural tail cap, null AT
    // the cap. The recording clock below is read on THIS resolution, so a
    // cold serve can never be banded past the cap its methodology documents
    // (the previous code awaited staged.converged unbounded, which is where
    // the >10 s band came from).
    // REEA-1722 — a crawler serve bounds the wait far below the structural cap:
    // its document is already closed and nothing in the crawler path reads the
    // converged tail, so waiting 8.2 s only keeps the event loop busy.
    const convSnapAtCap = botServe
      ? await boundedRead(seededStaged.allSettled, null, CRAWLER_TAIL_BUDGET_MS)
      : await seededStaged.allSettled;
    // REEA-1703 — the fold below is synchronous over the served shelf. Yield
    // first so it does not stack directly onto the collection continuations
    // that just resolved; a burst of serves must not turn the after() tails
    // into one continuous block of event-loop work.
    await yieldToEventLoop();
    // REEA-807 — aggregate outcome counters, folded in the same after() tail
    // REEA-1078/REEA-1148 — warm serves keep the serve-entry clock; a cold
    // serve records the bounded collection clock read right here, clamped to
    // the structural cap so latency_band_gt_10s is unreachable by construction.
    // eslint-disable-next-line react-hooks/purity -- deferred after() tail, not render output.
    const capClockMs = Date.now();
    const recordedMs =
      seededStaged.serveKind === "warm" ? afterEntryMs : Math.min(capClockMs, fanoutStartMs + COLD_RECORDING_CAP_MS);
    // that keeps the run's hops alive: one live fan-out page serve = one
    // search; zero-offer and per-retailer offer counts read the fullest
    // answer the page ended with (REEA-921: the converged answer, else the
    // served document's own snapshot). Aggregate counters only —
    // no query content, no identifiers; storage is best-effort and must
    // never surface as a failed render.
    // REEA-871 — the same recording carries the approved aggregate
    // extension: the cold-serve outcome, the fan-out wall-clock latency
    // banded into exactly one bucket, and the round-one adapter
    // attempts/failures read off the run's own telemetry. Still
    // aggregate-only; a rejected converged chain counts the search with the
    // honest pending outcome rather than no outcome.
    // REEA-921 guardrail — "full" means the shopper's page reached full
    // offers: the outcome reads the snapshot the SERVED DOCUMENT carried
    // (staged.final) plus whether the registered follow-up delivered the
    // converged answer (staged.converged — the same promise the follow-up
    // feed folds into the open page), so a truncated serve whose follow-up
    // delivered and an already-settled document classify identically
    // instead of the same shopper-visible state splitting pending-at-<1s vs
    // full-at-3-10s across repeats. Offer counts still read the fullest
    // answer the page ended with (converged when it exists, else the served
    // document's own snapshot). Aggregate-only; nothing new is stored
    // beyond the existing full/pending split.
    if (query) {
      const [served, adapterTelemetry] = await Promise.all([
        seededStaged.final.then(
          (s) => s,
          () => null,
        ),
        // REEA-1722 — crawler serves bound the telemetry wait: the counters
        // this tail folds (cards, coverage, the bot population) come from the
        // SERVED document, which is already final. A lane-evidence fold that
        // misses the budget simply contributes no attempts for that serve
        // (the weekly lane-health basis still carries every shopper serve).
        botServe
          ? boundedRead(seededStaged.adapterTelemetry, EMPTY_ADAPTER_TELEMETRY, CRAWLER_TELEMETRY_BUDGET_MS)
          : seededStaged.adapterTelemetry.catch(() => EMPTY_ADAPTER_TELEMETRY),
      ]);
      // REEA-1148 — the outcome/offer counters keep the REEA-921 definition
      // (did the registered follow-up deliver the converged answer?), which
      // is a separate question from the capped latency clock above. When the
      // cap won the bounded wait, await the converged chain for this
      // classification only — the recorded clock was already taken at the
      // cap, so a long convergence can never re-open the >10 s band.
      // REEA-1722 — a crawler serve does not await it at all: it has no
      // follow-up feed to deliver to, so the served document is the honest
      // classification.
      const convSnap = convSnapAtCap ?? (botServe ? null : await seededStaged.converged.then((s) => s, () => null));
      const pageSnap = convSnap ?? served;
      // REEA-1099 — comparison depth is folded over the SAME shelf the page
      // paints (the primary slice of the filtered, confidence-partitioned
      // snapshot), never every product the snapshot carries: related-band
      // rows and selection-dropped rows are not results-page cards. The
      // shared helper is the renderer's own chain, so counter and page agree.
      const shelfCards = pageSnap
        ? resultsShelfCards(pageSnap, query, 1, country, showOutOfStock)
        : [];
      // REEA-1451 — coverage instrumentation on the SAME served shelf: the
      // Kuwait-answer fact (does the TOP-3 carry ≥1 in-market Kuwait card?)
      // and the coupon facts (does a card render a coupon line, and did a real
      // coupon exist without rendering?). The coupon fold uses the card's own
      // market scope, exactly like the renderer; the Kuwait-answer predicate
      // is HOME_MARKET by definition. Aggregate-only: two integers and one
      // boolean per serve, no card ids, no query text, no locale split.
      const kuwaitAnswer = kuwaitAnswerOf(shelfCards);
      const couponCoverage = couponCoverageOf(shelfCards, country);
      // REEA-1142 AC5 — the cross-market share of the SAME shelf the page
      // painted: offers whose market differs from the selected market (e.g.
      // danube.sa SAR rows on a Kuwait search). Aggregate integer only.
      const crossMarketOffers = shelfCards.reduce(
        (n, p) => n + countCrossMarketOffers(p.offers, marketViewScope(country)),
        0,
      );
      // REEA-1267 — the false-empty numerator, corrected to the meaning its
      // own docs state ("the false-empty the shopper SAW"). REEA-1114 counted
      // every serve whose zero visible set was caused by an active filter —
      // including the honest ones, whose page already says "N matches hidden
      // by In stock — show all". The counter now counts the LIE: the served
      // document presented the no-match state (its own snapshot carried zero
      // hidden matches, so no escape could render) while the run's converged
      // answer held ≥1 confident in-scope match the active filter hides. The
      // escape and the count ride the SAME painted shelf chain the renderer
      // uses (lib/hidden-matches.ts + lib/results-shelf.ts), so this cannot
      // describe a different population than the page. One boolean per serve;
      // no query text, no per-query record.
      const servedShelfEmpty = served
        ? resultsShelfCards(served, query, 1, country, showOutOfStock).length === 0
        : false;
      // REEA-1334 — the recovery shelf the SERVED document paints: the exact
      // shelf is empty and the same live snapshot holds ≥1 eligible closest
      // match. The fold uses the renderer's own helper, so "recovered" is the
      // page the shopper actually got, not a counterfactual. Aggregate-only:
      // two booleans per serve, no query text, no identifiers.
      const recoveryCards = served
        ? recoveryShelfCards(served.products, query, country, showOutOfStock)
        : [];
      const recoveryShelfRendered = servedShelfEmpty && recoveryCards.length > 0;
      const servedHidden = served
        ? hiddenShelfMatches(served.products, query, 1, country, showOutOfStock).cards.length
        : 0;
      const runHidden = pageSnap
        ? hiddenShelfMatches(pageSnap.products, query, 1, country, showOutOfStock).cards.length
        : 0;
      const filteredEmpty = servedShelfEmpty && servedHidden === 0 && runHidden > 0;
      // REEA-1267 — the population REEA-1114 published is kept as its OWN
      // aggregate so the hiding rate stays visible beside the residual lie
      // rate: an EMPTY shelf whose zero was caused by an active filter hiding
      // ≥1 confident match (the same predicate REEA-1114 folded, so the weekly
      // trend is comparable across the change). The escape explains those
      // serves; it does not stop the filter from hiding them.
      const filterHidden = shelfCards.length === 0 && runHidden > 0;
      // REEA-1141 AC-4 — duplicate cards the SERVED document painted: fold the
      // same cumulative paint chain the StageAppend boundaries run over this
      // run's own stage snapshots (replay leads excluded — they are superseded
      // by the live shelf, not appended). The counter measures the real
      // inflation in `comparison_cards_total`, so depth can be corrected; it
      // is an aggregate integer only — no card ids, no query text.
      const paintedCards = await paintedShelfCardsAcrossStages(
        servedStaged.stages,
        query,
        1,
        country,
        showOutOfStock,
      );
      const duplicateCards = duplicateCardsOf(paintedCards);
      // REEA-1078/REEA-1148 — the recording clock was read on the bounded
      // allSettled resolution above: warm serves use the entry clock, cold
      // serves the capped collection clock. Never re-read here.
      // REEA-1237 (PM scope extension, v5 read) — the per-term aggregate is
      // recorded from the SAME serve facts as the counters, but only for
      // shopper serves: a QA/smoke probe's term must not dominate the Pareto.
      // REEA-1703 — `botServe` is the one decision read before the fan-out, so
      // the streaming shape and the metrics population cannot disagree.
      // REEA-1178 AC3/AC5 — the depth fold reads the offer's PRICE market
      // (Kuwait = KWD), never the retailer's HQ/lane country, so a
      // Kuwait-serving retailer that prices in SAR can never become a Kuwait
      // comparison lane (REEA-1645).
      // REEA-1207 (Bet 7B Addition 2) — the DEFAULT surface is the Kuwait
      // market even when the viewer has not picked one ("All"): a Saudi-only
      // card is a cross-market card, not a comparison lane, and the counter
      // must record it that way.
      // REEA-1645 — the metric is Kuwait-price by contract, so the fold is
      // pinned to HOME_MARKET on every serve (an explicit Saudi/Egypt pill
      // changes which rows paint, never what the published Kuwait-price depth
      // measures).
      const snapshotOutcome = pageSnap
        ? searchOutcomeFromSnapshot(pageSnap, shelfCards, HOME_MARKET)
        : { zeroOffers: false, offersByRetailer: {} };
      await recordSearchOutcome({
        ...snapshotOutcome,
        serveOutcome: serveOutcomeOf(served, convSnap),
        // REEA-1078 — serve kind from the collection layer (only it knows
        // whether a fresh memo answered with no fan-out).
        serveKind: seededStaged.serveKind,
        serveLatencyMs: Math.max(0, recordedMs - fanoutStartMs),
        // REEA-1307 — the shopper-visible clock: fan-out start → the first
        // card-bearing stage ready to stream. Undefined for a warm memo hit
        // (its first paint is a cache read, covered by the warm serve bands)
        // and for a serve whose served document carried no card, so the TTV
        // sample count only counts serves that actually showed a card.
        firstCardFlushMs:
          seededStaged.serveKind === "warm" || firstCardFlushRef.atMs === null
            ? undefined
            : Math.max(0, firstCardFlushRef.atMs - fanoutStartMs),
        adapterAttempts: adapterTelemetry.attempts,
        adapterFailures: adapterTelemetry.failures,
        // REEA-1267 — aggregate residual false-empty numerator (see above).
        filteredEmpty,
        // REEA-1267 — the REEA-1114 population (filter hid matches, escape
        // explained them) kept as its own aggregate.
        filterHidden,
        // REEA-1141 AC-4 — aggregate duplicate-card inflation (see above).
        duplicateCards,
        // REEA-1334 — zero-exact-match served pages and the recovered subset,
        // so the weekly read can separate "recovered" from "still dead".
        zeroExactMatch: servedShelfEmpty,
        recoveryShelf: recoveryShelfRendered,
        // REEA-1142 AC5 — cross-market offers on the served shelf.
        crossMarketOffers,
        // REEA-1200 (Bet 7C fold-in) — one boolean per serve: the shared
        // bot/health-check UA predicate already read for the render events.
        // It folds into the aggregate `bot_serves` counter, the ONE named
        // subtraction behind the clean CTR denominator (AC 7C-3/7C-4). The
        // UA string itself is never stored.
        botServe,
        // REEA-1463 — the explicit probe label. One boolean per serve folds
        // into the aggregate `probe_serves` counter and keeps the serve out
        // of the zero-offer numerator; the Pareto gate below reads the same
        // fact. No UA guess, no per-serve row, no query text added.
        probeServe,
        // REEA-1713 — the explicit HUMAN label. A real person: its page-view
        // beacon carries the label and counts as a shopper session (the same
        // basis as `shopper_serves`), and this serve fold feeds the labelled
        // `human_probe` SERVE-level tables (zero-offer, 5xx, locale, timing).
        // The explicit label beats the bot-UA predicate (botServe is already
        // false here). Aggregate integers only — no session id, no cookie.
        humanProbe: probeHuman,
        locale,
        // REEA-1451 — coverage instrumentation (see the fold above). The
        // Kuwait-answer terms are folded only for non-bot serves with ≥1
        // card, so bot/QA probes cannot move the coverage rate; the coupon
        // terms fold over the same served card population as cards_total.
        kuwaitAnswer,
        cardsWithCoupon: couponCoverage.cardsWithCoupon,
        couponExpectedNoRender: couponCoverage.couponExpectedNoRender,
      });
      if (!botServe && !probeServe) {
        // REEA-1237 — one aggregate {term, count} row per week (no user id,
        // no session id, no per-serve row), marked with the same zero-offer
        // and filtered-empty facts so the Pareto fix can be targeted.
        // REEA-1463 — a labelled probe never enters the demand Pareto, even
        // when its UA looks like a browser.
        await recordQueryTerm(query, {
          zeroOffer: snapshotOutcome.zeroOffers === true,
          filteredEmpty,
        });
      }
      // REEA-1078 S2 — the same telemetry feeds the per-lane daily evidence
      // the 7-day auto-retire rule reads. Behind the response (deferred
      // after() tail), aggregate-only, best-effort: a store failure leaves the
      // next serve to try again.
      // REEA-1554 — the same call also folds the query-basis and served-shelf
      // counters, from facts this tail already holds: the painted shelf the
      // shopper's document carried (`paintedCards`, the REEA-1141/RREA-1478
      // chain — never a second fan-out) and the bot/probe population labels
      // read above. A lane can be on the shelf from a stored last-seen fill
      // even when its live hop failed, which is the gap a paced panel sees;
      // recording it is what lets the two bases be reconciled from the payload
      // instead of guessed at. Still aggregate-only: one merchant set, no card
      // ids, no query text.
      // REEA-1589 — the match-drop fold: for every offer a lane answered and
      // kept (the run's own telemetry), did it reach a served card? The
      // comparison is on the ONE listing identity (merchant + normalized
      // listing URL) both sides carry, so a merged row is not a drop while an
      // answered offer that vanished at the merge/rank/shelf step is. Same
      // painted shelf as the shelf basis; aggregate integers only.
      const shelfOfferKeys = new Set<string>();
      for (const card of paintedCards) {
        for (const offer of card.offers ?? []) {
          shelfOfferKeys.add(
            `${(offer.merchant ?? "").toLowerCase()}|${normalizedListingUrlOf(offer.url)}`,
          );
        }
      }
      const offersAnswered: Record<string, number> = {};
      const offersDropped: Record<string, number> = {};
      for (const [merchant, keys] of Object.entries(adapterTelemetry.answeredOffers ?? {})) {
        offersAnswered[merchant] = keys.length;
        offersDropped[merchant] = keys.filter((key) => !shelfOfferKeys.has(key)).length;
      }
      await recordLaneAttempts({
        attempts: adapterTelemetry.attempts,
        failures: adapterTelemetry.failures,
        shelfMerchants: ledgerMerchantsOfCards(paintedCards, country),
        shelfPainted: paintedCards.length > 0,
        offersAnswered,
        offersDropped,
        // REEA-1659 — the run's own late-answer and failure-cause facts, folded
        // on the SAME telemetry the attempt counters ride. Both are subsets of
        // the attempts above, so the scored basis is unchanged; they make
        // "did a usable answer land after the finalize clock" measurable.
        answeredAfterFinalize: adapterTelemetry.answeredAfterFinalize,
        answeredAfterTail: adapterTelemetry.answeredAfterTail,
        failureCauses: adapterTelemetry.failureCauses,
        synthetic: botServe || probeServe,
      });
    }
  });

  // REEA-965 — server-side v1 render events (R2 spec FR-3): one
  // search_performed per query execution, zero_result_shown when the primary
  // result set is empty. Emitted in the after() tail — the document is
  // already sent, so the sink can never delay render (AC-9, and E8: a
  // failing sink is logged nowhere the shopper can see). Bot/health-check
  // traffic is excluded by the shared UA definition (FR-3.2) so the
  // zero-result rate reflects humans. resultCount reads the fullest answer
  // the page ended with (converged, else the served snapshot) after the SAME
  // country/stock filters the client applies to the visible set — the total
  // across pages, since resultCount is the query's primary result count, not
  // one page slice. The primary/related split rides the SAME confidence
  // partition the client renders (REEA-964's stagedSections chain, mirrored
  // here on the pure lib pieces) — the metrics count what the page counts,
  // so zero_result_shown fires exactly when the page shows the empty state.
  after(async () => {
    // REEA-1463 — a labelled probe emits no server-side render event either:
    // its search_performed / zero_result_shown is synthetic traffic, not a
    // shopper read. The bot-UA gate is unchanged and still applies.
    if (!query || botServe || probeServe) return;
    try {
      const snap = (await seededStaged.converged.then(
        (s) => s,
        () => null,
      )) ?? (await seededStaged.final.then(
        (s) => s,
        () => null,
      ));
      const sections = snap
        ? partitionByConfidence(
            query,
            filterProductsByStock(
              scopeProductsByMarket(snap.products, marketViewScope(country)),
              showOutOfStock,
              exactSkuKeep(query),
            ),
          )
        : { primary: [], related: [] };
      const events = buildRenderEvents({
        queryId,
        query,
        primaryCount: sections.primary.length,
        relatedCount: sections.related.length,
      });
      if (events.length > 0) await appendEvents(events);
    } catch {
      // Fire-and-forget (E8): a metrics write failure must never surface.
    }
  });

  // REEA-1478 — the exact ledger the served document paints, as a promise the
  // strip boundary can suspend on. It runs the SAME cumulative flush chain the
  // StageAppend boundaries run (`paintedShelfCardsAcrossStages`) and folds it
  // to the merchant names the counter needs. The promise is created here (not
  // in render) so the server and the hydrated client suspend on the same
  // instance, and it resolves to two numbers — never the full product payload
  // or the merchant list, which would re-serialize the shelf into the document.
  // REEA-1709 — the served ledger now also folds the labelled more/similar
  // rail this document paints (the candidates the shelf trim kept as `more`),
  // and publishes the ONE per-lane funnel every surface cites: the strip, the
  // rail and the coverage box read this same promise, so they cannot publish
  // three different answered-counts for one run. The rail page is the same
  // helper the renderer uses, so the counter equals the document by
  // construction.
  const ledgerShelf = paintedShelfCardsAcrossStages(
    servedStaged.stages,
    query,
    page,
    country,
    showOutOfStock,
  ).then(async (cards) => {
    const last = await servedStaged.stages[servedStaged.stages.length - 1].catch(() => null);
    const rail = last
      ? similarRailPage(last, query, page, country, showOutOfStock, cards.length)
      : { cards: [] as NormalizedProduct[] };
    const funnel = last
      ? laneFunnelOf(last, query, country, [...cards, ...rail.cards], page)
      : undefined;
    // REEA-1749 — the ONE server-side coverage ledger for this served
    // document. It is built from the same notes and painted cards the strip,
    // the rail and the details block render, so those surfaces cannot publish
    // different CHECKED / ANSWERED counts for the same run.
    const policy = new Set([...mustCarryLanes, ...zeroSuccessLanes]);
    const missed = last
      ? [...new Set(last.notes.filter((note) => note.error && policy.has(note.merchant)).map((note) => note.merchant))]
      : [];
    const ledger = last
      ? buildCoverageLedger({
          notes: last.notes,
          renderedCards: [...cards, ...rail.cards],
          roster: queriedLanes,
          unreachable: unreachableLanes,
          missed,
          quarantine: laneQuarantine.lanes.map((lane) => lane.merchant),
          market: country ?? undefined,
          shelfEmpty: cards.length === 0 && rail.cards.length === 0,
          storedShelf: Boolean(last.lastGoodShelf),
        })
      : undefined;
    const answered = ledger
      ? ledger.answered
      : funnel
        ? funnel.answered
        : ledgerMerchantsOfCards(cards, country).length;
    return {
      painted: cards.length > 0 || rail.cards.length > 0,
      answered,
      funnel,
      ledger,
    };
  });

  return (
    <div className="results-viewport-reserve rc-page w-full py-6">
      {/* REEA-1689 — the degrade path's honesty surface. It reads the SAME
          final snapshot the shelf paints, so it renders ONLY when that
          snapshot is the stored last-good shelf (a collection window or a
          failed fan-out), never on a normal live serve. Suspense keeps it off
          the first-flush path: the shelf/query bar still flushes first. */}
      <Suspense fallback={null}>
        <PartialShelfStamp stage={seededStaged.final} locale={locale} />
      </Suspense>
      {/* REEA-1168 / REEA-1212 — Product/Offer JSON-LD for the offers this run
          actually painted. It folds the SAME staged promises ResultsClient
          paints through the renderer's own paint chain (no second fan-out, no
          client fetch, no admission change); the shell/heading flushes first
          and the script lands in the served document when the run finalizes.
          Empty when nothing is visible. */}
      <Suspense fallback={null}>
        <ResultsStructuredData
          stages={servedStaged.stages}
          query={query}
          country={country}
          locale={locale}
          nowMs={renderStartMs}
          page={page}
          showOutOfStock={showOutOfStock}
        />
      </Suspense>
      {/* REEA-1237 — the shopper CTR basis: one client page-view beacon per
          served results page, keyed on this render's per-query random id so a
          serve counts exactly once and a new render (new query / refresh)
          counts again. The server records `searches` only when a query is
          present, so the beacon mirrors that population. Renders nothing.
          REEA-1463 — a SYNTHETIC labelled probe is not a shopper page beacon.
          REEA-1713 — the HUMAN probe IS a real person: its beacon fires with
          the explicit label (and beats the bot-UA gate for that event), so
          `human_probe.n` counts browser-executed sessions on the same basis as
          `shopper_serves`. */}
      {query ? (
        <ResultsPageViewBeacon
          serveKey={queryId}
          probe={probeServe}
          humanProbe={probeHuman}
        />
      ) : null}
      {/* REEA-965 — the per-query id rides the committed REEA-964 props seam:
          click events client-side join the same query execution's server-side
          search_performed through this value (FR-3.1). */}
      <ResultsClient
        query={query}
        // REEA-1411 AC-3 — serialized into the served payload (RSC props), so
        // `resolvedQuery` names the curated alias hit for QA.
        resolvedQuery={resolvedQueryOf(query) ?? undefined}
        page={page}
        country={country}
        showOutOfStock={showOutOfStock}
        locale={locale}
        stages={servedStaged.stages}
        ledgerShelf={ledgerShelf}
        renderStartMs={renderStartMs}
        queryId={queryId}
        unreachableLanes={unreachableLanes}
        quarantine={laneQuarantine}
        shareOrigin={siteOrigin()}
        laneTotal={queriedLanes.length}
        queriedLanes={queriedLanes}
        queriedTotal={queriedLanes.length}
        mustCarryLanes={mustCarryLanes}
        zeroSuccessLanes={zeroSuccessLanes}
        probe={probe}
      />
    </div>
  );
}

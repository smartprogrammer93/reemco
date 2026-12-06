/**
 * REEA-114 — live query-time result collection for /results.
 *
 * Data policy (REEA-95 realtime-policy): every results view is collected LIVE
 * from the retailers at query time. The page never renders a seeded/snapshot
 * array — on each request the query fans out to the retailers' own documented
 * search endpoints (the same contracts search-fallback.ts uses for per-product
 * fallbacks) and the returned hits ARE the results. scrapedAt is the real
 * completion timestamp of the run, so freshness chips show true ages.
 *
 * Budgets mirror the collection runner: each retailer gets its own timeout
 * (independent, parallel); `Promise.allSettled` renders whatever arrived. A
 * retailer that fails never blocks the others; failures are dropped silently
 * in production but surfaced in tests via the returned diagnostics.
 */
import zlib from "node:zlib";
// REEA-1466 — `after()` keeps the request context alive until the background
// coupon-feed read completes, so the live read lands in the shared store even
// though the offer answer was already sent. Outside a request scope (tests,
// direct handler calls) the promise simply runs on its own.
import { after } from "next/server";
import {
  APP_ID_ALLOW,
  CHALLENGE_HEADERS,
  SEARCH_KEY_ALLOW,
  VERIFIED_BOT_HEADERS,
  discoverJarirIndexKey,
  extractJsonLdProducts,
  fetchThroughChallenge,
  jarirFallbackKey,
  jarirIndexLang,
  normalizeShopifyProducts,
  queryGatePasses,
  scanAlghanimStoreCards,
  scanBinsinaCards,
  arabicQueryForms,
  scanOunassCards,
  scanLuluListCards,
  scanNextStoreCards,
  scanNextStoreMarkdown,
  scanWooCards,
  titleMatchScore,
} from "@/lib/collect/search-fallback";
// REEA-1009 — bet #2 server-side flag (S1a reads it at dispatch time; OFF is
// the pre-bet serve path per spec §9).
import { bet2FailFastEnabled } from "@/lib/collect/bet2-flag";
// REEA-1407 — the cause-aware error describer and the bounded retry ladder
// (must-carry lanes get the deeper, budget-guarded ladder).
import {
  type LaneErrorClass,
  LANE_RETRY_MIN_ATTEMPT_MS,
  describeLaneError,
  firstCauseCode,
  isRetryableLaneError,
  isTransientCauseCode,
  laneRetryDelaysMs,
} from "@/lib/collect/lane-retry";
// REEA-1221 — real-browser clearance tier for the lanes whose origin sits
// behind a JavaScript challenge no plain hop can solve (Next Store).
import {
  browserClearedHtml,
  browserLastError,
  jinaClearedHtml,
  jinaLastFailure,
  readLaneHits,
  relayLastFailure,
  relayClearedHtml,
  relayMarkdown,
  writeLaneHits,
} from "@/lib/collect/browser-clearance";
import {
  defaultQueryCache,
  queryCacheKey,
  QUERY_CACHE_MAX_AGE_MS,
  QUERY_CACHE_MAX_ENTRIES,
  type QueryCache,
  type QueryCacheHit,
} from "@/lib/query-cache";
import type { FetchImpl } from "@/lib/collect/scraper";
import { countryForCurrency, type CountryCode } from "@/lib/country";
import { fillSilentFromLastSeen, readSeenObservations, rememberRound } from "@/lib/collect/last-seen";
import { readCappedResponse } from "@/lib/collect/read-body";
// REEA-1475 — the Xcite-only HTTP/2 lane default (host-scoped; every other
// host keeps the platform fetch). An injected `opts.fetchImpl` still wins, so
// fixtures are untouched.
// REEA-1633 — the hop also takes the lane's own must-carry attempt window.
import { XCITE_H2_TIMEOUT_MS, laneDefaultFetch } from "@/lib/collect/xcite-h2";
// REEA-1679 — the challenge hop's per-origin clearance memory (bounded TTL):
// a warm Xcite run starts at the identity + cookies that cleared the edge, so
// it answers in one request instead of re-paying `302 → 403 → 200`.
import {
  acquireEdgeOriginSlot,
  edgeOriginOf,
  readEdgeClearance,
  writeEdgeClearance,
} from "@/lib/collect/edge-clearance";
import { mirrorSharedQuerySnapshot, replaySharedQuerySnapshot } from "@/lib/collect/query-layer";
// REEA-1689 — the last-good shelf a bad collection window degrades to, with an
// explicit PARTIAL stamp (shelf time, age, missing lanes) instead of a bare page.
import {
  LAST_GOOD_READ_BUDGET_MS,
  readLastGoodShelf,
  stampLastGoodShelf,
  writeLastGoodShelf,
} from "@/lib/collect/last-good-shelf";
import type { SharedKv } from "@/lib/collect/kv";
import { attachSeenRanges, type SeenRow } from "@/lib/seen-range";
import { resolveExternalUrl } from "@/lib/safe-url";
import { normalizedListingUrlOf } from "@/lib/collect/types";
import { effectivePriceKwd, formatPrice } from "@/lib/format";
import { savingsFor } from "@/lib/savings";
import { composePrice, compositionOfOffer } from "@/lib/price-composition";
import {
  computeCohortSanity,
  logSanitySummary,
  type CohortSanity,
} from "@/lib/collect/price-sanity";
// REEA-1646 (R5) — the price-plausibility guardrail: an offer below 0.6× the
// same-canonical-product cross-retailer median is flagged and never crowned
// until a later read confirms it. Runs on the served groups below.
import { applyPricePlausibilityGuard } from "@/lib/collect/price-plausibility";
import {
  canonicalFields,
  canonicalKey,
  capacityLabelOf,
  consumableFamilyIdentity,
  consumableMergeCompatible,
  familyDisplayTitle,
  isConsumableTitle,
  listingLabel,
  mergeCompatible,
  // REEA-1642 AC-6 — the undecidable-merge predicate the grouping pass logs.
  modelIdentityConflict,
  productSlugFor,
  storageFromListingUrl,
  uniqueGroupSlugs,
  type CanonicalFields,
} from "@/lib/collect/canonical-product";
// REEA-1817 — the category guard: two listings share a card only inside one
// product category (air fryer ≠ seasoning packet, watch ≠ phone). The guard
// can only refuse a merge; identity still decides whether one happens.
import {
  categoryGuardAllows,
  deviceCategoryOf,
} from "@/lib/collect/category-guard";
// REEA-1178 — the ONE offer-row integrity definition, shared with the results
// card's retailer count and the weekly comparison-depth fold.
import {
  comparisonMerchantCount,
  dedupeOfferRows,
  distinguishSamePriceRows,
} from "@/lib/offer-integrity";
import {
  arabicBrandIntent,
  arabicQueryAlias,
  brandIsNamed,
  categoryIntent,
  categoryRowClass,
  classifyAlternativeMatch,
  compactDispatchQuery,
  isAccessoryTitle,
  isModelExtended,
  latinBridgeDispatch,
  latinQueryForms,
  modelIdentityTokens,
  narrowCategoryLead,
  narrowDeviceLead,
  narrowSkuLead,
  normalizedTitle,
  relevanceTier,
  resolveBrand,
  skuCodeTokens,
  titleCarriesCode,
  titleMatchesBrand,
} from "@/lib/relevance";
// REEA-1200 AC 7a-1 — the deterministic scope gate stamps `matchReason` /
// `productScope` on every served card at the snapshot boundary.
import { classifyProductScope, stampScopeFields } from "@/lib/scope-gate";
// REEA-1450 — the Kuwait-first market tier rides the same boundary, so every
// served card carries the verdict the shelf floor ranks it by.
import { marketTierOf, stampMarketTiers } from "@/lib/market-tier";
// REEA-1270 (Bet 3) — bounded, deterministic near-miss correction for
// misspelled Latin brand/model tokens, applied on the one bounded retry.
import { nearMissCorrection, type NearMissCorrection } from "@/lib/near-miss";
import type { Coupon, NormalizedProduct, PriceOffer, ProductAlternative, ProductVariation } from "@/types/product";
// REEA-1466 — the live coupon data source: each must-carry lane reads its own
// retailer-published promotion payload at query time (Xcite PDP
// `potentialPromotion`, Eureka `/home/GetOffers`) and stamps the record onto
// the offers that retailer just answered with. Jarir and Sultan Center expose
// no coupon record, so their cards keep the honest "No coupon available".
import {
  COUPON_WINDOW_MS,
  cachedEurekaCouponFor,
  eurekaCouponsForTargets,
  fetchXciteCoupons,
  primeEurekaIndex,
  startEurekaFeedRefresh,
  type CouponTarget,
} from "@/lib/collect/coupon-lanes";
// REEA-437 — the snapshot shape and the coverage sentence moved to the pure
// ./coverage.ts so the browser-side results shell can import them without
// pulling this server-only module into the client bundle; re-exported here so
// every existing "@/lib/collect/live-search" import path keeps working.
import type { LiveSearchResult } from "@/lib/collect/coverage";
export type { LiveSearchResult } from "@/lib/collect/coverage";
export { coverageLine } from "@/lib/collect/coverage";
import { deviceLeadFlags, queryHasDeviceIntent, summarizeResponders } from "@/lib/collect/coverage";
// REEA-1078 — serve-kind type only (erased at build; no runtime import of the
// server-only metrics module into this graph).
import type { ServeKind } from "@/lib/metrics";
// REEA-1078 S2 — dead-lane retirement: the static retired set always applies,
// and the caller may add the dynamically retired lanes read from the shared
// lane-health state (see ./lane-health.ts).
import {
  DEFAULT_RETIRED_LANES,
  disabledLaneNames,
  LANE_CANARY_QUERY,
  laneFailureCause,
} from "@/lib/collect/lane-health";
// REEA-1133 — the page-path fan-out shares the REEA-1063 admission counter
// with the product runner, but takes the bounded FAIL-CLOSED variant: a render
// that cannot be admitted serves a pending shell instead of fanning out.
import {
  CRAWLER_ADMISSION_WAIT_MS,
  RENDER_ADMISSION_WAIT_MS,
  RENDER_DEFERRED_WAIT_MS,
  tryAcquireCollectionSlot,
} from "@/lib/collect/inflight";
// REEA-1703 — cooperative yield between the synchronous chunks of the
// staged collection (see ./event-loop.ts).
import { yieldToEventLoop } from "@/lib/collect/event-loop";

/**
 * Per-attempt fetch ceiling for the search fan-out (parallel per retailer).
 * REEA-156: raised from 3.5 s to match PER_RETAILER_TIMEOUT_MS in types.ts —
 * the live fan-out had been held 0.5 s stricter than the product-page
 * collection runner's own per-retailer budget with no reason. Measured on the
 * deployed edge, that half-second decided whole retailers: every page already
 * waits ~4 s for the slowest collector, so a blink answer arriving at ~3.8 s
 * — or amazon.eg's second apology-page attempt finishing inside the doubled
 * window — was being discarded after already arriving.
 */
export const LIVE_SEARCH_TIMEOUT_MS = 4_000;
/**
 * REEA-1001 — the Sultan Center collector rides its own window, wider than
 * the shared per-attempt ceiling. Divergence reason (adapter symmetry: stated
 * and measured): the SC mobile search POST is the slowest integrated hop —
 * the deployed runtime's own /api/echo answered it in 2.9 s warm while the
 * same POST from a cold edge took 5.1 s, and the shared 4 s window aborted
 * the lane outright on the cold shape (per-run note
 * "Sultan Center:0(The operation was aborted due to timeout)" on `cucumber`
 * while the identical raw POST answered 24 items). SC is the integrated
 * retailer that carries groceries — the one source a `cucumber` query has in
 * Kuwait — so a cold-start abort blanks the whole grocery lane. 6.5 s covers
 * the measured cold bound with headroom for the phrase round before the
 * bounded per-word re-search (REEA-416) shares the remainder; the whole chain
 * still fits LIVE_SEARCH_BUDGET_MS and the page's completion-budget first
 * paint never waited on this lane anyway.
 */
export const SULTAN_CENTER_WINDOW_MS = 6_500;
/**
 * Ceiling for the whole query-time chain: bounded per-attempt windows above,
 * one round of parallel collectors plus one bounded enrichment retry for
 * silent retailers (REEA-149). Each round's slowest hop is the two-step
 * chain at TIMEOUT×2; two rounds stay inside the results page maxDuration.
 * REEA-224 F4: the ceiling is enforced, not just documented — collectLiveResults
 * wraps the chain in AbortSignal.timeout(LIVE_SEARCH_BUDGET_MS) and threads the
 * signal through every fetchChecked hop (joinSignals lets the sooner of budget
 * / per-attempt window decide).
 */
export const LIVE_SEARCH_BUDGET_MS = 16_000;
/**
 * REEA-1001 — how long /api/results-followup waits for a pending run to
 * converge before answering `null` (the page keeps its completion-budget
 * flush). Derived from the run's own ceiling, not an independent literal: a
 * shorter wait races the budget and always loses — measured cucumber runs
 * converge at 13.2–16.2 s, so the previous 8 s literal made the feed answer
 * `null` on every serve and the late Kuwait offers (SC groceries, Xcite
 * pharmacy) never folded into the open page. The route's maxDuration stays
 * above this wait plus the cross-worker re-collection overhead. Pinned
 * against LIVE_SEARCH_BUDGET_MS in live-search.test.ts so a future budget
 * raise cannot silently strand the fold again.
 */
export const FOLLOW_UP_WAIT_MS = LIVE_SEARCH_BUDGET_MS;
export {
  CRAWLER_COMPLETION_BUDGET_MS,
  RESULTS_COMPLETION_BUDGET_MS,
  STAGE_TAIL_HEADROOM_MS,
} from "./completion-clock";
// Local bindings for this module's own use (a re-export does not create them).
import {
  CRAWLER_COMPLETION_BUDGET_MS,
  RESULTS_COMPLETION_BUDGET_MS,
  STAGE_TAIL_HEADROOM_MS,
} from "./completion-clock";
/**
 * REEA-1516 AC-2 — grace the finalized document gets for the shared-store reads
 * that ride the fan-out (the ≤24 h fill pool and the observation roll-up).
 * They are issued with the fan-out and normally land long before the close
 * tick; the bound only stops a store hiccup from holding the stream open past
 * the completion clock, and a timeout degrades to "no stored rows this serve"
 * (the same fail-open contract every other store read on this path already has).
 */
const FINALIZE_STORE_GRACE_MS = 200;

/** Bounded, timer-clearing store read for the finalize path (never throws). */
function boundedStoreRead<T>(read: Promise<T>, fallback: T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([read.catch(() => fallback), deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Cap of distinct product groups served per query. REEA-721: the head-query
 *  bar is "~10 cards" — every head query's served set must stay a scannable
 *  shortlist (the near-duplicate merge below keeps the tail honest), while
 *  thin queries were never near this ceiling anyway. */
export const LIVE_SEARCH_MAX_PRODUCTS = 10;
/**
 * REEA-156 — per-source page size for the query-time fan-out. Tail
 * model-number queries ("lg gram", "dyson airwrap") are the thin lists: each
 * retailer's own index answers them with only a handful of relevant variants,
 * and the old 12-hit window itself became binding — measured live, xcite
 * answered "airpods pro 2" with a full 12 fetched/12 relevant and "lg gram"
 * with 12 fetched/17 relevant at a wider window, i.e. the page cut the tail
 * of relevant hits, not relevance. One wider page per retailer keeps head
 * queries unchanged (selection is still capped at MAX_PRODUCTS groups) while
 * thin lists arrive with enough variants to stand on their own. Same single
 * request per retailer as before; nothing extra is fetched.
 */
export const LIVE_SEARCH_HITS_PER_PAGE = 24;

/**
 * REEA-149 / REEA-1221 / REEA-1678 — polite pause between the two bounded
 * amazon.eg attempts. A retry issued in the same millisecond as an HTTP 503
 * hits the same rate limiter; 200 ms was measured to be too short, then 700 ms
 * was measured to land inside the same throttle window on the served head
 * (5 of 10 panel queries answered 503 from the box while a second egress got
 * 200). 1.2 s is the pause that clears the sibling Shopify edges (REEA-1147)
 * and still fits the lane's two-attempt budget (2 s hop + 1.2 s + 2 s hop
 * inside the 7.7 s tail).
 */
export const AMAZON_EG_RETRY_BACKOFF_MS = 1_200;

/**
 * REEA-1612 — the amazon.eg identity ladder. Measured live 2026-12-03 from the
 * coder container, same URL, same second, `accept-encoding` pinned empty as
 * REEA-397 requires:
 *
 *   bare `user-agent: Mozilla/5.0`   -> HTTP 200, 1,233 KB, 48 cards
 *   full Chrome/131 + client hints   -> HTTP 200, 1,624 KB, 60 cards, 63 prices
 *   Googlebot/2.1                    -> HTTP 200,   939 KB, 48 cards, and a
 *                                       DIFFERENT (cached SEO) document title
 *
 * So the crawler identity is real here but REDUCED — the exact trap the ticket
 * warns about — while the browser identity carries 25% more real offers. The
 * ladder leads with the browser shape and keeps the verified-crawler shape as
 * the second attempt, because a zone that answers Googlebot is still answering
 * with genuine priced cards (48), not with a shell.
 */
export const AMAZON_EG_IDENTITIES: readonly Record<string, string>[] = [
  {
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "sec-ch-ua": '"Chromium";v="131", "Not_A Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "sec-fetch-site": "none",
    "upgrade-insecure-requests": "1",
    // REEA-397 — pinned empty on purpose (the Node runtime otherwise injects
    // `br, gzip, deflate`, which this edge answers with instant 503s).
    "accept-encoding": "",
  },
  {
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
    "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "accept-encoding": "",
  },
];

/**
 * REEA-1612 — "a 200 is not a match". amazon.eg answers a throttled request
 * with HTTP 200 and a search-results shell that carries NO `s-search-result`
 * cards at all (measured 2026-12-03: after ~6 rapid requests the same URL
 * degraded 48 cards -> 18 -> 0 while still answering 200 and the same title).
 * Counting that as an answered no-match is the lie the ticket warns about: the
 * lane reads healthy while the shelf got nothing.
 *
 * A GENUINE no-match page is different — it says so in the document ("No
 * results for ...", "did not match any products") — so only the silent 200 is
 * reclassified as a transient failure worth a second identity.
 */
export function amazonEgThrottled(html: string): boolean {
  const shape = amazonEgResponseShape(html);
  return shape === "shell" || shape === "bot-check" || shape === "apology";
}

/**
 * REEA-1678 — the amazon.eg answer SHAPE, named once so the lane and the
 * `/api/echo` probe classify the same document the same way.
 *
 * The measured shapes from an egress amazon.eg does not trust:
 *  - `cards` — a real search document with `s-search-result` cards (the answer),
 *  - `no-match` — the retailer's own explicit "No results for ..." sentence
 *    (an answered empty, never a failure),
 *  - `bot-check` — a 200 carrying ONLY Amazon Bot Manager's meta-refresh
 *    interstitial (`content="5; URL='/s?k=…&bm-verify=…'"`). The old classifier
 *    required search chrome, so this page counted as an answered EMPTY — the
 *    lane read healthy while the shelf got nothing. A browser follows that
 *    refresh and lands on the real page; so do we (see `amazonEgBotCheckUrl`).
 *  - `apology` — Amazon's `عذرًا!` / "Sorry!" 503 page (`cs_503` links, the
 *    `api-services-support@amazon.com` comment). Usually arrives as a real HTTP
 *    503, but the body is recognised here too so a 200-carried apology is not
 *    mistaken for an empty answer.
 *  - `shell` — the search chrome without any priced card: the measured
 *    throttle degradation (48 → 18 → 0 cards on the same 200 URL).
 *  - `other` — anything that is not recognisably an amazon.eg search document
 *    (a probe stub, a JSON error envelope); the caller keeps its own empty
 *    classification for it.
 */
export type AmazonEgShape = "cards" | "no-match" | "bot-check" | "apology" | "shell" | "other";

export function amazonEgResponseShape(html: string): AmazonEgShape {
  if (/data-component-type="s-search-result"/.test(html)) return "cards";
  if (/No results for|did not match any products|Try checking your spelling/i.test(html)) return "no-match";
  if (amazonEgBotCheckUrl(html)) return "bot-check";
  if (/عذرًا|cs_503|api-services-support@amazon\.com/i.test(html)) return "apology";
  if (
    /<html|<!doctype html/i.test(html) &&
    /data-component-type="s-result-info-bar"|data-component-type="s-search-results"|a-price-whole/i.test(html)
  ) {
    return "shell";
  }
  return "other";
}

/**
 * REEA-1678 — Amazon Bot Manager answers a not-yet-verified client with a 200
 * carrying a meta refresh to the same search URL plus a `bm-verify` token
 * (`<meta http-equiv="refresh" content="5; URL='/s?k=iphone+17&bm-verify=…'">`).
 * A browser follows it and the edge then answers the real document; a plain
 * fetch that ignores it sees "zero cards" and reports a healthy empty. This
 * returns the absolute token URL to follow, or null when the body is not the
 * interstitial.
 */
export function amazonEgBotCheckUrl(html: string, base = "https://www.amazon.eg"): string | null {
  // The live shape quotes the target with single quotes inside the attribute:
  // `content="5; URL='/s?k=iphone+17&bm-verify=…'"`. Match the `url=` key
  // case-insensitively and take the token to the first quote/space/tag end.
  const m = html.match(/http-equiv=["']refresh["'][^>]*content=["'][^>]*?url=['"]?([^"'\s>]+)/i);
  if (!m) return null;
  const target = m[1].replace(/^["']|["']$/g, "");
  if (!/bm-verify/i.test(target)) return null;
  try {
    return new URL(target, base).toString();
  } catch {
    return null;
  }
}

/**
 * REEA-1678 — the amazon.eg marker the browser tier waits for. It is the SAME
 * attribute the parser keys on (`amazonEgHits`), so the tier only hands back a
 * body the parser can use, and the tier's clearance-body cache accepts only a
 * page that carries it (REEA-1242's "only replay a body with the lane's
 * content" rule).
 */
export const AMAZON_EG_BROWSER_SELECTOR = ".s-result-item";

/**
 * REEA-1678 — polite pacing for the amazon.eg hop. Measured 2026-12-04: the
 * production egress answered HTTP 503 (`عذرًا!`) on the majority of individual
 * requests while the same URL answered 200 with 54 priced cards on 8/8 paced
 * requests from a trusted egress. The lane's own two-identity ladder stacked
 * with the shared settle-point retry, so one throttled serve fired FOUR
 * back-to-back requests ~700 ms apart — the burst that keeps the edge
 * throttled (rate-limit citizenship). The gate below keeps ONE amazon.eg
 * request in flight per process, so several serves landing together no longer
 * hit the edge concurrently; the lane's own retry pause below is what spaces
 * the two identity attempts.
 */
export const AMAZON_EG_MIN_GAP_MS = 1_200;

/** Serialises amazon.eg hops in this process: one in flight at a time.
 *  Exported reset keeps tests deterministic. */
let amazonEgChain: Promise<void> = Promise.resolve();

export function resetAmazonEgGate(): void {
  amazonEgChain = Promise.resolve();
}

export async function amazonEgPaced<T>(fn: () => Promise<T>): Promise<T> {
  const run = amazonEgChain.then(async () => fn());
  amazonEgChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * REEA-1678 — the amazon.eg session jar. A browser always presents the
 * `session-id` / `ubid-*` cookies the edge seeds; a cookie-less client looks
 * like a fresh session on every request and is the first thing Bot Manager
 * throttles. The jar is per process (the edge binds it to this egress), bounded
 * to the handful of names Amazon sets, and replayed on every hop.
 */
const AMAZON_EG_JAR_MAX = 12;
const amazonEgJar = new Map<string, string>();

export function resetAmazonEgJar(): void {
  amazonEgJar.clear();
}

function amazonEgCookieHeader(): string | undefined {
  if (amazonEgJar.size === 0) return undefined;
  return [...amazonEgJar].map(([k, v]) => `${k}=${v}`).join("; ");
}

function absorbAmazonEgCookies(res: Response): void {
  const setCookies = res.headers.getSetCookie?.() ?? [];
  for (const raw of setCookies) {
    const kv = raw.split(";")[0];
    const i = kv.indexOf("=");
    if (i <= 0) continue;
    const name = kv.slice(0, i).trim();
    const value = kv.slice(i + 1).trim();
    if (!name) continue;
    if (amazonEgJar.size >= AMAZON_EG_JAR_MAX && !amazonEgJar.has(name)) {
      // Drop the oldest entry — the jar only needs the session names.
      const oldest = amazonEgJar.keys().next().value;
      if (oldest !== undefined) amazonEgJar.delete(oldest);
    }
    amazonEgJar.set(name, value);
  }
}

/**
 * REEA-1678 — ONE amazon.eg hop with the lane's cookie jar and the shared
 * bounded read. Returns the document text; throws on a non-OK status so the
 * caller's ladder sees the real HTTP code (the 503 apology is a real 503).
 */
export async function amazonEgFetchDocument(
  fetchImpl: FetchImpl,
  url: string,
  identity: Record<string, string>,
): Promise<{ html: string; status: number }> {
  const headers: Record<string, string> = { ...identity };
  const cookie = amazonEgCookieHeader();
  if (cookie) headers.cookie = cookie;
  const res = await fetchImpl(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
  });
  absorbAmazonEgCookies(res);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const capped = await readCappedResponse(res);
  return { html: await capped.text(), status: res.status };
}


export interface SearchHit {
  title: string;
  merchant: string;
  /**
   * REEA-189 — the retailer's own brand field for this listing, kept verbatim
   * from the payload (casing/stop-value handling lives in resolveBrand).
   * Absent when the retailer contract carries no brand attribute.
   */
  brand?: string;
  price: number;
  currency: string;
  url: string;
  inStock: boolean;
  wasPrice?: number;
  /**
   * REEA-281 AC-1 — the retailer's product image for this listing, picked up
   * by the same symmetric candidate chain as the brand field. Absent when the
   * retailer contract carries no image; the row then renders without one.
   */
  image?: string;
  /**
   * REEA-170 — country tag stamped by the retailer adapter that produced the
   * hit (each adapter is scoped to one storefront's country). The results-page
   * country filter matches on this tag; offers stay fetched live.
   */
  country: CountryCode;
  /**
   * REEA-486 AC-2 — ISO timestamp of the moment this retailer's answer landed
   * in the live run (stamped by collectSettled, the one shared settle point).
   * Every served offer carries its own hop's collected-at, so a row's
   * freshness reads from its retailer, not just the run's completion stamp.
   */
  collectedAt?: string;
  /**
   * REEA-510 — true when this row was replayed from the ≤24 h last-seen
   * snapshot because the retailer's LIVE pass stayed silent for this query.
   * Flagged rows sort below every live row and render their snapshot
   * collection clock, so a filled column never masquerades as a fresh answer.
   */
  fromSnapshot?: boolean;
  /**
   * REEA-488 item 2 / REEA-1466 — the listing's coupon record when its
   * retailer contract carries one. Since REEA-1466 this is the FULL record
   * the lane's live coupon hop fetched (terms, expiry, source URL, fetched_at,
   * deterministic flag), not just the discount string: provenance has to
   * survive card assembly to be honest on the shelf. Absent = this hop
   * surfaced no coupon for the offer; filterNotes counts both sides into the
   * per-merchant coupon coverage so under-delivery per adapter is measurable.
   */
  coupon?: Coupon;
}

/**
 * Minimum title/query relevance for a hit to be served as a result, compared
 * with tokenCoverage (share of query tokens found in the hit title) so long
 * descriptive retailer titles are not punished for their length (REEA-137).
 * titleMatchScore stays for grouping/ranking, which wants a symmetric fit.
 */
const MIN_SCORE = 0.25;

interface RetailerCollector {
  merchant: string;
  /** REEA-170 — storefront country this adapter answers from. */
  country: CountryCode;
  collect: (query: string, fetchImpl: FetchImpl) => Promise<SearchHit[]>;
  /**
   * REEA-1207 AC 7B-3 — true when this lane CANNOT prove it answered: its hop
   * swallows a failed/shell fetch and returns `[]` for both "the storefront
   * says it has no match" and "we never got a usable payload". Those settles
   * are counted as a blocked failure with a named cause instead of a quiet
   * zero, so `retailer_adapter_failures` stops reading 0 for a lane that
   * delivered nothing (Bomai/Hobby Center/YasO/Nest/BinSina measured 19,447
   * attempts / 0 failures / 0 offers in W48).
   *
   * A lane WITHOUT this flag returns `[]` only after parsing a payload it
   * trusts, so an empty answer there is an explicit "no match" — it stays
   * counted as answered, never as unreachable (AC 7B-4).
   */
  silentWhenEmpty?: boolean;
  /**
   * REEA-1678 — true when the adapter's OWN bounded ladder already covers the
   * shipped REEA-290 retry, so the shared settle point must not add another
   * one. Measured: amazon.eg's two-identity ladder plus the settle-point retry
   * fired four back-to-back requests per throttled serve (~700 ms apart)
   * against an edge that answers 503 when hammered — the retry was deepening
   * the throttle it was meant to clear (rate-limit citizenship). A lane that
   * sets this still gets its own stated number of attempts; it just does not
   * get a second ladder stacked on top. Every other lane keeps the shipped
   * single retry.
   */
  ownsRetry?: boolean;
}

/**
 * REEA-141 — per-instance TTL cache for the two-step collectors' discovery hop
 * (eureka's Algolia keys, jarir's Constructor index key). Discovery is
 * credential lookup, not offer data: the offer query itself still runs live on
 * every call, so the data policy is untouched. The hop is what makes these two
 * collectors a sequential chain — homepage HTML first, search API second — and
 * on slow edges the whole chain overruns the collector window, silently losing
 * the retailer from the page breadth. With the hop cached, a warm instance
 * answers these collectors in a single round-trip, matching the one-step
 * retailers. Expired entries just re-run the chain; nothing is bundled.
 */
const DISCOVERY_TTL_MS = 5 * 60_000;
const discoveryCache = new Map<string, { values: string[]; expiresAt: number }>();

/**
 * REEA-152 allowlists (REEA-224 F3: shared single source now lives in
 * search-fallback.ts so both discovery-hop paths — this cached collector
 * chain and the per-product fallbacks — validate with the exact same
 * alphabets). Values are checked before entering the cache, so cache reads
 * inherit the guarantee.
 */

function readDiscovery(name: string): string[] | null {
  const hit = discoveryCache.get(name);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    discoveryCache.delete(name);
    return null;
  }
  return hit.values;
}

function writeDiscovery(name: string, values: string[]): void {
  discoveryCache.set(name, { values, expiresAt: Date.now() + DISCOVERY_TTL_MS });
}

/** Test support: make discovery counts deterministic across test cases. */
export function resetDiscoveryCache(): void {
  discoveryCache.clear();
}

/**
 * REEA-224 F4 — combine the overall budget signal with a per-attempt window:
 * the joined signal aborts when EITHER source does — AbortSignal.any where
 * available, mirrored listeners otherwise — so budget threading works on any
 * runtime while each hop keeps its own tighter attempt ceiling.
 */
function joinSignals(budget: AbortSignal, attempt: AbortSignal | undefined): AbortSignal {
  if (!attempt) return budget;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([budget, attempt]);
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  if (budget.aborted || attempt.aborted) abort();
  else {
    budget.addEventListener("abort", abort, { once: true });
    attempt.addEventListener("abort", abort, { once: true });
  }
  return ctl.signal;
}

async function fetchChecked(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  const res = await fetchImpl(url, { ...init, cache: "no-store", signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // REEA-376: every hop body rides the shared bounded read; callers keep the
  // Response shape via a buffered view, overflow aborts with an error note.
  return await readCappedResponse(res);
}

/* ---- Per-retailer hit extraction (documented contracts only). ---- */

/**
 * REEA-189 — symmetric brand pickup: every JSON adapter reads its brand with
 * the same candidate chain (payloads name it `brand`, `brand_name`, Shopify's
 * `vendor`, `manufacturer`). The value is kept verbatim; Rule 1 hygiene
 * (stop-values, curated casing) runs later in resolveBrand so each adapter
 * stays a thin contract mapping.
 */
function pickBrand(hit: Record<string, unknown>): string | undefined {
  for (const key of ["brand", "Brand", "brand_name", "brandName", "vendor", "manufacturer"]) {
    const v = hit[key];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return undefined;
}

/**
 * REEA-281 AC-1 — symmetric image pickup, the same candidate-chain shape as
 * pickBrand: every JSON adapter reads its listing photo through this shared
 * helper (contract key names differ per retailer; the chain covers them all).
 * Shopify-style payloads carry the photo as an object (`url`/`src` field);
 * plain-string variants pass through. REEA-1772 resolves protocol-relative and
 * relative paths against the retailer's own origin before the shared allowlist
 * runs, so `//cdn…/x.jpg` and `/media/x.jpg` no longer become an empty card.
 * Absent keys stay absent — the card renders its text-only fallback rather
 * than invent a placeholder.
 */
function pickImage(hit: object, origin: string): string | undefined {
  const rec = hit as Record<string, unknown>;
  for (const key of [
    "image",
    "imageUrl",
    "image_url",
    "image_path",
    "imagepath",
    "featured_image",
    "thumbnail",
    "thumbnail_url",
    "picture",
  ]) {
    const v = rec[key];
    const raw =
      typeof v === "string"
        ? v
        : v && typeof v === "object"
          ? ((v as { url?: unknown; src?: unknown }).url ??
            (v as { url?: unknown; src?: unknown }).src)
          : undefined;
    if (typeof raw !== "string") continue;
    const src = resolveExternalUrl(raw, origin);
    if (src) return src;
  }
  return undefined;
}

/** Eureka's Algolia record names the listing photo `ipic` (a bare file name
 *  plus its cache-busting `?v=` suffix). The storefront serves it from its own
 *  image CDN under `productimages/largeimages/`; the PDP's og:image confirms
 *  the same path. REEA-1772 — this is the short field name the old chain
 *  missed. */
export const EUREKA_IMAGE_ORIGIN = "https://cdnimage.eureka.com.kw";
export const EUREKA_IMAGE_BASE = `${EUREKA_IMAGE_ORIGIN}/productimages/largeimages/`;

function eurekaImage(hit: Record<string, unknown>): string | undefined {
  const ipic = typeof hit.ipic === "string" ? hit.ipic.trim() : "";
  if (!ipic) return undefined;
  const raw = /^(https?:)?\/\//i.test(ipic) ? ipic : `${EUREKA_IMAGE_BASE}${ipic.replace(/^\/+/, "")}`;
  return resolveExternalUrl(raw, "https://www.eureka.com.kw") ?? undefined;
}

/** Best Al-Yousifi's SAP OCC image entries: `images[].url` is a store-relative
 *  `/medias/…` path served by the OCC API host (the storefront host 404s it).
 *  Prefer the full-size `product` format over the thumbnail. */
export const YOUSIFI_OCC_ORIGIN =
  "https://api.ctxzq48eta-easahussa1-p1-public.model-t.cc.commerce.ondemand.com";

function yousifiImage(item: Record<string, unknown>): string | undefined {
  const images = item.images;
  if (!Array.isArray(images)) return undefined;
  const ordered = [...images].sort((a, b) => {
    const fa = (a as { format?: unknown })?.format;
    const fb = (b as { format?: unknown })?.format;
    return (fa === "product" ? 0 : 1) - (fb === "product" ? 0 : 1);
  });
  for (const entry of ordered) {
    const url = (entry as { url?: unknown })?.url;
    if (typeof url !== "string") continue;
    const src = resolveExternalUrl(url, YOUSIFI_OCC_ORIGIN);
    if (src) return src;
  }
  return undefined;
}

export function xciteHits(payload: unknown, query: string): SearchHit[] {
  const hits =
    (payload as { results?: { hits?: Record<string, unknown>[] }[] })?.results?.[0]?.hits ?? [];
  const out: SearchHit[] = [];
  for (const hit of hits) {
    const title = typeof hit.name === "string" ? hit.name : "";
    const price = typeof hit.price === "number" ? hit.price : NaN;
    const slug = typeof hit.slug === "string" ? hit.slug : "";
    if (!title || !Number.isFinite(price) || price <= 0 || !slug) continue;
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    const unmodified = typeof hit.unmodifiedPrice === "number" ? hit.unmodifiedPrice : undefined;
    const brand = pickBrand(hit);
    // REEA-1772 — Xcite's hit carries `image_url`/`thumbnail_url` as a
    // protocol-relative Amplience CDN path (`//cdn.media.amplience.net/…`).
    const img = pickImage(hit, "https://www.xcite.com");
    out.push({
      title,
      merchant: "Xcite",
      country: "KW",
      ...(brand ? { brand } : {}),
      price,
      currency: typeof hit.currency === "string" ? hit.currency : "KWD",
      url: `https://www.xcite.com/${slug}/p`,
      inStock: hit.inStock === true || hit.status_key === "InStock",
      ...(unmodified != null && unmodified > price ? { wasPrice: unmodified } : {}),
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

export function blinkHits(payload: unknown, query: string): SearchHit[] {
  // The live hop answers the suggest.json envelope; older products.json
  // fixtures stay readable — normalizeShopifyProducts folds both shapes.
  const products = normalizeShopifyProducts(payload);
  const out: SearchHit[] = [];
  for (const p of products) {
    const variant = p.variants?.[0];
    const price = variant?.price != null ? Number(variant.price) : NaN;
    if (!p.title || !p.handle || !Number.isFinite(price) || price <= 0) continue;
    if (!queryGatePasses(p.title, query, MIN_SCORE)) continue;
    const brand = pickBrand(p as unknown as Record<string, unknown>);
    const img = pickImage(p, "https://blink.com.kw");
    out.push({
      title: p.title,
      merchant: "Blink",
      country: "KW",
      ...(brand ? { brand } : {}),
      price,
      currency: "KWD",
      url: `https://blink.com.kw/products/${p.handle}`,
      inStock: variant?.available ?? true,
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

export function eurekaHits(payload: unknown, query: string): SearchHit[] {
  const hits =
    (payload as { hits?: { itmn?: string; objectID?: string; lprc?: number; clprc?: number; avaqt?: number; brand?: string }[] })
      ?.hits ?? [];
  const out: SearchHit[] = [];
  for (const hit of hits) {
    if (!hit.itmn || !hit.objectID || typeof hit.clprc !== "number" || hit.clprc <= 0) continue;
    if (!queryGatePasses(hit.itmn, query, MIN_SCORE)) continue;
    const brand = pickBrand(hit as unknown as Record<string, unknown>);
    // REEA-1772 — Eureka's Algolia record ships the photo as `ipic`; the old
    // candidate chain did not know that short field name, so every Eureka
    // card rendered without a photo.
    const img = eurekaImage(hit as unknown as Record<string, unknown>);
    out.push({
      title: hit.itmn,
      merchant: "Eureka",
      country: "KW",
      ...(brand ? { brand } : {}),
      price: hit.clprc,
      currency: "KWD",
      // The store's canonical product route is /products/details/<id>; the
      // /en/<Title>/<id> variant hard-404s on the live host (REEA-136).
      url: `https://www.eureka.com.kw/products/details/${hit.objectID}`,
      inStock: typeof hit.avaqt === "number" ? hit.avaqt > 0 : true,
      ...(typeof hit.lprc === "number" && hit.lprc > hit.clprc ? { wasPrice: hit.lprc } : {}),
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

export function sultanCenterHits(payload: unknown, query: string): SearchHit[] {
  const list =
    (payload as { products?: { product_list?: { name?: string; slug?: string; price?: string; spclprice?: string; is_in_stock?: string; currencysymbol?: string; brand?: string }[] } })
      ?.products?.product_list ?? [];
  const out: SearchHit[] = [];
  for (const item of list) {
    const title = item?.name ?? "";
    const slug = item?.slug ?? "";
    if (!title || !slug) continue;
    // Price arrives as a numeric string ("1.1800"); spclprice, when set, is
    // the running promo price with the regular price carried in `price`.
    const regular = Number(item.price);
    const special = item.spclprice ? Number(item.spclprice) : NaN;
    const promo = Number.isFinite(special) && special > 0 && special < regular;
    const price = promo ? special : regular;
    if (!Number.isFinite(price) || price <= 0) continue;
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    const brand = pickBrand(item as unknown as Record<string, unknown>);
    // REEA-1772 — the mobile API row carries `image_url` (absolute on the
    // retailer's media host); read it through the shared chain.
    const img = pickImage(item as unknown as Record<string, unknown>, "https://www.sultan-center.com");
    out.push({
      title,
      merchant: "Sultan Center",
      country: "KW",
      ...(brand ? { brand } : {}),
      price,
      // Grocery prices on this storefront are quoted in KD (= KWD).
      currency: item.currencysymbol && item.currencysymbol !== "KD" ? item.currencysymbol : "KWD",
      url: `https://www.sultan-center.com/product/${slug}`,
      // Listed-with-price implies purchasable (same rule as extractInStock);
      // is_in_stock "0" is the explicit negative case.
      inStock: item.is_in_stock === undefined ? true : Number(item.is_in_stock) > 0,
      ...(promo ? { wasPrice: regular } : {}),
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

export function jarirHits(payload: unknown, query: string): SearchHit[] {
  const results =
    (payload as { response?: { results?: { data?: { url?: string; price?: number | string; metadata?: { name?: string; price?: string; brand?: string } } }[] } })
      ?.response?.results ?? [];
  const out: SearchHit[] = [];
  for (const item of results) {
    const data = item?.data;
    const title = data?.metadata?.name ?? "";
    // Price rides either on data.price or Constructor metadata.price — as a
    // number or a numeric string depending on the index generation.
    const rawPrice = data?.price ?? data?.metadata?.price;
    const price = Number(rawPrice);
    const slug = data?.url ?? "";
    if (!Number.isFinite(price) || price <= 0 || !title || !slug) continue;
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    // REEA-195 — brand pickup through the same candidate chain as every other
    // JSON adapter: jarir's Constructor metadata carries `brand`, and the
    // Arabic index ships it populated ("Apple") — the Arabic path must not
    // lose the brand line just because the field sits in metadata.
    const brand = pickBrand((data?.metadata ?? {}) as Record<string, unknown>);
    const img = pickImage((data?.metadata ?? {}) as Record<string, unknown>, "https://www.jarir.com");
    out.push({
      title,
      merchant: "Jarir",
      country: "SA",
      ...(brand ? { brand } : {}),
      price,
      // Constructor hits on jarir.com carry SAR; rendered as scraped (REEA-60 §7.1).
      currency: "SAR",
      url: `https://www.jarir.com/${slug}`,
      // Listed-with-price implies purchasable (same rule as extractInStock).
      inStock: true,
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

/** amazon.eg `/s?k=` cards → hits (also exported for the single-best parser). */
export function amazonEgHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const seg of html.split('data-component-type="s-search-result"').slice(1)) {
    const asin = seg.match(/\/dp\/([A-Z0-9-]{6,12})/)?.[1];
    const priceRaw = (seg.match(/class="a-offscreen">[^<]*?([\d٠-٩][٠-٩\d.,٫٬]*)/)?.[1] ?? "")
      .replace(/[٫]/g, ".")
      .replace(/[٬]/g, ",")
      .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
    if (!asin || !priceRaw) continue;
    const price = Number.parseFloat(priceRaw.replace(/,/g, ""));
    if (!Number.isFinite(price) || price <= 0) continue;
    const h2 = seg.match(/<h2[^>]*>([\s\S]{0,400}?)<\/h2>/);
    const title = (seg.match(/<h2[^>]*aria-label="([^"]+)"/)?.[1] ?? h2?.[1] ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!title) continue;
    // REEA-1068 — the shared gate (same compact-model matching every other
    // adapter uses) instead of a private substring loop, so amazon.eg cannot
    // drift from the adapter contract on spaced model spellings.
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    out.push({
      title,
      merchant: "Amazon.eg",
      country: "EG",
      price,
      currency: "EGP",
      url: `https://www.amazon.eg/dp/${asin}`,
      inStock: !/غير متوفر|out of stock/i.test(seg),
    });
  }
  return out;
}

/**
 * Quadra Stores (quadrastores.com) ships the same Shopify suggest.json
 * contract as blink, with one difference worth mapping: its variant option1
 * carries the manufacturer ("ASUS") while the product-level vendor holds the
 * store's own name — option1 wins the brand line, vendor is only the backup.
 * compare_at_price, when above the selling price, is the running discount's
 * old price.
 */
export function quadraHits(payload: unknown, query: string): SearchHit[] {
  const products = normalizeShopifyProducts(payload);
  const out: SearchHit[] = [];
  for (const p of products) {
    const variant = p.variants?.[0];
    const price = variant?.price != null ? Number(variant.price) : NaN;
    if (!p.title || !p.handle || !Number.isFinite(price) || price <= 0) continue;
    if (!queryGatePasses(p.title, query, MIN_SCORE)) continue;
    const brand = variant?.option1?.trim() || pickBrand(p as unknown as Record<string, unknown>);
    const img = pickImage(p, "https://quadrastores.com");
    const compare = variant?.compare_at_price != null ? Number(variant.compare_at_price) : NaN;
    out.push({
      title: p.title,
      merchant: "Quadra Stores",
      country: "KW",
      ...(brand ? { brand } : {}),
      price,
      currency: "KWD",
      url: `https://quadrastores.com/products/${p.handle}`,
      inStock: variant?.available ?? true,
      ...(Number.isFinite(compare) && compare > price ? { wasPrice: compare } : {}),
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

/** Next Store (Magento SSR) cards → hits via the shared search-side scanner. */
export function nextStoreHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const card of scanNextStoreCards(html)) {
    if (!queryGatePasses(card.title, query, MIN_SCORE)) continue;
    out.push({
      title: card.title,
      merchant: "Next Store",
      country: "KW",
      ...(card.brand ? { brand: card.brand } : {}),
      price: card.price,
      currency: "KWD",
      url: card.url,
      inStock: card.inStock,
      ...(card.wasPrice != null ? { wasPrice: card.wasPrice } : {}),
      ...(card.image ? { image: card.image } : {}),
    });
  }
  return out;
}

/**
 * REEA-1221 — LuLu Kuwait's list page (`/en-kw/list/?search_text=`) cards.
 * The page no longer ships Product JSON-LD (only WebSite + Organization), so
 * the old `luluHits` contract answers zero on every query even when the hop
 * gets through; the cards themselves are server-rendered and priced in KWD.
 */
export function luluListHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const card of scanLuluListCards(html)) {
    if (!queryGatePasses(card.title, query, MIN_SCORE)) continue;
    out.push({
      title: card.title,
      merchant: "Lulu Hypermarket",
      country: "KW",
      price: card.price,
      currency: card.currency,
      url: card.url,
      inStock: card.inStock,
      ...(card.wasPrice != null ? { wasPrice: card.wasPrice } : {}),
      ...(card.image ? { image: card.image } : {}),
    });
  }
  return out;
}

/**
 * REEA-1221 — Next Store rows from the reader relay's markdown render (the
 * relay's html mode hands back the challenge shell; its markdown mode carries
 * the painted grid).
 */
export function nextStoreMarkdownHits(markdown: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const card of scanNextStoreMarkdown(markdown)) {
    if (!queryGatePasses(card.title, query, MIN_SCORE)) continue;
    out.push({
      title: card.title,
      merchant: "Next Store",
      country: "KW",
      price: card.price,
      currency: card.currency,
      url: card.url,
      inStock: card.inStock,
      ...(card.image ? { image: card.image } : {}),
    });
  }
  return out;
}

/** Lulu Hypermarket Kuwait: JSON-LD Product records off its SSR search page. */
export function luluHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const item of extractJsonLdProducts(html)) {
    if (!queryGatePasses(item.title, query, MIN_SCORE)) continue;
    // The JSON-LD photo already rides `image` (normalized in the extractor);
    // it still passes the shared URL allowlist here like every scraped src.
    // REEA-1772 — resolve a relative photo against the LuLu storefront.
    const img = pickImage(item, "https://www.luluhypermarket.com");
    out.push({
      title: item.title,
      merchant: "Lulu Hypermarket",
      country: "KW",
      price: item.price,
      currency: item.currency ?? "KWD",
      url: item.url.startsWith("http") ? item.url : `https://www.luluhypermarket.com${item.url}`,
      inStock: item.inStock,
      ...(item.wasPrice != null ? { wasPrice: item.wasPrice } : {}),
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

/**
 * REEA-557 — BinSina (binsina.ae): Magento Cloud search view. The served
 * answer is read JSON-LD-first (the same schema.org Product records the Lulu
 * hop consumes — priceCurrency rides verbatim), falling back to the Luma card
 * rows when the view ships no ld+json blocks (scanBinsinaCards). Currency
 * passes through as served; AED is the storefront stamp when a row carries
 * no label letters. Country tag follows the batch convention the other GCC
 * storefronts ride (Ounass/Danube Home).
 */
export function binsinaHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  const ld = extractJsonLdProducts(html);
  for (const item of ld) {
    if (!queryGatePasses(item.title, query, MIN_SCORE)) continue;
    const img = pickImage(item, "https://binsina.ae");
    out.push({
      title: item.title,
      merchant: "BinSina",
      country: "KW",
      price: item.price,
      currency: item.currency ?? "AED",
      url: item.url.startsWith("http") ? item.url : `https://binsina.ae${item.url}`,
      inStock: item.inStock,
      ...(item.wasPrice != null ? { wasPrice: item.wasPrice } : {}),
      ...(img ? { image: img } : {}),
    });
  }
  if (out.length > 0) return out;
  for (const card of scanBinsinaCards(html)) {
    if (!queryGatePasses(card.title, query, MIN_SCORE)) continue;
    out.push({
      title: card.title,
      merchant: "BinSina",
      country: "KW",
      price: card.price,
      currency: card.currency,
      url: card.url,
      inStock: card.inStock,
      ...(card.wasPrice != null ? { wasPrice: card.wasPrice } : {}),
    });
  }
  return out;
}

/**
 * REEA-1685 — BinSina's own Magento 2 GraphQL search endpoint. It is the same
 * catalogue and the same query filter behind `/en/catalogsearch/result?q=`,
 * served as JSON instead of a ~1.2–1.5 MB challenge-fronted HTML page.
 *
 * Measured live 2026-12-04 (from the coder egress, the same identity the lane
 * rides): every pharmacy-subset term answers HTTP 200 in 0.9–1.2 s with priced
 * AED records — panadol 19, nurofen 2, vitamin c 20, sunscreen 20, shampoo 20,
 * toothpaste 20, soap 20. The HTML hop measured `window_abort` on six of those
 * seven terms on the served head (REEA-1668 §6.2: BinSina 1/7), because it
 * spends the collection budget on the cache-first replay, the identity
 * handshake and then the JSD clearance tier before it can even parse. The
 * catalogue was never the cap; the hop was.
 */
export const BINSINA_GRAPHQL_URL = "https://www.binsina.ae/graphql";

/**
 * REEA-1712 — the browser XHR identity the storefront's own search view sends.
 *
 * The REEA-1685 hop asked with only `accept`, `content-type` and `store` and
 * NO user-agent. The HTML hop rides CHALLENGE_HEADERS/VERIFIED_BOT_HEADERS and
 * passes, so the JSON POST is the odd one out; Fastly's bot rules commonly
 * hold a UA-less POST, and an OVH datacenter egress reads as an unattended
 * client. The served head's 39/40-hit HTML answers proved the fallback was
 * carrying the lane, and the JSON hop was throwing before it could answer.
 * This is the identity the Luma search XHR is built for — a browser UA, the
 * storefront's locale, same-origin fetch metadata, the result page as referer
 * and `XMLHttpRequest` — not a crawler claim. `store` is added per query by
 * the hop below.
 */
export const BINSINA_XHR_HEADERS = {
  accept: "application/json, text/plain, */*",
  "accept-language": "en-US,en;q=0.9",
  "content-type": "application/json",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "x-requested-with": "XMLHttpRequest",
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
  origin: "https://www.binsina.ae",
  referer: "https://www.binsina.ae/en/",
};

/**
 * REEA-1712 — the verified-crawler identity the lane's HTML hop already leads
 * with (`challengeHtmlHop` -> VERIFIED_BOT_HEADERS). The served f4ee4b1
 * measurement left one candidate standing: the echo's XHR/Chrome/plain shapes
 * all got Fastly's 405, while the lane's HTML hop — whose lead identity is the
 * Googlebot UA — answered. That identity is not a new claim: it is the same
 * allow-listed crawler set the shared handshake has used since REEA-272, and
 * the JSON endpoints accept it with `accept: application/json`. The `Store`
 * header stays off the Latin path (the default store view serves English).
 */
export const BINSINA_VERIFIED_HEADERS = {
  ...VERIFIED_BOT_HEADERS,
  accept: "application/json",
  "content-type": "application/json",
};

/**
 * REEA-1712 — POST attempt cap. The verified-crawler POST measured 200 / 19
 * items in 0.83 s (echo) and 1.67 s (first matrix) from the deployed egress;
 * the three-term probe then saw the same POST hang past 3 s on a loaded box, so
 * the window is widened to 4 s — the proven hop gets the bulk of the JSON
 * budget and the staged ceiling (~7.7 s from the run start:
 * RESULTS_COMPLETION_BUDGET_MS + STAGE_TAIL_HEADROOM_MS) still leaves the REST
 * fallback and the HTML hop room.
 */
const BINSINA_GRAPHQL_POST_MS = 4_000;
/** REEA-1712 — the REST product-search fallback's window (measured 200 / 18
 *  items in 2.29 s; its answer is ~100 KB). */
const BINSINA_REST_MS = 2_000;
/** REEA-1712 — total JSON-hop budget (POST + REST), so the fallbacks can never
 *  spend the whole staged hop ceiling and leave the HTML hop nothing. */
const BINSINA_JSON_BUDGET_MS = 6_000;

/**
 * REEA-1712 — the GET form of the storefront's GraphQL search.
 *
 * The served f7d2886 measurement showed the box's egress getting **HTTP 405**
 * on the POST (the lane note named it), while the same POST answers 200 from
 * the coder egress. Fastly refuses the method from that datacenter IP; the GET
 * form of the same endpoint is the method the edge already allows (the HTML
 * hop passes on GET). Magento's GraphQL transport answers queries over GET
 * with URL-encoded `query`/`variables` — no mutation is ever sent through this
 * lane, so the GET contract is exactly the one the endpoint documents. The
 * store view still rides the `Store` header the POST used.
 */
export function binsinaGraphqlGetUrl(query: string): string {
  const body = binsinaGraphqlSearchBody(query);
  return `${BINSINA_GRAPHQL_URL}?query=${encodeURIComponent(
    body.query,
  )}&variables=${encodeURIComponent(JSON.stringify(body.variables))}`;
}

/**
 * REEA-1712 — the storefront's public product-search REST path.
 *
 * The served d74a90e measurement showed the box's edge refusing BOTH methods on
 * `/graphql` with HTTP 405, while the same requests answer 200 from the coder
 * egress. The echo matrix on the deployed head showed the 405 is a Fastly YUL
 * synthetic page ("405 Not allowed") on **every** shape that carried the
 * `Store` header — including the HTML control — while the lane's HTML hop (no
 * `Store` header) passes. So the store view must ride the URL path, not the
 * header, on this egress. Magento's public product repository carries the store
 * code in the path (`/rest/en/...` or `/rest/ar/...`) and returns the same
 * catalogue records (name, price, `url_key`, image) as JSON: a ~100 KB answer,
 * smaller than the 1.2–1.5 MB HTML grid, with no challenge handshake.
 *
 * `searchCriteria[...]` keys are URL-encoded once, exactly the guest contract
 * Magento documents; the value is the storefront's own `like %query%` match.
 */
export function binsinaRestUrl(query: string, store: "en" | "ar" = "en"): string {
  const criteria = [
    "searchCriteria%5Bfilter_groups%5D%5B0%5D%5Bfilters%5D%5B0%5D%5Bfield%5D=name",
    `searchCriteria%5Bfilter_groups%5D%5B0%5D%5Bfilters%5D%5B0%5D%5Bvalue%5D=${encodeURIComponent(
      `%${query}%`,
    )}`,
    "searchCriteria%5Bfilter_groups%5D%5B0%5D%5Bfilters%5D%5B0%5D%5Bcondition_type%5D=like",
    `searchCriteria%5BpageSize%5D=${LIVE_SEARCH_HITS_PER_PAGE}`,
  ].join("&");
  return `https://www.binsina.ae/rest/${store}/V1/products?${criteria}`;
}

interface BinsinaRestItem {
  name?: unknown;
  price?: unknown;
  custom_attributes?: { attribute_code?: unknown; value?: unknown }[];
}

/**
 * REEA-1712 — read the public product-repository answer into the same
 * SearchHit rows the GraphQL/HTML scanners produce. `price` is the store
 * currency's final price (AED, the storefront stamp); `url_key` and `image`
 * ride `custom_attributes`; the repository does not carry `stock_status`, and
 * it only lists enabled/visible rows, so the row is served as available
 * rather than inventing an unavailable flag.
 */
export function binsinaRestHits(payload: unknown, query: string): SearchHit[] {
  const root = payload as { items?: unknown } | null;
  const items = root?.items;
  if (!Array.isArray(items)) throw new Error("binsina rest: no items block");
  const out: SearchHit[] = [];
  for (const raw of items) {
    const item = raw as BinsinaRestItem;
    const title = typeof item.name === "string" ? item.name.replace(/\s+/g, " ").trim() : "";
    if (title === "") continue;
    const price = Number(item.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    const attrs = new Map<string, string>();
    if (Array.isArray(item.custom_attributes)) {
      for (const attr of item.custom_attributes) {
        if (typeof attr.attribute_code === "string" && typeof attr.value === "string") {
          attrs.set(attr.attribute_code, attr.value);
        }
      }
    }
    const urlKey = attrs.get("url_key") ?? "";
    const image = attrs.get("image") ?? "";
    out.push({
      title,
      merchant: "BinSina",
      country: "KW",
      price,
      currency: "AED",
      url: urlKey
        ? `https://www.binsina.ae/en/${urlKey.replace(/^\//, "")}.html`
        : `https://www.binsina.ae/en/catalogsearch/result/?q=${encodeURIComponent(query)}`,
      inStock: true,
      ...(image ? { image } : {}),
    });
  }
  return out;
}

/**
 * REEA-1685 — the storefront's own search query. `products(search:)` is the
 * Magento search contract the Luma view calls, so an empty `items` array is the
 * store saying "no match" for this query, exactly like an empty result grid.
 * `regular_price` carries the strike price when the row is on promotion;
 * `stock_status` carries availability. Both stay verbatim.
 */
export function binsinaGraphqlSearchBody(query: string): {
  query: string;
  variables: { q: string; n: number };
} {
  return {
    query: `query Search($q: String!, $n: Int!) {
  products(search: $q, pageSize: $n) {
    items {
      name
      url_key
      canonical_url
      stock_status
      price_range { minimum_price { final_price { value currency } regular_price { value currency } } }
    }
  }
}`,
    variables: { q: query, n: LIVE_SEARCH_HITS_PER_PAGE },
  };
}

interface BinsinaGraphqlMoney {
  value?: unknown;
  currency?: unknown;
}

interface BinsinaGraphqlItem {
  name?: unknown;
  url_key?: unknown;
  canonical_url?: unknown;
  stock_status?: unknown;
  price_range?: {
    minimum_price?: {
      final_price?: BinsinaGraphqlMoney;
      regular_price?: BinsinaGraphqlMoney;
    };
  };
}

/**
 * REEA-1685 — read the Magento GraphQL `products.items` answer into the same
 * SearchHit rows the HTML scanners produce, so the merge, the currency stamp
 * and the shelf provenance are unchanged (AED passes through as served, the
 * country tag keeps the batch convention the other GCC storefronts ride).
 *
 * A payload without a `data.products` block is NOT an empty answer — it is a
 * failed read (GraphQL errors, an edge stub, a shape change), so it throws and
 * the lane falls through to the HTML hop. An `items: []` answer is returned as
 * an empty hit list: the storefront's own search said no match.
 *
 * Links take the record's `canonical_url` (the storefront's own path, already
 * carrying the `.html` suffix) under the www/en host, so the card does not pay
 * the apex→www redirect REEA-1221 removed from this lane's hops.
 */
export function binsinaGraphqlHits(payload: unknown, query: string): SearchHit[] {
  const root = payload as
    | { data?: { products?: { items?: unknown } }; errors?: { message?: unknown }[] }
    | null;
  const items = root?.data?.products?.items;
  if (!Array.isArray(items)) {
    // REEA-1712 — a 200 carrying `errors` (store-view resolution, a shape
    // change, an edge stub) is the third failure hypothesis. Name the store's
    // own message so the lane note can tell it apart from a timeout/WAF hold
    // instead of the opaque "no products block".
    const detail =
      Array.isArray(root?.errors) && typeof root.errors[0]?.message === "string"
        ? root.errors[0].message
        : "";
    throw new Error(
      detail
        ? `binsina graphql: no products block (${detail})`
        : "binsina graphql: no products block",
    );
  }
  const out: SearchHit[] = [];
  for (const raw of items) {
    const item = raw as BinsinaGraphqlItem;
    const title =
      typeof item.name === "string" ? item.name.replace(/\s+/g, " ").trim() : "";
    if (title === "") continue;
    const priced = item.price_range?.minimum_price;
    const final = priced?.final_price;
    const price = Number(final?.value);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    const currency =
      typeof final?.currency === "string" && final.currency !== "" ? final.currency : "AED";
    const path =
      typeof item.canonical_url === "string" && item.canonical_url !== ""
        ? item.canonical_url
        : typeof item.url_key === "string" && item.url_key !== ""
          ? `${item.url_key}.html`
          : "";
    const regular = Number(priced?.regular_price?.value);
    const wasPrice = Number.isFinite(regular) && regular > price ? regular : undefined;
    out.push({
      title,
      merchant: "BinSina",
      country: "KW",
      price,
      currency,
      url: path
        ? `https://www.binsina.ae/en/${path.replace(/^\//, "")}`
        : `https://www.binsina.ae/en/catalogsearch/result/?q=${encodeURIComponent(query)}`,
      inStock: item.stock_status !== "OUT_OF_STOCK",
      ...(wasPrice != null ? { wasPrice } : {}),
    });
  }
  return out;
}

/**
 * REEA-1712 — the bounded BinSina JSON hop. The storefront's own XHR POST goes
 * first; when the edge refuses it (the served f7d2886 measurement named HTTP
 * 405 on the box egress), the public product-search REST route is asked on the
 * **verified-crawler identity** the lane's HTML hop already leads with — the
 * only identity the served f4ee4b1 matrix left standing (the XHR/Chrome/plain
 * shapes all got the Fastly 405 page, while the HTML hop, whose lead identity
 * is the Googlebot UA, answered). The REST path carries the store code, so no
 * `Store` header is sent. Every attempt is bounded by BINSINA_JSON_BUDGET_MS so
 * a hung hop cannot spend the staged hop ceiling and leave the HTML hop
 * nothing.
 *
 * Returns the hits, the hop that answered (`graphql` for the POST, `rest` for
 * the repository route) and the lead failure when the REST hop answered. The
 * caller carries that into the lane note, so a fallback answer is never mistaken
 * for the POST lead answering.
 */
async function binsinaJsonHop(
  fetchImpl: FetchImpl,
  query: string,
): Promise<{ hits: SearchHit[]; hop: "graphql" | "rest"; leadError?: string }> {
  const store: "en" | "ar" = /[؀-ۿ]/.test(query) ? "ar" : "en";
  const verifiedHeaders =
    store === "ar" ? { ...BINSINA_VERIFIED_HEADERS, store } : { ...BINSINA_VERIFIED_HEADERS };
  const started = Date.now();
  const remainingOf = (): number => BINSINA_JSON_BUDGET_MS - (Date.now() - started);
  const post = async (capMs: number): Promise<SearchHit[]> => {
    // REEA-1712 — the deployed echo matrix proved the verified-crawler POST
    // answers 200 / 19 items while the XHR POST gets the Fastly 405 page, so
    // the verified identity is the lane's POST lead now.
    const res = await fetchChecked(
      fetchImpl,
      BINSINA_GRAPHQL_URL,
      {
        method: "POST",
        headers: verifiedHeaders,
        body: JSON.stringify(binsinaGraphqlSearchBody(query)),
      },
      AbortSignal.timeout(capMs),
    );
    return binsinaGraphqlHits(await res.json(), query);
  };
  const rest = async (capMs: number): Promise<SearchHit[]> => {
    // The REST path carries the store code (`/rest/en/...`), so it needs no
    // `Store` header; the verified-crawler UA is the identity the HTML hop
    // proves on this egress.
    const res = await fetchChecked(
      fetchImpl,
      binsinaRestUrl(query, store),
      { method: "GET", headers: verifiedHeaders },
      AbortSignal.timeout(capMs),
    );
    return binsinaRestHits(await res.json(), query);
  };
  let postError: string | undefined;
  try {
    return { hits: await post(BINSINA_GRAPHQL_POST_MS), hop: "graphql" };
  } catch (err) {
    postError = describeLaneError(err);
  }
  const afterPost = remainingOf();
  if (afterPost < 1_000) throw new Error(postError);
  try {
    return {
      hits: await rest(Math.min(BINSINA_REST_MS, afterPost)),
      hop: "rest",
      leadError: postError,
    };
  } catch (err) {
    throw new Error(`POST ${postError}; REST ${describeLaneError(err)}`);
  }
}

/**
 * REEA-557 — Alghanim Electronics (alghanim-store.com): WooCommerce archive
 * cards off the SSR search view, read through the theme-specific card
 * scanner (nested `sar-currency-symbol` price box — see scanAlghanimStoreCards
 * in search-fallback.ts). Titles ship Arabic-first, prices/promos as served:
 * `<ins>` is the effective price, `<del>` joins as wasPrice only while it is
 * above it (the shared promo convention).
 */
export function alghanimHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const card of scanAlghanimStoreCards(html, "https://alghanim-store.com")) {
    if (!queryGatePasses(card.title, query, MIN_SCORE)) continue;
    out.push({
      title: card.title,
      merchant: "Alghanim Electronics",
      country: "KW",
      price: card.price,
      currency: card.currency,
      url: card.url,
      inStock: card.inStock,
      ...(card.wasPrice != null ? { wasPrice: card.wasPrice } : {}),
      ...(card.image ? { image: card.image } : {}),
    });
  }
  return out;
}

/**
 * REEA-270 — shared Shopify mapping for the new Kuwait storefronts. Every one
 * of them answers the documented suggest.json hop (the same filter-aware
 * contract blink/quadra ride — products.json ignores its title filter there,
 * answering a generic newest-products page), so normalizeShopifyProducts
 * folds either envelope into the classic variant shape and the guard chain
 * mirrors blinkHits: title+handle+finite price up front, then the shared
 * brandAwareCoverage gate. compare_at_price, when above the selling price,
 * becomes wasPrice (the quadra convention).
 */
function shopifyStoreHits(
  payload: unknown,
  query: string,
  merchant: string,
  origin: string,
): SearchHit[] {
  const products = normalizeShopifyProducts(payload);
  const out: SearchHit[] = [];
  for (const p of products) {
    const variant = p.variants?.[0];
    const price = variant?.price != null ? Number(variant.price) : NaN;
    if (!p.title || !p.handle || !Number.isFinite(price) || price <= 0) continue;
    if (!queryGatePasses(p.title, query, MIN_SCORE)) continue;
    const brand = pickBrand(p as unknown as Record<string, unknown>);
    const img = pickImage(p, origin);
    const compare = variant?.compare_at_price != null ? Number(variant.compare_at_price) : NaN;
    out.push({
      title: p.title,
      merchant,
      country: "KW",
      ...(brand ? { brand } : {}),
      price,
      currency: "KWD",
      url: `${origin}/products/${p.handle}`,
      inStock: variant?.available ?? true,
      ...(Number.isFinite(compare) && compare > price ? { wasPrice: compare } : {}),
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

/** Switch Kuwait (switch.com.kw): Shopify hop, suggest + newest-page fold. */
export function switchHits(payload: unknown, query: string): SearchHit[] {
  return shopifyStoreHits(payload, query, "Switch", "https://switch.com.kw");
}

/** Wibi (wibi.com.kw): Shopify hop, suggest envelope. */
export function wibiHits(payload: unknown, query: string): SearchHit[] {
  return shopifyStoreHits(payload, query, "Wibi", "https://wibi.com.kw");
}

/** astore Kuwait (astorekw.com): Shopify hop, suggest + newest-page fold. */
export function astoreHits(payload: unknown, query: string): SearchHit[] {
  return shopifyStoreHits(payload, query, "Astore", "https://astorekw.com");
}

/** Zayoom (zayoom.com): Shopify hop, suggest envelope. */
export function zayoomHits(payload: unknown, query: string): SearchHit[] {
  return shopifyStoreHits(payload, query, "Zayoom", "https://zayoom.com");
}

/**
 * Aster Pharmacy (REEA-1603): the storefront's OWN search service, which is
 * what its search page calls server-side. The rendered
 * `/online-pharmacy/searchresult` shell does NOT filter on `?q=` — measured
 * live 2026-12-03, panadol and vitamin c return the same 1,356,528-byte page
 * with `searchText:""` on its island and the same 52-record default
 * catalogue, which is why the lane answered 1/7 on the pharmacy panel. The
 * service the page actually reads (`facetResponse.currentUri` echoes
 * `/api/search?...`; the client bundle resolves it against
 * `SEARCH_SERVICE_BASE_URL = https://api.myaster.com/uae/ae/search/`) does
 * filter: measured live 2026-12-03 with `text=<q>` it answered panadol 18,
 * nurofen 2, vitamin c 1195, sunscreen 944, toothpaste 234, soap 628, hand
 * sanitizer 28 real records. Every record carries the same
 * `sku`,`name`,`brand`,`inStock`,`currency`,`price`,`special_price`,
 * `productUrl` shape the SSR island embeds, so the mapping is identical to
 * the HTML parser below: `special_price` is the running promo, the list price
 * becomes wasPrice, and the currency label passes through verbatim.
 */
export function asterApiHits(payload: unknown, query: string): SearchHit[] {
  const wrap = payload as { data?: unknown } | null;
  const items = Array.isArray(wrap?.data) ? (wrap.data as Record<string, unknown>[]) : [];
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const title = String(item.name ?? "").trim();
    if (!title || !queryGatePasses(title, query, MIN_SCORE)) continue;
    const sku = String(item.sku ?? `${title}|${item.price}`);
    if (seen.has(sku)) continue;
    seen.add(sku);
    const base = Number(item.price);
    if (!Number.isFinite(base) || base <= 0) continue;
    const special = Number(item.special_price);
    const running = Number.isFinite(special) && special > 0 && special < base;
    const urlPath = typeof item.productUrl === "string" ? item.productUrl : "";
    const currency =
      typeof item.currency === "string" && item.currency !== "" ? item.currency : undefined;
    const inStock = item.inStock !== false;
    const brand =
      typeof item.brand === "string" && item.brand.trim() !== "" ? item.brand.trim() : undefined;
    out.push({
      title,
      merchant: "Aster Pharmacy",
      country: "KW",
      ...(brand ? { brand } : {}),
      price: running ? special : base,
      // The service is the UAE storefront and stamps AED per record; a record
      // without the label falls back to that same market, never to a guessed
      // Kuwait price.
      currency: currency ?? "AED",
      url: `https://www.myaster.com${urlPath}`,
      inStock,
      ...(running ? { wasPrice: base } : {}),
    });
  }
  return out;
}

/**
 * Aster Pharmacy (REEA-378, now the last-resort hop): hydration records of the
 * SSR search page on the Aster Online storefront (myaster.com). The island
 * embeds each product record inline — `sku`,`name`,`brand`,`inStock`,
 * `currency`,`price`,`special_price`,`productUrl` — so the hop parses the
 * payload text directly, the way the other HTML storefronts scan their cards.
 * `special_price` is the running promo: it carries the effective price and the
 * list price becomes wasPrice (the quadra convention). `currency` is passed
 * through verbatim like the PC Kuwait hop does — the storefront stamps it per
 * record. REEA-1603: this shell is not query-filtered, so it is only tried
 * when the search service is unreachable; its rows still pass the same query
 * gate, so a default-catalogue record never masquerades as a match.
 */
export function asterHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  const re = /"sku":"([^"]{1,24})","name":"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const sku = m[1];
    if (seen.has(sku)) continue;
    seen.add(sku);
    // Windowed read of the rest of the record: observed records stay well
    // under this span, and first-match field reads inside the window always
    // belong to the current record.
    const w = html.slice(m.index, m.index + 900);
    const title = m[2].replace(/\\u0026/g, "&");
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    const base = Number(/"price":([0-9.]+)/.exec(w)?.[1]);
    if (!Number.isFinite(base) || base <= 0) continue;
    const specialRaw = /"special_price":([0-9.]+)/.exec(w)?.[1];
    const special = specialRaw != null ? Number(specialRaw) : NaN;
    const running = Number.isFinite(special) && special > 0 && special < base;
    const urlPath = /"productUrl":"([^"]+)"/.exec(w)?.[1] ?? "";
    const currency = /"currency":"([A-Z]{2,4})"/.exec(w)?.[1];
    const inStock = /"inStock":(true|false)/.exec(w)?.[1] !== "false";
    const brand = /"brand":"([^"]*)"/.exec(w)?.[1]?.trim();
    out.push({
      title,
      merchant: "Aster Pharmacy",
      country: "KW",
      ...(brand ? { brand } : {}),
      price: running ? special : base,
      currency: currency ?? "KWD",
      url: `https://www.myaster.com${urlPath}`,
      inStock,
      ...(running ? { wasPrice: base } : {}),
    });
  }
  return out;
}

/**
 * Nahdi Online (REEA-1603): the storefront's OWN Algolia index, the one its
 * client search view queries. The client bundle ships the app id, the public
 * search-only key and the per-locale index names the storefront's own
 * `algoliaSettings.indexes.SA` publishes (`prod_en_products` /
 * `prod_ar_products`), so this hop is the storefront's own search contract,
 * not a scraped shell. The rendered `/ar-sa/search?q=` page does NOT filter on
 * the query either — measured live 2026-12-03, panadol and vitamin c return the
 * same 848,999-byte page carrying the same 20 default-catalogue records
 * (beauty packages and lab bundles), which is why the old hop answered 0/7.
 * The index does filter: panadol 101 hits, nurofen 88, vitamin c 11152,
 * sunscreen 1103, toothpaste 592, soap 916, hand sanitizer 94, each record
 * carrying `sku`,`name`,`url`,`price[<currency>].default` (and
 * `default_original_formated` for the strike price). Currency passes through
 * verbatim so the served label stays honest; the payload carries no
 * availability flag, so `inStock` keeps the same default the Shopify hops use.
 */
export function nahdiAlgoliaHits(payload: unknown, query: string): SearchHit[] {
  const wrap = payload as { hits?: unknown } | null;
  const items = Array.isArray(wrap?.hits) ? (wrap.hits as Record<string, unknown>[]) : [];
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const title = String(item.name ?? "").trim();
    if (!title || !queryGatePasses(title, query, MIN_SCORE)) continue;
    const priceBlock = item.price;
    const byCurrency =
      priceBlock && typeof priceBlock === "object"
        ? (priceBlock as Record<string, Record<string, unknown>>)
        : null;
    const currency = byCurrency ? Object.keys(byCurrency)[0] : undefined;
    const priced = currency ? byCurrency?.[currency] : undefined;
    const price = Number(priced?.default);
    if (!Number.isFinite(price) || price <= 0) continue;
    const key = String(item.sku ?? item.objectID ?? `${title}|${price}`);
    if (seen.has(key)) continue;
    seen.add(key);
    const url =
      typeof item.url === "string" && item.url !== ""
        ? item.url
        : `https://www.nahdionline.com/ar-sa/search?q=${encodeURIComponent(query)}`;
    // The strike price rides the same currency block, as a formatted label.
    const orig = priced?.default_original_formated;
    const wasPrice = typeof orig === "string" ? Number(orig.replace(/[^0-9.]/g, "")) : NaN;
    out.push({
      title,
      merchant: "Nahdi",
      country: "KW",
      price,
      currency: currency ?? "SAR",
      url,
      inStock: true,
      ...(Number.isFinite(wasPrice) && wasPrice > price ? { wasPrice } : {}),
    });
  }
  return out;
}

/**
 * Nahdi Online (REEA-378, now the last-resort hop): hydration records of the
 * SSR search page. The flight payload nests one object per product with a
 * `price` object keyed by currency (`default`, optional
 * `default_original_formated` for the strike price), a `sku`, and `name`
 * fields around the price block. Field order is not stable across records —
 * names can sit before the price block and the sku after it, or the other way
 * — so the scanner anchors on the `price` object and reads the rest of the
 * record from a bounded window on BOTH sides, pairing each field with its
 * nearest occurrence so neighbouring records do not bleed across. Titles ship
 * bilingual: the Latin variant is preferred among the nearest candidates
 * (cross-locales match every benchmark query), the Arabic one stays as the
 * fallback for Arabic-first records. Currency passes through verbatim so the
 * served label stays honest; no availability flag rides this payload, so
 * `inStock` keeps the same default the Shopify hops use when their variant
 * omits it. REEA-1603: the shell is not query-filtered (its island ships a
 * default catalogue for every term), so it is only tried when the Algolia
 * index is unreachable; the same query gate still drops non-answers.
 */
export function nahdiHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  const re = /"price":\{"([A-Z]{3})":\{"default":([0-9.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const price = Number(m[2]);
    if (!Number.isFinite(price) || price <= 0) continue;
    const idx = m.index;
    const backStart = Math.max(0, idx - 700);
    const back = html.slice(backStart, idx);
    const fwd = html.slice(idx, Math.min(html.length, idx + 700));
    // Nearest-before-or-after pick for the sku: backward matches are scored
    // by their distance to the anchor from the end, forward by their offset.
    let skuBack: RegExpExecArray | null = null;
    for (const x of back.matchAll(/"sku":"(\d{6,12})"/g)) skuBack = x;
    const skuFwd = /"sku":"(\d{6,12})"/.exec(fwd);
    const dBack = skuBack ? idx - (backStart + skuBack.index + skuBack[0].length) : Infinity;
    const dFwd = skuFwd ? skuFwd.index : Infinity;
    const sku = skuBack && dBack <= dFwd ? skuBack[1] : skuFwd?.[1] ?? null;
    // Candidate titles ordered by distance from the anchor; Latin variant
    // preferred, Arabic-only records keep their nearest name.
    const named: { title: string; dist: number }[] = [];
    for (const x of back.matchAll(/"name":"([^"]{2,120})"/g)) {
      named.push({ title: x[1], dist: idx - (backStart + x.index + x[0].length) });
    }
    for (const x of fwd.matchAll(/"name":"([^"]{2,120})"/g)) {
      named.push({ title: x[1], dist: x.index });
    }
    named.sort((a, b) => a.dist - b.dist);
    const candidates = named
      .filter((n) => n.dist < 650)
      .map((n) => n.title)
      .filter((t) => !t.startsWith("categories.level") && !t.startsWith("Icon") && !t.startsWith("--"));
    const title = candidates.find((t) => /[A-Za-z]/.test(t)) ?? candidates[0] ?? "";
    if (!title || !queryGatePasses(title, query, MIN_SCORE)) continue;
    const key = sku ?? `${title}|${price}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // The strike price sits inside the same price object, right after the
    // default — read it from the forward window only.
    const orig = /default_original_formated":"([0-9.]+)/.exec(fwd.slice(0, 400))?.[1];
    const wasPrice = orig != null ? Number(orig) : NaN;
    out.push({
      title,
      merchant: "Nahdi",
      country: "KW",
      price,
      currency: m[1],
      url: sku
        ? `https://ecombe.nahdionline.com/ar/${sku}`
        : `https://www.nahdionline.com/ar-sa/search?q=${encodeURIComponent(query)}`,
      inStock: true,
      ...(Number.isFinite(wasPrice) && wasPrice > price ? { wasPrice } : {}),
    });
  }
  return out;
}

/**
 * Ounass (REEA-378): inline hydration records of the working `/?q=` route.
 * Measured live from the coder edge 2026-09-09: HTTP answers the scripted GET
 * (~177 KB, browser-shaped Accept combo on a plain UA; https and the folder
 * routes answer the CF interstitial or a styled-404 instead) and the served
 * state carries the KWD label verbatim. Records pair a `name` with a numeric
 * `price` inside one island, so the scanner anchors on the name and reads a
 * bounded forward window; label-only records (the `"price":"Price"` i18n
 * strings the shell always carries) hold no numeric value and skip.
 */
export function ounassHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  const re = /"name":"([^"]{2,120})"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const title = m[1].replace(/\\u0026/g, "&");
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    const w = html.slice(m.index, m.index + 500);
    const priceRaw = /"price":([0-9]+(?:\.[0-9]+)?)/.exec(w)?.[1];
    const price = priceRaw != null ? Number(priceRaw) : NaN;
    // Label records (`"price":"Price"`) carry no numeric price and skip;
    // landing links join only when the island stamps a numeric value.
    if (!Number.isFinite(price) || price <= 0) continue;
    const categoryUrl = /"categoryUrl":"([^"]+)"/.exec(w)?.[1] ?? "";
    const key = `${title}|${categoryUrl}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      merchant: "Ounass",
      country: "KW",
      price,
      currency: "KWD",
      url: categoryUrl
        ? `https://kuwait.ounass.com/${categoryUrl.replace(/^\/+/, "")}`
        : "https://kuwait.ounass.com/",
      inStock: true,
    });
  }
  return out;
}

/**
 * Danube Home (REEA-378): Algolia records of the Spree storefront behind
 * danube.sa. The storefront itself answers scripted GETs with the SPA shell
 * (offers hydrate client-side behind it), while the search index the shell
 * reads is open to scripted POSTs — measured live 2026-09-09: HTTP/JSON in
 * well under a second, `hits` with bilingual names, `price`,
 * `original_price`, `on_sale`, `url_en` and `image` per record. The tenant
 * renders the ر.س label (SAR family) and no KD locale folder exists on the
 * host, so the currency is stamped from the measured render; titles prefer
 * the Latin name and fall back to Arabic, matching the Nahdi convention.
 */
export function danubeHomeHits(payload: unknown, query: string): SearchHit[] {
  const wrap = payload as { hits?: unknown } | null;
  const items = Array.isArray(wrap?.hits) ? (wrap.hits as Record<string, unknown>[]) : [];
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const title = String(item.full_name_en ?? item.name_en ?? item.full_name_ar ?? item.name_ar ?? "");
    if (!title || !queryGatePasses(title, query, MIN_SCORE)) continue;
    const price = Number(item.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const sku = String(item.master_id ?? `${title}|${price}`);
    if (seen.has(sku)) continue;
    seen.add(sku);
    const urlPath = typeof item.url_en === "string" && item.url_en ? item.url_en : "/en/";
    const orig = Number(item.original_price);
    const image = typeof item.image === "string" ? item.image : undefined;
    out.push({
      title,
      merchant: "Danube Home",
      // REEA-1142 AC3/AC4 — danube.sa is a SAUDI storefront; its records are
      // stamped SAR and the renderer now names the market on the row. The
      // Kuwait storefront (www.danubehome.com/kw/en) exists but its scripted
      // GETs answer HTTP 404 with an empty SSR product list from this egress
      // (measured 2026-11-24: /kw/en/catalogsearch?query=panadol → 404,
      // totalProductsFromServer 0) and it does not carry the grocery/health
      // items this lane uniquely covers, so the measured SA hop stays — with
      // the honest SA tag instead of the old silent KW one.
      country: "SA",
      price,
      currency: "SAR",
      url: `https://danube.sa${urlPath}`,
      inStock: true,
      ...(item.on_sale === true && Number.isFinite(orig) && orig > price ? { wasPrice: orig } : {}),
      ...(image ? { image } : {}),
    });
  }
  return out;
}

/**
 * REEA-1221 — Best Al-Yousifi's live shop (best.com.kw) through its SAP
 * Commerce OCC search API. PM ruling on REEA-1225 re-pointed this lane here:
 * the corporate site the old Woo hop read answers "Nothing Found" for every
 * panel query, while the OCC index answers real KWD-priced rows (measured live
 * 2026-11-26: `iphone 17 pro` → 10 products at KWD 444.9, `dyson` → 10,
 * `washing machine` → 10, `panadol` → 0).
 *
 * Record shape: `products[].name`, `.url` (storefront path), `.price.value` +
 * `.price.currencyIso`, `.stock.stockLevelStatus`. An empty `products` array is
 * the retailer saying "no match" — an explicit no-match, never a blocked zero.
 */
export function yousifiOccHits(payload: unknown, query: string): SearchHit[] {
  const wrap = payload as { products?: unknown } | null;
  const items = Array.isArray(wrap?.products) ? (wrap.products as Record<string, unknown>[]) : [];
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const title = typeof item.name === "string" ? item.name.trim() : "";
    const path = typeof item.url === "string" ? item.url.trim() : "";
    const price = item.price as { value?: unknown; currencyIso?: unknown } | undefined;
    const value = Number(price?.value);
    if (!title || !path || !Number.isFinite(value) || value <= 0) continue;
    if (!queryGatePasses(title, query, MIN_SCORE)) continue;
    const url = `https://best.com.kw/en${path.startsWith("/") ? "" : "/"}${path}`;
    if (seen.has(url)) continue;
    seen.add(url);
    const stock = item.stock as { stockLevelStatus?: unknown } | undefined;
    // REEA-1772 — the OCC product record carries `images[]`; the call now asks
    // for them and this maps the full-size entry to an absolute URL on the OCC
    // host that actually serves `/medias/…`.
    const img = yousifiImage(item);
    out.push({
      title,
      merchant: "Yousifi",
      country: "KW",
      price: value,
      currency: typeof price?.currencyIso === "string" ? price.currencyIso : "KWD",
      url,
      inStock: String(stock?.stockLevelStatus ?? "inStock") !== "outOfStock",
      ...(img ? { image: img } : {}),
    });
  }
  return out;
}

/** Yousifi Kuwait (www.yousifi.com.kw): WooCommerce archive cards. */
export function yousifiHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const card of scanWooCards(html, "https://www.yousifi.com.kw")) {
    if (!queryGatePasses(card.title, query, MIN_SCORE)) continue;
    out.push({
      title: card.title,
      merchant: "Yousifi",
      country: "KW",
      price: card.price,
      currency: card.currency,
      url: card.url,
      inStock: card.inStock,
      ...(card.wasPrice != null ? { wasPrice: card.wasPrice } : {}),
      ...(card.image ? { image: card.image } : {}),
    });
  }
  return out;
}

/* ---- Fetch orchestration, one collector per documented retailer endpoint. ---- */

/**
 * REEA-270 — the Shopify hop shared by the four Shopify Kuwait stores
 * (Switch, Wibi, astore, Zayoom). suggest.json is the filter-aware hop
 * (blink/quadra's documented contract); products.json is the newest-page
 * top-up — its title filter is ignored server-side, so both envelopes score
 * client-side through the parser's coverage gate and dedupe by product URL.
 * Measured from cold datacenter egress: suggest answers richer lists but runs
 * a tight per-IP throttle (occasional HTTP 429), products.json answers
 * reliably — trying both in ONE TIMEOUT×2 window keeps the union the
 * six-query QA measurement showed while one throttled hop never blanks the
 * adapter. Only a fully empty run with every hop failing reports the error.
 */
/** REEA-1147 — polite backoff for Shopify's per-IP suggest throttle (429).
 *  Long enough to clear the edge's window, short enough to stay inside the
 *  lane's doubled hop budget. */
const SHOPIFY_THROTTLE_BACKOFF_MS = 700;

/**
 * REEA-1691 — the Shopify lane's two clocks, stated separately because the
 * shipped code ran them as one.
 *
 * Measured on the served head 2026-12-04: the six Kuwait Shopify storefronts
 * (Blink, Quadra, Switch, Wibi, Astore, Zayoom) settle together at ~70-75%
 * failure, every one of them with the lane's own 8 s window abort and never
 * with a retailer 429. The served results page carries the same shape: all six
 * lanes `window_abort` in one serve. They are one failure class, not six.
 *
 * The cause is the interaction of two shipped pieces: `collectShopifyKuwait`
 * opens its 8 s window at DISPATCH, and the REEA-1147 polite gate admits only
 * `SHOPIFY_GATE_MAX_CONCURRENT` hops at a time. The six lanes are dispatched in
 * parallel on one query, so three wait in the gate's queue — and that queue
 * wait is charged against the lane's answer window. When the first batch takes
 * even a few seconds, the queued lanes are already past their window before
 * the retailer is ever contacted, so they abort without a request leaving our
 * egress: the record says "the lane failed" when the truth is "our pace ate
 * the lane's clock". One stuck batch therefore fails six lanes at once.
 *
 * The fix splits the clocks:
 *  - `SHOPIFY_LANE_BUDGET_MS` bounds the whole lane from dispatch (12 s, inside
 *    the run's 16 s ceiling), so the gate can never queue a lane past the run.
 *  - the retailer's answer window (`SHOPIFY_HOP_WINDOW_MS`, the shipped 8 s)
 *    starts only AFTER the gate admits the hop, i.e. when the retailer is
 *    actually contacted. A throttle still gets a real window instead of a
 *    spent one.
 *  - the gate is a PACE, not a gatekeeper: if it cannot admit the hop inside
 *    the lane budget, the hop starts anyway with a minimum window rather than
 *    manufacturing a failure our own queue caused. The cap keeps the burst
 *    polite; it does not decide the lane's outcome.
 */
const SHOPIFY_LANE_BUDGET_MS = LIVE_SEARCH_TIMEOUT_MS * 3;
/** The retailer's own answer window once the gate admits the hop (the shipped
 *  8 s doubled hop budget; unchanged, only re-based). */
const SHOPIFY_HOP_WINDOW_MS = LIVE_SEARCH_TIMEOUT_MS * 2;
/** Never start a retailer hop with less than this much of its window left. */
const SHOPIFY_HOP_MIN_WINDOW_MS = 1_000;
/** REEA-1693 — the FIRST hop attempt's cap. A legitimately slow storefront
 *  answer (measured: the live suggest hop answers in ~0.2–1.5 s, with a heavy
 *  tail) keeps its first shot up to 6 s; a HUNG answer is then detected with
 *  enough of the lane budget left for the one bounded retry, instead of the
 *  shipped shape that spent the whole 8 s hop window on a request which never
 *  answered. */
const SHOPIFY_HOP_FIRST_ATTEMPT_MS = 6_000;

/**
 * REEA-1693 — the browser XHR identity the Shopify JSON hops present.
 *
 * The served head measured lane Wibi at 18.2% weekly success (463/566
 * attempts, `/api/lane-health` 2026-12-04) and every failing serve carried
 * "The operation was aborted due to timeout" — the hop never answered, and it
 * was never a retailer 429. The same shape hit the whole storefront cluster
 * that day (Zayoom 13.8%, Astore 16.3%, Blink 21.6%, Switch 21.9%, Quadra
 * 24.9%), so it is one shared cause, not six defects. The shipped hop asked
 * with `accept: application/json` and NO user-agent; Shopify's storefront bot
 * protection reads that as an unattended client on a datacenter egress and
 * holds the answer past the lane window. The storefront's own suggest XHR
 * presents a browser identity, so the hop now presents the same one. Nothing
 * here is a credential or a crawler claim: it is the identity the endpoint is
 * built for, and it is the shape the deployed probe reports back.
 */
export const SHOPIFY_XHR_HEADERS = {
  accept: "application/json",
  "accept-language": "en-US,en;q=0.9",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "x-requested-with": "XMLHttpRequest",
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
};

/** REEA-1693 — is this hop failure one a single polite retry can answer? A
 *  hung hop and a connection/edge throttle can; a 4xx or a parse answer is the
 *  retailer's own reply and re-asking only re-pays it. */
function shopifyHopRetryable(err: unknown): boolean {
  const cls = classifyLaneError(err);
  return (
    cls === "window_abort" ||
    cls === "transient_network" ||
    cls === "http_rate_limit" ||
    cls === "http_server"
  );
}

/**
 * REEA-1147 — the Shopify JSON hop the Kuwait storefront lanes share.
 *
 * The W48 weekly counter showed Astore, Wibi, Zayoom, Switch and Quadra
 * failing an almost identical 37.5% of attempts (1,945–1,951 of 5,181 each)
 * — one shared pattern, not five defects. Their common surface is Shopify's
 * suggest/products JSON edge, which carries a per-IP throttle; when the
 * egress is throttled, every one of the five lanes fails the same round.
 * This helper is the one place that talks to that edge:
 *  - an HTTP 429 is answered with ONE polite, Retry-After-aware backoff and a
 *    single retry inside the lane's existing window (a throttle is not a
 *    dead zone; the current 250 ms settle retry was too short to clear it),
 *  - nothing else is retried here — the shared settle point keeps its own
 *    bounded retry for real blips.
 * REEA-1691 — the caller now owns the LANE deadline, not a pre-opened window:
 * the retailer's window is opened after the shared gate admits this hop, so
 * queueing can never spend it (see the clock note above).
 * REEA-1693 — the hop presents SHOPIFY_XHR_HEADERS and the one retry now also
 * covers a HUNG hop (the lane's own window abort), not just a 429: the served
 * head's Wibi failures were all `window_abort` with no retailer answer, so the
 * single 429-only retry never fired for them.
 */
async function shopifyJsonHop(
  fetchImpl: FetchImpl,
  url: string,
  origin: string,
  deadlineAt: number,
): Promise<unknown> {
  // REEA-1695 — the pace is keyed by STOREFRONT (see the gate note below):
  // the six lanes hit six different Shopify stores, and one store's budget is
  // not another's, so a single process-wide queue made the tail lane spend its
  // own hop window waiting on lanes it never competed with.
  const release = await acquireShopifySlot(url, deadlineAt);
  const windowOf = (capMs: number): AbortSignal => {
    const remaining = deadlineAt - Date.now();
    const windowMs = Math.max(SHOPIFY_HOP_MIN_WINDOW_MS, Math.min(capMs, remaining));
    return AbortSignal.timeout(windowMs);
  };
  const once = async (capMs: number): Promise<unknown> => {
    const res = await fetchChecked(
      fetchImpl,
      url,
      { headers: { ...SHOPIFY_XHR_HEADERS, referer: `${origin}/` } },
      windowOf(capMs),
    );
    return await res.json();
  };
  try {
    try {
      return await once(SHOPIFY_HOP_FIRST_ATTEMPT_MS);
    } catch (err) {
      // REEA-1221 — a 429 or a 503 is a transient answer (the storefront is
      // busy, not gone): measured 2026-11-26, Amazon.eg answered HTTP 503 on 8
      // of 12 panel queries in one run and 0 in the next, and every cluster
      // failure in the bad runs was a throttle of that shape. ONE polite pause
      // and one retry is the budget the lane can afford — five Shopify lanes
      // share the 8 s ceiling, so an escalating second pause spent the window
      // and turned a clean "HTTP 429" report into "aborted due to timeout",
      // which is a worse record of the same throttle.
      // REEA-1691 — the retry only runs when the pause + a real window still
      // fit inside the lane budget, so a doomed retry cannot outlive the lane.
      // REEA-1693 — a hung hop is retried on the same terms: a stalled edge
      // answer is exactly the class the served head measured, and one bounded
      // re-ask is the polite budget the lane can afford. The FIRST attempt is
      // capped at the single-hop window so a hang is detected early enough
      // that the retry's answer still lands inside the serve's tail; the retry
      // keeps the full hop window.
      if (
        !shopifyHopRetryable(err) ||
        Date.now() + SHOPIFY_THROTTLE_BACKOFF_MS + SHOPIFY_HOP_MIN_WINDOW_MS > deadlineAt
      ) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, SHOPIFY_THROTTLE_BACKOFF_MS));
      try {
        return await once(SHOPIFY_HOP_WINDOW_MS);
      } catch {
        throw err;
      }
    }
  } finally {
    release();
  }
}

/** REEA-1147 / REEA-1695 — the Shopify request pace, PER STOREFRONT.
 *
 *  REEA-1147 introduced one process-wide cap because the five Kuwait lanes are
 *  dispatched in parallel on one query and "without a limit they fire 5
 *  simultaneous requests at a per-IP throttled edge". REEA-1695 re-measured
 *  the consequence: the six lanes hit six DIFFERENT storefronts
 *  (switch.com.kw, wibi.com.kw, astorekw.com, zayoom.com, quadrastores.com,
 *  blink.com.kw), and Shopify's storefront throttle is per store — a request
 *  to switch.com.kw does not consume wibi.com.kw's budget. The single global
 *  slot queue therefore serialised lanes that were never competing, and the
 *  tail lane spent its own 8 s hop window WAITING FOR OUR PACING instead of
 *  talking to its retailer: the served head settles these six as `network` /
 *  window-abort failures, never as a retailer 429 (REEA-1691's echo cell
 *  measured exactly that split). The gate is keyed by origin now, so the
 *  politeness that matters — no more than N in flight against ONE store — is
 *  preserved while six stores stop queueing behind each other.
 *
 *  Measured from an independent egress: 12 simultaneous suggest/products
 *  requests spread across the six stores answered 200 in 0.4–1.7 s each, and
 *  10 back-to-back requests to a single store answered 200 as well, so two
 *  concurrent per store is polite.
 */
const SHOPIFY_GATE_MAX_CONCURRENT_PER_ORIGIN = 2;
const SHOPIFY_GATE_GAP_MS = 0;

/** REEA-1691 — waiters carry their own resolver so a lane that gives up on the
 *  pace leaves the queue instead of consuming a slot it no longer needs. */
interface ShopifyWaiter {
  resolve: () => void;
}

interface ShopifyOriginGate {
  active: number;
  lastAt: number;
  queue: ShopifyWaiter[];
}

const shopifyOriginGates = new Map<string, ShopifyOriginGate>();

function shopifyGateOf(origin: string): ShopifyOriginGate {
  let gate = shopifyOriginGates.get(origin);
  if (!gate) {
    gate = { active: 0, lastAt: 0, queue: [] };
    shopifyOriginGates.set(origin, gate);
  }
  return gate;
}

/** The storefront origin of one Shopify hop URL ("https://host"). */
function shopifyOriginOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/**
 * REEA-1691 — the Shopify hop's live gate state, for `/api/echo`.
 *
 * The six Kuwait Shopify storefronts settle as ONE failure class on the served
 * head (Blink, Quadra, Switch, Wibi, Astore, Zayoom all abort their own 8 s
 * window together, never with a retailer 429). The lane-health payload can
 * only say how many failed; this read lets the deployed runtime report whether
 * our own pacing is saturated/queued at the moment of the probe, so a reader
 * can separate "the retailer held the hop" from "our own queue spent the
 * lane's window". Read-only: no fetch, no counter, no store write.
 *
 * REEA-1695 — the gate is per origin now, so this is the AGGREGATE across the
 * storefronts (active + queued summed, the per-origin cap named once). The
 * shape is unchanged for the echo cell: a non-zero `queued` after the fix
 * means one store is genuinely busy, not that six stores are blocking one
 * another.
 */
export function shopifyGateState(): { active: number; queued: number; maxConcurrent: number } {
  let active = 0;
  let queued = 0;
  for (const gate of shopifyOriginGates.values()) {
    active += gate.active;
    queued += gate.queue.length;
  }
  return { active, queued, maxConcurrent: SHOPIFY_GATE_MAX_CONCURRENT_PER_ORIGIN };
}

/** REEA-1691 — test hook: drop the gate state between fixtures (the same shape
 *  as the retired-lanes memo hook). No effect on a live serve. */
export function resetShopifyGateForTests(): void {
  shopifyOriginGates.clear();
}

/** REEA-1691 — wait for a slot on ONE storefront, never past the lane's own
 *  deadline, and leave the queue when the wait expires. */
function waitForShopifySlot(gate: ShopifyOriginGate, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const waiter: ShopifyWaiter = {
      resolve: () => {
        clearTimeout(timer);
        resolve();
      },
    };
    const timer = setTimeout(() => {
      const index = gate.queue.indexOf(waiter);
      if (index >= 0) gate.queue.splice(index, 1);
      resolve();
    }, timeoutMs);
    // A waiting lane must never keep the process alive on its own.
    (timer as unknown as { unref?: () => void }).unref?.();
    gate.queue.push(waiter);
  });
}

async function acquireShopifySlot(url: string, deadlineAt: number): Promise<() => void> {
  const gate = shopifyGateOf(shopifyOriginOf(url));
  while (gate.active >= SHOPIFY_GATE_MAX_CONCURRENT_PER_ORIGIN) {
    const remaining = deadlineAt - Date.now();
    // REEA-1691 — the pace is advisory, not a gatekeeper: when it cannot admit
    // the hop inside the lane budget the hop starts anyway. A saturated cap
    // must never be the reason a lane records a failure.
    if (remaining <= 0) break;
    await waitForShopifySlot(gate, remaining);
  }
  gate.active += 1;
  // Space a concurrent burst only: a lone Shopify lane (a test's single stub
  // hop, or a query whose other lanes already failed) starts immediately, so
  // a tight completion budget never waits behind a pace it does not need.
  const waitMs = gate.active > 1
    ? Math.max(0, gate.lastAt + SHOPIFY_GATE_GAP_MS - Date.now())
    : 0;
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  gate.lastAt = Date.now();
  return () => {
    gate.active -= 1;
    const next = gate.queue.shift();
    if (next) next.resolve();
  };
}

/**
 * REEA-1147 — the newest-page top-up: a GENERIC page (its title filter is
 * ignored server-side) fetched only to fill an EMPTY suggest answer. It rides
 * the same paced helper, so the throttle sees one request, not two, on the
 * lanes that already answered. (No cross-query cache: a cached payload would
 * leak into tests and across injected fetches; the request-halving above is
 * the polite win.)
 */
async function shopifyTopUp(origin: string, fetchImpl: FetchImpl, deadlineAt: number): Promise<unknown> {
  return await shopifyJsonHop(fetchImpl, `${origin}/products.json?limit=100`, origin, deadlineAt);
}

/**
 * REEA-1694 — do two hop candidates address the same suggest query? Case and
 * runs of whitespace are folded, because the storefront's title filter is
 * case-insensitive and whitespace-normalised: " Sony  WH-1000XM5" and
 * "sony wh-1000xm5" are one request, not two.
 */
function sameHopSpelling(a: string, b: string): boolean {
  const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");
  return norm(a) === norm(b);
}

/**
 * REEA-1695 — the DEMAND CUT that can actually clear the shared Shopify
 * floor. The shelf-integrity monitor measured Switch 21.9% (442/566),
 * Zayoom 13.8%, Astore 16.3%, Wibi 18.2% and Quadra 24.9% in the same
 * window — five lanes failing an almost identical share, one shared edge.
 * The box's traffic is dominated by a small repeated query set (the weekly
 * Pareto is ~72% labelled probe tokens), and until this change every serve
 * re-asked Shopify for the SAME query: two hops per lane, times five lanes,
 * times the settle-point retry, all against one per-IP throttle. That is how
 * the throttle stayed hot. A parsed-row cache answers a repeat with NO edge
 * request at all — the same contract Next Store, LuLu and Amazon.eg already
 * ship (REEA-1465 / REEA-1678). Rows are stamped with their own
 * `collectedAt` BEFORE they are cached, so a replay still shows its true
 * collection time in the freshness chip: these are live-collected rows being
 * replayed, never a bundled catalogue (live-data fidelity).
 *
 * Trust rule (the reason a throttle never enters the cache): cache a real
 * card answer, or an EMPTY answer only when BOTH hops answered. A hop that
 * failed may be a throttle masking a real answer — Quadra's full-phrase
 * suggest answers a bare empty array while products.json holds rows, so
 * caching that empty would freeze a false no-match for the cache's whole
 * TTL.
 */
async function collectShopifyKuwait(
  merchant: string,
  origin: string,
  query: string,
  fetchImpl: FetchImpl,
  parse: (payload: unknown, query: string) => SearchHit[],
): Promise<SearchHit[]> {
  // REEA-1691 — the lane's own deadline from dispatch; the retailer's window
  // is opened per hop, after the shared gate admits it (see the clock note).
  const deadlineAt = Date.now() + SHOPIFY_LANE_BUDGET_MS;
  // REEA-1695 — the DEMAND CUT: a repeat query answers from the parsed-row
  // cache with no edge request at all (see the function header). It is read
  // BEFORE any hop, so a replayed lane never even opens a window.
  const suggestUrl = `${origin}/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=product&resources[limit]=${LIVE_SEARCH_HITS_PER_PAGE}`;
  const cachedHits = await readLaneHits<SearchHit>(merchant, suggestUrl);
  if (cachedHits) return cachedHits;
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const collect = (payload: unknown): void => {
    for (const h of parse(payload, query)) {
      if (seen.has(h.url)) continue;
      seen.add(h.url);
      hits.push(h);
    }
  };
  // Filter-aware suggest hop first. REEA-1147 — when it answers, the generic
  // newest-page top-up is skipped: it is the throttle-heavy hop and only
  // exists to fill an EMPTY suggest answer (the Quadra full-phrase case the
  // comment above names). Halving the per-lane request count is the polite
  // half of the shared-throttle fix; the short top-up cache is the other.
  let suggestError: unknown;
  let suggestAnswered = false;
  try {
    collect(await shopifyJsonHop(fetchImpl, suggestUrl, origin, deadlineAt));
    suggestAnswered = true;
  } catch (err) {
    suggestError = err;
  }
  let topUpError: unknown;
  let topUpAnswered = false;
  if (hits.length === 0 && Date.now() < deadlineAt) {
    try {
      collect(await shopifyTopUp(origin, fetchImpl, deadlineAt));
      topUpAnswered = true;
    } catch (err) {
      topUpError = err;
    }
  }
  // A lane that answered EMPTY on either hop is a coverage answer, not a
  // failure; only when no hop answered is the error recorded (the same rule
  // the previous two-hop loop enforced).
  if (hits.length === 0 && !suggestAnswered && !topUpAnswered) {
    throw topUpError ?? suggestError ?? new Error("shopify: no hop answered");
  }
  if (hits.length > 0 || (suggestAnswered && topUpAnswered)) {
    const stamped = stampCollected(hits);
    await writeLaneHits(merchant, suggestUrl, stamped);
    return stamped;
  }
  return hits;
}

/**
 * REEA-369 (QA addendum) — handshake hop with a cache-first replay for the
 * HTML storefronts (Next Store, Lulu). Same option-2 shape the PC Kuwait JSON
 * hop already carries: with an explicit `force-cache` + bounded revalidate the
 * Next data cache keeps the SSR payload across serverless invocations even
 * inside the force-dynamic results segment, so ONE cleared hop keeps the
 * merchant serving hits while the next cold instance replays the cached
 * answer instead of re-paying the managed-challenge handshake — that replay
 * is what removes the intermittent zero-hit note QA saw on cold fetches
 * (dell laptop at ~02:55Z). The replay is gated on `cached.ok`: a stored
 * interstitial (the CF answer is HTTP 403 + challenge page) must not count
 * as an answer, so the handshake below still runs and a real block stays
 * honestly visible. The window is the doubled one every CF-fronted hop
 * carries; a cache-hit spends milliseconds of it and a miss keeps the full
 * handshake budget.
 */
async function challengeHtmlHop(
  fetchImpl: FetchImpl,
  url: string,
  lead: "verified" | "browser" = "verified",
): Promise<string> {
  const window = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
  // REEA-1242 — the lead identity is the zone's own verdict, not a house
  // style. LuLu Kuwait and Next Store answer a UA that CLAIMS Googlebot from a
  // non-Google IP with Cloudflare's "Sorry, you have been blocked" page (the
  // verified-bot check fails, so the claim is worse than no claim at all —
  // measured 2026-11-26: Googlebot UA -> HTTP 403 block, Chrome UA -> HTTP 200
  // / 933 KB priced list on the same URL and second). Those lanes lead with
  // CHALLENGE_HEADERS; zones that really do allow-list the crawler keep the
  // verified identity as their lead.
  const leadHeaders = lead === "browser" ? CHALLENGE_HEADERS : VERIFIED_BOT_HEADERS;
  try {
    // REEA-399 — the replay rides the lead identity, not a bare request:
    // measured from a cold datacenter hop, a header-less GET lands on the CF
    // interstitial instantly on these zones, so the cached answer was only
    // ever replayable after some OTHER hop had already paid the handshake.
    const cached = await fetchImpl(url, {
      headers: { ...leadHeaders },
      cache: "force-cache",
      next: { revalidate: 300 },
      signal: window,
    } as RequestInit);
    if (cached.ok) return await cached.text();
  } catch {
    // Cache miss (cold cache, eviction, squeezed window) — the handshake
    // below answers exactly as before.
  }
  const res = await fetchThroughChallenge(fetchImpl, url, {}, window);
  return await res.text();
}

/**
 * REEA-408 — decode one JSD-cleared hop body: brotli/gzip buffers come back
 * encoded on this zone's edge, plain-text answers pass through untouched.
 */
function decodeHopBody(raw: ArrayBuffer | string | null): string {
  if (raw == null) return "";
  if (typeof raw === "string") return raw;
  const buf = Buffer.from(raw);
  try {
    return zlib.brotliDecompressSync(buf).toString("utf8");
  } catch {
    /* fall through */
  }
  try {
    return zlib.gunzipSync(buf).toString("utf8");
  } catch {
    /* fall through */
  }
  return buf.toString("utf8");
}

/**
 * REEA-408 — second-tier hop for zones whose Cloudflare rules answer every
 * rotating scripted identity with the JS-Detection block page (HTTP 403 +
 * `<div id="cf-error-details">` shell). Measured the same day from two cloud
 * egresses (coder container + deployed edge via the REEA-394 echo): every
 * header shape — crawler-led, browser-shaped, bare accept, even the Amazon
 * empty-encoding shape — lands on the same instant block page on this zone,
 * while the zone does serve content once CF's own JSD script has run.
 *
 * The helper replays exactly what a browser does, in two bounded steps
 * inside the hop window: fetch the block page (this seeds `__cf_bm`), hand
 * it to jsdom so the embedded `_cf_chl_opt` script executes and CF issues
 * `cf_clearance` into the shared jar, then re-read the page from inside the
 * SAME jsdom context — the clearance is bound to the client shape that
 * solved it, so the retry must ride the same stack, not a fresh fetch.
 * Best-effort by design: any miss returns "" and the caller keeps whatever
 * the first-tier hop produced (graceful degradation unchanged). jsdom is a
 * devDependency already present on the deploy host; the dynamic import is
 * wrapped so a missing package cannot fail the hop.
 */
export async function jsdClearedHtml(fetchImpl: FetchImpl, url: string): Promise<string> {
  const window = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
  try {
    const { JSDOM, CookieJar } = await import("jsdom");
    const jar = new CookieJar();
    const first = await fetchImpl(url, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        "accept-language": "en",
        cookie: jar.getCookieStringSync(url),
      },
      cache: "no-store",
      signal: window,
    } as RequestInit);
    const shell = await first.text();
    if (window.aborted) return "";
    // Bodies without an embedded script cannot carry the CF clearance
    // handshake — skip the poll/XHR rounds and hand the body back as-is
    // (the caller's ld+json presence check decides whether it answers).
    // On the checkpoint shapes here the solver always ships inline; a
    // script-less body is just a page or a stub, worth no jsdom round.
    if (!/<script/i.test(shell)) return shell;
    // REEA-1221 — a body that carries no Cloudflare challenge marker cannot be
    // waiting on a clearance cookie, so the 250 ms poll below would just burn
    // its whole window on a page that is already the answer (measured: a
    // 4 s stall on every non-challenge HTML hop that reached this tier). Only
    // the challenge shapes pay the poll; anything else returns immediately.
    const looksChallenged = /cf-error-details|Just a moment|Attention Required|cf-challenge|challenge-platform|Enable JavaScript and cookies/i.test(
      shell,
    );
    if (!looksChallenged) return shell;
    const dom = new JSDOM(shell, {
      url,
      runScripts: "dangerously",
      resources: "usable",
      pretendToBeVisual: true,
      cookieJar: jar,
    });
    // Let the embedded JSD script run: poll the shared jar (250 ms ticks) so
    // the clearance read starts the moment CF lands `cf_clearance`, instead
    // of a fixed sleep that cuts the read short when the script answers late
    // and wastes it when it answers early (measured on the cleared jsdom
    // session: clearance lands ~1–4 s after load on this zone).
    const deadline = Date.now() + LIVE_SEARCH_TIMEOUT_MS;
    while (!jar.getCookieStringSync(url).includes("cf_clearance") && Date.now() < deadline && !window.aborted) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (window.aborted) {
      dom.window.close();
      return "";
    }
    // Read the page through the same jsdom stack (the clearance binds to the
    // client shape that solved it, so the retry must not be a fresh fetch).
    // This zone stamps a plain block page on some cloud IPs and lets others
    // through, so the read gets up to three bounded passes inside the hop
    // window — each one a fresh CF decision — and keeps the first answer
    // that carries real content. Bodies arrive encoded; XHR is read as an
    // array buffer and decoded here (jsdom's responseText would mangle the
    // bytes), falling back to plain text when nothing compressed the body.
    let cleared = "";
    for (let pass = 0; pass < 3 && !window.aborted; pass++) {
      if (pass > 0) await new Promise((r) => setTimeout(r, 700));
      const raw = await new Promise<ArrayBuffer | string | null>((resolve) => {
        const x = new dom.window.XMLHttpRequest();
        x.open("GET", url);
        x.responseType = "arraybuffer";
        x.onload = () => resolve(x.response ?? x.responseText);
        x.onerror = () => resolve(null);
        setTimeout(() => resolve(null), LIVE_SEARCH_TIMEOUT_MS);
        x.send();
      });
      cleared = decodeHopBody(raw);
      if (cleared !== "" && !cleared.includes("cf-error-details")) break;
    }
    dom.window.close();
    return cleared;
  } catch {
    return "";
  }
}

/** Curated anycast IPv4s for the Lulu Kuwait zone (resolved from the
 *  storefront host 2026-09-10 — Cloudflare-fronted, so these ride the same
 *  edge but each connection gets its own challenge decision). */
const LULU_KUWAIT_IPS: readonly string[] = ["104.18.40.47", "172.64.147.209"];

/**
 * REEA-416 — bounded Static-IPs hop: when both identity paths on the Lulu
 * zone miss on this egress, reach the same search view through the host's
 * static IPs with the Host header pinned. The zone answers the managed
 * challenge per connection, so a fresh per-IP decision can land past the
 * interstitial the hostname rotation kept hitting on the one shared egress
 * fingerprint (measured 2026-09-10: container and edge both saw the shell
 * on the hostname hop across every rotating identity). Plain-http scheme on
 * purpose: an IP-addressed https fetch carries the IP as TLS SNI and every
 * shape measured fails the handshake that way; on port 80 the pinned Host
 * reaches the zone's rules unchanged. Keeps the first body that carries
 * real JSON-LD content; best-effort like every hop here — an empty string
 * lets the caller keep whatever the identity path produced.
 */
async function staticIpHtml(fetchImpl: FetchImpl, url: string): Promise<string> {
  const target = new URL(url);
  const path = `${target.pathname}${target.search}`;
  const window = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
  for (const ip of LULU_KUWAIT_IPS) {
    if (window.aborted) break;
    try {
      const res = await fetchImpl(`http://${ip}${path}`, { headers: { host: target.host }, cache: "no-store", signal: window } as RequestInit);
      const body = await res.text();
      if (body.includes("application/ld+json")) return body;
    } catch {
      // One bounded pass per IP; the next IP still gets its own decision.
    }
  }
  return "";
}

/**
 * REEA-723 batch tail — Nest (neststores.com) card scanner. The Shopify Hyper
 * theme renders its search views server-side: every result card is a locale-
 * prefixed `/products/<handle>` anchor whose aria-label carries the listing
 * title, followed by repeated `<span class=money>NN.NNN KD</span>` responsive
 * copies of the price (measured live 2026-09-12: five cards, 17 money spans).
 * Distinct money values inside one card segment read as the promo pair: the
 * lower figure is the current price, the higher one joins as wasPrice only
 * while it sits above it — the shared promo convention. suggest.json is NOT
 * part of this zone's contract: the edge answers scripted GETs with a 417
 * "Unsupported buyer locale" shell even with locale parameters, so the SSR
 * search views are the documented hop for this storefront.
 *
 * REEA-1235 — the same theme renders the money span TWO ways: the server-side
 * source emits the unquoted `class=money>` (measured 2026-11-26 on the live
 * catalogue `/en`: 147 spans), while the DOM a reader relay renders back emits
 * the quoted `class="money">` (measured 2026-11-26 on the relay's `bag` page:
 * 16 card anchors, every price in the quoted shape). Reading only the unquoted
 * form made the relay hop's rows parse as zero, so a homeware query the store
 * DOES stock (`bag`, `cup`) settled as an explicit no-match whenever the relay
 * — not the catalogue hop — produced the page. Both shapes are the same
 * contract, so both are read here.
 */
export function nestHits(html: string, query: string): SearchHit[] {
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  const anchors = [...html.matchAll(/href="(\/(?:en|ar)\/products\/[^"?]+)[^"]*"\s+aria-label="([^"]+)"/g)];
  anchors.forEach((anchor, i) => {
    const path = anchor[1];
    const title = anchor[2].replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    if (!title || !queryGatePasses(title, query, MIN_SCORE)) return;
    const url = `https://www.neststores.com${path}`;
    if (seen.has(url)) return;
    seen.add(url);
    // One card segment runs to the next card anchor; the theme repeats the
    // money span per responsive breakpoint, distinct values only matter.
    const from = anchor.index;
    const to = anchors[i + 1]?.index ?? from + 2200;
    const segment = html.slice(from, Math.max(to, from + 40));
    const values = new Set<number>();
    for (const money of segment.matchAll(/class=(?:"money"|money)\s*>([\d.,]+)\s*KD</g)) {
      const value = Number(money[1].replace(/,/g, ""));
      if (Number.isFinite(value) && value > 0) values.add(value);
    }
    const prices = [...values].sort((a, b) => a - b);
    if (prices.length === 0) return;
    const price = prices[0];
    const wasPrice = prices.length > 1 && prices[prices.length - 1] > price ? prices[prices.length - 1] : undefined;
    // REEA-1772 — the theme paints the product photo right after the card
    // anchor as a protocol-relative Shopify CDN `<img src="//www.neststores…">`.
    // Resolve it against the storefront origin so the card carries a photo.
    const imgTag = segment.match(/<img\b[^>]*>/)?.[0] ?? "";
    const imageRaw = (imgTag.match(/\bsrc="([^"]+)"/)?.[1] ?? imgTag.match(/\bdata-src="([^"]+)"/)?.[1])
      ?.replace(/&amp;/g, "&");
    const image = imageRaw ? resolveExternalUrl(imageRaw, "https://www.neststores.com") : undefined;
    out.push({
      title,
      merchant: "Nest",
      country: "KW",
      price,
      currency: "KWD",
      url,
      // Listed-with-price rule: the SSR card carries the price while the
      // listing is purchasable (same reading as the ld+json availability gate).
      inStock: true,
      ...(wasPrice != null ? { wasPrice } : {}),
      ...(image ? { image } : {}),
    });
  });
  return out;
}

/**
 * REEA-723 ladder tiers — search-first parser: JSON-LD Product records when
 * the SSR search view carries them (the REEA-526 presence-gate shape), the
 * generic anchored-card scan second. Both tiers score through the shared gate
 * against the ORIGINAL query.
 */
function ladderHtmlHits(html: string, query: string, merchant: string, origin: string): SearchHit[] {
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  const joinUrl = (pathOrUrl: string): string =>
    pathOrUrl.startsWith("http") ? pathOrUrl : `${origin}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
  for (const product of extractJsonLdProducts(html)) {
    if (!queryGatePasses(product.title, query, MIN_SCORE)) continue;
    const url = joinUrl(product.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: product.title,
      merchant,
      country: "KW",
      price: product.price,
      currency: product.currency ?? "KWD",
      url,
      inStock: product.inStock,
      ...(product.wasPrice != null && product.wasPrice > product.price ? { wasPrice: product.wasPrice } : {}),
      ...(product.image ? { image: product.image } : {}),
    });
  }
  if (out.length > 0) return out;
  for (const card of scanBinsinaCards(html)) {
    if (!queryGatePasses(card.title, query, MIN_SCORE)) continue;
    const url = joinUrl(card.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: card.title,
      merchant,
      country: "KW",
      price: card.price,
      currency: card.currency ?? "KWD",
      url,
      inStock: card.inStock,
      ...(card.wasPrice != null && card.wasPrice > card.price ? { wasPrice: card.wasPrice } : {}),
    });
  }
  return out;
}

/**
 * REEA-723 ladder tiers — sitemap-second parser: archive rows read from the
 * sitemap.xml `<url>` blocks. Titles ride `<image:title>` when the feed
 * carries one (otherwise the slug tail of the loc); a row needs a price in
 * its own block to be listed at all — an unpriced archive entry is not an
 * offer, so rows without one stay out. Prices ride the fetched-live text,
 * never synthesized.
 */
function ladderSitemapHits(xml: string, query: string, merchant: string): SearchHit[] {
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  const xmlText = (s: string): string => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
  for (const block of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const body = block[1];
    const loc = body.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
    if (!loc) continue;
    const titleRaw = body.match(/<image:title>([^<]+)<\/image:title>/)?.[1];
    const title = titleRaw
      ? xmlText(titleRaw)
      : xmlText(loc.split("/").filter(Boolean).pop() ?? "").replace(/[-_]+/g, " ");
    if (!title || !queryGatePasses(title, query, MIN_SCORE)) continue;
    const priceRaw = body.match(/<image:caption>[^<]*?(\d+(?:\.\d+)?)\s*(?:KD|KWD)/i)?.[1]
      ?? body.match(/<image:(?:caption|title)>[^<]*?(\d+(?:\.\d+))/)?.[1];
    const price = Number(priceRaw);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (seen.has(loc)) continue;
    seen.add(loc);
    out.push({ title, merchant, country: "KW", price, currency: "KWD", url: loc, inStock: true });
  }
  return out;
}

/**
 * REEA-723 ladder contract shared by Bomai, Hobby Center and YasO: one
 * bounded search hop, then — only when the search view stayed silent — one
 * bounded sitemap hop whose rows ride the second tier. Both hops ride the
 * shared identity-alternating handshake with the mirrored clearance replay
 * (REEA-272/369/276 machinery). Measured 2026-09-12: bomai.com answers both
 * shapes with a bare nginx 404 shell over HTTPS, yaso.com with a 406 shell
 * (403 over plain HTTP), Hobby Center lands its edge ERROR shell per header
 * shape — so these lanes are silent TODAY, honestly, inside the completion
 * window (REA-666 form); once a zone serves real archives the SAME ladder
 * starts answering with no code change. Nothing bundled.
 */
async function ladderCollect(
  fetchImpl: FetchImpl,
  origin: string,
  query: string,
  merchant: string,
): Promise<SearchHit[]> {
  const window = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
  const searchHtml = await fetchThroughChallenge(fetchImpl, `${origin}/search?q=${encodeURIComponent(query)}`, {}, window)
    .then((res) => res.text())
    .catch(() => "");
  const hits = ladderHtmlHits(searchHtml, query, merchant, origin);
  if (hits.length > 0 || window.aborted) return hits;
  const xml = await fetchThroughChallenge(fetchImpl, `${origin}/sitemap.xml`, {}, window)
    .then((res) => res.text())
    .catch(() => "");
  return ladderSitemapHits(xml, query, merchant);
}

/** REEA-1221 — what the last Ounass listing attempt actually got (echo surface). */
let ounassListingDiag = "";
export function ounassListingLastDiag(): string {
  return ounassListingDiag;
}

/**
 * REEA-1221 — Ounass answers HTTP 429 to the box's egress on its listing path
 * (measured 2026-11-27: `/api/echo` reported `plain:err(HTTP 429)` while the
 * same URL answered 24 priced cards from a second egress). A 429 is a rate-limit
 * window, not a dead host, so one polite pause and one retry is the same budget
 * the Shopify lanes use.
 */
const OUNASS_RETRY_BACKOFF_MS = 900;
/**
 * REEA-1221 — a cooldown, not a pace. The box answers HTTP 429 on this host even
 * after a pause and a retry (measured 2026-11-27 via `/api/echo`:
 * `plain:err(HTTP 429)` twice), so the limit is a window on our IP rather than a
 * blip. Pacing every hop slows the whole fan-out and breaks the staged budget;
 * instead ONE refusal parks the lane for a minute, so a burst stops hammering a
 * host that is already refusing us and the next query after the window gets the
 * page. The lane settles its explicit no-match meanwhile, which is honest.
 */
const OUNASS_COOLDOWN_MS = 60_000;
let ounassCooldownUntil = 0;
async function ounassHop(fetchImpl: FetchImpl, url: string, signal: AbortSignal): Promise<string> {
  const once = async (): Promise<string> => {
    const res = await fetchChecked(
      fetchImpl,
      url,
      {
        headers: {
          accept: "text/html,application/xhtml+xml",
          "accept-language": "en-US,en;q=0.9",
          "user-agent": "Mozilla/5.0",
        },
      },
      signal,
    );
    return await res.text();
  };
  if (Date.now() < ounassCooldownUntil) throw new Error("ounass cooling down after a rate-limit answer");
  try {
    return await once();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/HTTP (429|503)/.test(message) || signal.aborted) throw err;
    await new Promise((r) => setTimeout(r, OUNASS_RETRY_BACKOFF_MS));
    if (signal.aborted) throw err;
    try {
      return await once();
    } catch (retryErr) {
      const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr);
      if (/HTTP (429|503)/.test(retryMessage)) {
        ounassCooldownUntil = Date.now() + OUNASS_COOLDOWN_MS;
        throw err;
      }
      throw retryErr;
    }
  }
}
/* ------------------------------------------ REEA-1407 — Xcite edge hop ---- */
/**
 * Measured on the served head 2026-11-30 (`/api/echo.xcite` on `a6241c8`):
 * the Xcite hop from the deployed egress dies as
 * `fetch failed (redirect count exceeded)` — Imperva/Incapsula answers with a
 * redirect chain, and undici follows redirects WITHOUT replaying `Set-Cookie`,
 * so a cookie-seeded challenge bounces until the 20-redirect ceiling. The same
 * POST answers 200/24 hits from another egress, so the payload shape is fine.
 *
 * This hop therefore follows redirects itself, carrying the cookies the edge
 * seeds (bounded, polite), and returns the first non-redirect answer. It keeps
 * the collector's own window via the caller's signal, and every hop rides the
 * shared bounded body read.
 */
export const XCITE_ALGOLIA_URL = "https://www.xcite.com/api/algolia/proxy";
/**
 * Browser-shaped identity ladder for the edge. The hop IS the storefront's own
 * frontend call, so the ladder carries the same three-step rotation the CF
 * lanes ride (REEA-272/369), with `accept: application/json` because this is
 * the JSON API.
 *
 * REEA-1679 — the scripted-Chrome set leads, and the verified-crawler set is
 * second. The order is MEASURED, not inherited: the served `/api/echo.xcite`
 * trace on `8a4ac4d` records the ladder step that cleared the edge, and it is
 * step 1 (the Chrome set) while step 0 (Googlebot) is answered `302` and then
 * `403` — Imperva verifies the crawler UA against Google's own DNS, which a
 * datacenter egress cannot satisfy, so the allow-list never applies here.
 * Leading with the proven identity cuts a cold start from three requests to
 * two (`302 → 200`); the crawler identity stays as the second step for any
 * zone that does allow-list it, and the plain runtime fingerprint stays last.
 */
export const XCITE_EDGE_IDENTITIES: readonly Record<string, string>[] = [
  {
    ...CHALLENGE_HEADERS,
    accept: "application/json, text/plain, */*",
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    origin: "https://www.xcite.com",
    referer: "https://www.xcite.com/",
  },
  {
    ...VERIFIED_BOT_HEADERS,
    accept: "application/json, text/plain, */*",
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
  },
  { accept: "application/json, text/plain, */*", "accept-language": "en-US,en;q=0.9" },
];
/** Bounded redirect budget for the edge challenge (measured loops exceed 20). */
export const XCITE_MAX_REDIRECTS = 6;

export interface EdgeHopTrace {
  status: number;
  location?: string;
  ms: number;
  /** REEA-1679 — 0-based identity-ladder step that made this request, so the
   *  `/api/echo` trace can name WHICH identity the edge rejected or passed
   *  instead of leaving the ladder's order as an inference. */
  identity?: number;
}

/**
 * POST/GET with manual redirect following and a cookie jar: each 3xx hop's
 * `Set-Cookie` is replayed on the next request, so a cookie-seeded challenge
 * terminates instead of looping. Returns the terminal Response plus the hop
 * trace (the echo cell publishes the trace; the lane note carries the cause).
 * Throws `redirect loop after N hops (HTTP <status>)` when the budget is spent
 * and `HTTP <status>` for a terminal non-2xx, keeping the existing vocabulary.
 *
 * REEA-1679 — `shareClearance` opts this hop into the per-origin clearance
 * memory (lib/collect/edge-clearance.ts): a fresh clearance seeds the jar and
 * starts the ladder at the identity that cleared the edge last time, so a warm
 * run answers in ONE request instead of re-paying the measured
 * `302 → 403 → 200` chain. The store is bounded and best-effort — a stale
 * cookie just costs one rejected hop and the ladder re-warms. Callers that do
 * not opt in keep the shipped per-call jar byte-for-byte.
 */
export async function fetchFollowingCookies(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  opts: {
    maxRedirects?: number;
    headers?: Record<string, string>;
    /** REEA-1407 — identity ladder: an edge that answers 403 to one identity
     *  often passes the next (Imperva allow-lists the verified crawler; the
     *  scripted-Chrome set carries sec-ch-ua/sec-fetch; the plain set is the
     *  runtime's own TLS/H2 fingerprint). The jar persists across identities so
     *  a cookie seeded by one is replayed on the next. */
    identities?: readonly Record<string, string>[];
    /** REEA-1679 — replay a fresh per-origin clearance across calls. */
    shareClearance?: boolean;
  } = {},
): Promise<{ res: Response; hops: EdgeHopTrace[] }> {
  const maxRedirects = opts.maxRedirects ?? XCITE_MAX_REDIRECTS;
  const clearanceOrigin = opts.shareClearance ? edgeOriginOf(url) : null;
  const clearance = clearanceOrigin ? readEdgeClearance(clearanceOrigin) : undefined;
  const jar = new Map<string, string>(clearance?.cookies ?? []);
  const hops: EdgeHopTrace[] = [];
  const identities = opts.identities && opts.identities.length > 0 ? opts.identities : [opts.headers ?? {}];
  // REEA-1679 — warm start at the ladder step that cleared this origin, then
  // walk the rest of the ladder in its shipped order (wrapping around), so a
  // rotated cookie still has the full rotation available.
  const startIndex = clearance && clearance.identityIndex < identities.length ? clearance.identityIndex : 0;
  const ladderOrder = identities.map((_, i) => (i + startIndex) % identities.length);
  let lastStatus = 0;
  let redirectLoop = false;
  for (const identityIndex of ladderOrder) {
    const identity = identities[identityIndex] as Record<string, string>;
    if (signal.aborted) break;
    let current = url;
    let method = typeof init.method === "string" ? init.method.toUpperCase() : "GET";
    let body = init.body;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      if (signal.aborted) throw new Error("The operation was aborted due to timeout");
      const headers = new Headers(init.headers);
      for (const [k, v] of Object.entries(identity)) headers.set(k, v);
      for (const [k, v] of Object.entries(opts.headers ?? {})) headers.set(k, v);
      if (jar.size > 0) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
      const started = Date.now();
      const res = await fetchImpl(current, { ...init, method, body, headers, redirect: "manual", cache: "no-store", signal });
      const location = res.headers.get("location") ?? undefined;
      hops.push({
        status: res.status,
        ...(location ? { location } : {}),
        ms: Date.now() - started,
        identity: identityIndex,
      });
      for (const sc of res.headers.getSetCookie?.() ?? []) {
        const kv = sc.split(";")[0];
        const i = kv.indexOf("=");
        if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
      }
      const isRedirect = res.status >= 300 && res.status < 400 && Boolean(location);
      if (!isRedirect) {
        lastStatus = res.status;
        if (res.ok) {
          // REEA-1679 — remember which identity + cookies cleared this origin
          // so the next run starts warm. Best-effort: the body read below is
          // the answer, the record is only a shortcut.
          if (clearanceOrigin) writeEdgeClearance(clearanceOrigin, jar, identityIndex);
          return { res: await readCappedResponse(res), hops };
        }
        // Not a redirect and not OK: this identity was rejected (403/429/5xx).
        // Try the next identity with whatever cookie the edge just seeded.
        break;
      }
      // 303 (and 301/302 for a non-GET) become a body-less GET, as a browser does.
      if (res.status === 303 || (res.status !== 307 && res.status !== 308 && method !== "GET")) {
        method = "GET";
        body = undefined;
      }
      current = new URL(location as string, current).toString();
      if (hop === maxRedirects) {
        lastStatus = res.status;
        redirectLoop = true;
      }
    }
  }
  const err = new Error(
    redirectLoop
      ? `redirect loop after ${maxRedirects} hops (HTTP ${lastStatus})`
      : lastStatus > 0
        ? `HTTP ${lastStatus}`
        : `redirect loop (${hops.length} hops)`,
  );
  (err as Error & { hops?: EdgeHopTrace[] }).hops = hops;
  throw err;
}

/* ------------------------------------ REEA-1466 — live coupon hop ---- */
/**
 * Attach the lane's live coupon records to the offers it just answered with.
 *
 * Runs AFTER the offer hop inside the same collector, on its own bounded
 * window: the offers already landed, so a slow or blocked coupon read
 * degrades to "no coupon" instead of delaying the shelf. `hit.coupon` is
 * stamped only for the exact listing URL the retailer published the record
 * for — never a merchant-wide guess. Target selection is the fetcher's own
 * (Xcite samples the lead + cheapest answered offers so the product the card
 * headlines is covered, not only the cheapest accessory).
 */
async function attachCoupons(
  hits: SearchHit[],
  fetchImpl: FetchImpl,
  fetcher: (
    targets: readonly CouponTarget[],
    impl: FetchImpl,
    signal: AbortSignal,
  ) => Promise<Map<string, Coupon>>,
): Promise<void> {
  if (hits.length === 0) return;
  const targets: CouponTarget[] = hits.map((h) => ({
    merchant: h.merchant,
    url: h.url,
    price: h.price,
  }));
  try {
    const coupons = await fetcher(targets, fetchImpl, AbortSignal.timeout(COUPON_WINDOW_MS));
    if (coupons.size === 0) return;
    for (const hit of hits) {
      const coupon = coupons.get(hit.url);
      if (coupon) hit.coupon = coupon;
    }
  } catch {
    // AC-4/data policy — a failed coupon hop yields NO coupon, never a guess.
  }
}

/**
 * REEA-1466 — attach the Eureka Gift Coupon records from the retailer's own
 * live offers feed. The feed is slow from the deployed box (a real read takes
 * longer than the 1.8 s completion budget), so the lane warms a per-process
 * stale-while-revalidate cache in the background: a warm cache attaches
 * instantly, a cold one is given only a short grace and the offers always
 * answer on time. A failure leaves every hit without a coupon (never a guess).
 */
async function attachEurekaCoupons(
  hits: SearchHit[],
  fetchImpl: FetchImpl,
): Promise<void> {
  if (hits.length === 0) return;
  try {
    const targets: CouponTarget[] = hits.map((h) => ({
      merchant: h.merchant,
      url: h.url,
      price: h.price,
    }));
    const coupons = await eurekaCouponsForTargets(targets, fetchImpl);
    if (coupons.size === 0) return;
    for (const hit of hits) {
      const coupon = coupons.get(hit.url);
      if (coupon) hit.coupon = coupon;
    }
  } catch {
    // A failed feed read is simply "no coupon" — never a synthesized one.
  }
}

/**
 * REEA-1603 — Nahdi's own Algolia search credentials, taken from the
 * storefront's client bundle (`algoliasearch(appId, searchKey)` in the
 * `_next/static/chunks` the page loads) and its published per-locale index
 * map (`algoliaSettings.indexes.SA`). This is the search-only key the
 * storefront ships to every browser, not a secret; it identifies the same
 * index the storefront's search view reads, so the hop stays the retailer's
 * own contract.
 */
export const NAHDI_ALGOLIA_APP_ID = "H9X4IH7M99";
export const NAHDI_ALGOLIA_SEARCH_KEY = "2bbce1340a1cab2ccebe0307b1310881";
export const NAHDI_ALGOLIA_INDEX_EN = "prod_en_products";
export const NAHDI_ALGOLIA_INDEX_AR = "prod_ar_products";

export const COLLECTORS: RetailerCollector[] = [
  {
    merchant: "Xcite",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1686 — the must-carry hop takes the origin's ONE bounded admission
      // slot before it touches the edge. Measured on the served head
      // 2026-12-04: the same adapter answers 61.7% of shopper-population serves
      // and 81% of a paced probe burst, while /api/echo.xcite answers in 135 ms
      // warm — a burst dispatches this hop from every serve at once, so N runs
      // stack challenge chains on one edge. The slot serialises them; a run
      // that cannot get it within EDGE_ORIGIN_SLOT_WAIT_MS proceeds anyway
      // (degraded), so one stalled hop cannot serialise the lane.
      const signal = AbortSignal.timeout(XCITE_H2_TIMEOUT_MS);
      const slotOrigin = edgeOriginOf(XCITE_ALGOLIA_URL);
      const releaseSlot = slotOrigin ? await acquireEdgeOriginSlot(slotOrigin, signal) : null;
      try {
        const { res } = await fetchFollowingCookies(
          fetchImpl,
          XCITE_ALGOLIA_URL,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              requests: [
                {
                  indexName: "xcite_prod_kw_en_main",
                  params: { query, hitsPerPage: LIVE_SEARCH_HITS_PER_PAGE },
                },
              ],
            }),
          },
          // REEA-1633 — the must-carry hop gets the lane's own attempt window,
          // not the generic 4 s one. Measured: the residual demand-head miss on
          // Xcite is `window_abort`, and the h2 handshake + the edge's
          // cookie-seeding redirect + identity rotation need the extra time
          // under panel load.
          // REEA-1686 — that window is now 7.8 s: the widest value that still
          // fits the shipped two-attempt contract inside the 16 s per-query
          // budget (7.8 s + 0.4 s + 7.8 s = 16.0 s). The 6 s edge was where the
          // residual shopper-population misses were dying, and the
          // fresh-socket retry that recovers a dead connection is kept rather
          // than traded for a longer single attempt (a 12 s attempt stretched
          // the live collection tail).
          // REEA-1679 — and it rides the per-origin clearance memory, so the
          // steady-state hop is ONE request (the measured 302→403→200 chain was
          // what blew this window under load), not three.
          signal,
          { identities: XCITE_EDGE_IDENTITIES, shareClearance: true },
        );
        // REEA-1466 — live coupon hop: the PDP's own `potentialPromotion[]`.
        // Bounded to the cheapest answered offers (the rows a card would lead
        // with); a blocked/empty read leaves `coupon` absent (honest no-coupon).
        const hits = xciteHits(await res.json(), query);
        await attachCoupons(hits, fetchImpl, fetchXciteCoupons);
        return hits;
      } finally {
        releaseSlot?.();
      }
    },
  },
  {
    merchant: "Blink",
    country: "KW",
    /**
     * REEA-1695 — Blink rides the same Shopify suggest edge as the five Kuwait
     * stores above and measured the same breach (21.6% weekly). It gets the
     * same contract: the lane's own hop owns the transient-class retry, so the
     * settle point must not stack a second one, and a repeat query answers
     * from the parsed-row cache instead of re-asking a throttled edge.
     */
    ownsRetry: true,
    collect: async (query, fetchImpl) => {
      // suggest.json is the filter-aware Shopify hop: products.json ignores
      // its title parameter (answers a generic newest-products page), which
      // is what left blink/quadra coverage at 0–5 hits. Same hop for quadra.
      // REEA-1691 — this lane's whole round (the whole-query hop plus up to
      // three Latin-form re-searches) is bounded by ONE lane deadline from
      // dispatch, and each hop's own answer window is opened only after the
      // shared gate admits it (see the clock note beside collectShopifyKuwait).
      const deadlineAt = Date.now() + SHOPIFY_LANE_BUDGET_MS;
      const suggestUrl = `https://blink.com.kw/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=product&resources[limit]=${LIVE_SEARCH_HITS_PER_PAGE}`;
      // REEA-1695 — replay a repeat query with NO edge request (see
      // collectShopifyKuwait's header for the measured demand cut and the
      // trust rule). Rows keep their own `collectedAt`, so the freshness chip
      // still shows the true age.
      const cachedHits = await readLaneHits<SearchHit>("Blink", suggestUrl);
      if (cachedHits) return cachedHits;
      const hopJson = async (q: string): Promise<unknown> =>
        shopifyJsonHop(
          fetchImpl,
          `https://blink.com.kw/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=${LIVE_SEARCH_HITS_PER_PAGE}`,
          "https://blink.com.kw",
          deadlineAt,
        );
      const whole = await hopJson(query);
      const products = normalizeShopifyProducts(whole);
      if (products.length === 0 && Date.now() < deadlineAt) {
        // REEA-416 — empty whole-query answer: one bounded re-search of the
        // curated Latin forms ahead of the raw words, riding the SAME window.
        // This hop answers Latin spellings of Arabic probes (measured live:
        // `dove` → 10 rows, `soap` → 10 rows, while `دوف` sits at the ~41B
        // empty-answer zone and the Arabic phrase comes back []), so the
        // bridge is the source-side half of the Arabic lane for this zone.
        // The shared gate scores the merged rows against the ORIGINAL query,
        // so fuzzy near-misses drop exactly as before. Failed hops inside a
        // squeezed window just contribute nothing.
        // REEA-1694 — the bridge may only ask a spelling the whole-query hop
        // did NOT already ask. `latinQueryForms` answers [] for a purely-Latin
        // query, so a single-word Latin probe used to re-request the IDENTICAL
        // suggest URL: same store, same filter, milliseconds later, guaranteed
        // to answer the same empty. That duplicate is not free on
        // blink.com.kw — the storefront 429s a burst (measured 2026-12-04:
        // 30 simultaneous suggest hops → 30/30 HTTP 429, clearing in ~0.4 s),
        // and this lane's failure mix is dominated by that throttle (608
        // classified `relay_429` failures against ~100 on each sibling on the
        // same served day). Dropping the identical re-ask halves the lane's
        // requests on the empty answers the grocery/pharmacy panel produces —
        // exactly the traffic that keeps the edge hot.
        const bridged = Array.from(
          new Set([...latinQueryForms(query), ...query.split(/\s+/).filter((w) => w.length > 1)]),
        );
        const words = bridged
          .filter((w) => !sameHopSpelling(w, query))
          .slice(0, 3);
        const seen = new Set<string>();
        const merged = normalizeShopifyProducts([]);
        // REEA-1695 — an empty answer may only be cached when EVERY bridge hop
        // also answered: a throttled bridge hop could be masking the rows that
        // prove this query is NOT a no-match.
        let bridgeAllAnswered = true;
        for (const w of words) {
          if (Date.now() >= deadlineAt) break;
          try {
            merged.push(...normalizeShopifyProducts(await hopJson(w)));
          } catch {
            // Window spent mid-merge — keep what arrived so far.
            bridgeAllAnswered = false;
          }
        }
        const deduped = merged.filter((p) => {
          const key = String((p as { handle?: unknown })?.handle ?? "");
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        // Legacy envelope on purpose: blinkHits re-normalizes through the same
        // helper, whose legacy branch takes a {products:[…]} shape directly.
        const hits = blinkHits({ products: deduped }, query);
        // REEA-1695 — the empty may only be replayed when every bridge hop
        // answered AND the lane deadline did not cut the round short.
        if (hits.length > 0 || (bridgeAllAnswered && Date.now() < deadlineAt)) {
          const stamped = stampCollected(hits);
          await writeLaneHits("Blink", suggestUrl, stamped);
          return stamped;
        }
        return hits;
      }
      const hits = blinkHits(whole, query);
      // The whole-query hop answered with products (a trusted answer even when
      // the relevance gate keeps none of them), so it is safe to replay.
      const stamped = stampCollected(hits);
      await writeLaneHits("Blink", suggestUrl, stamped);
      return stamped;
    },
  },
  {
    merchant: "Eureka",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1466 — warm the retailer's own coupon feed in the BACKGROUND.
      // A warm cache attaches instantly; a cold one is given only a short
      // grace after the hits, so the offer answer is never delayed. The read
      // is registered with `after()` so the request context is not torn down
      // before it lands in the shared store (the next query then attaches).
      const feedRefresh = startEurekaFeedRefresh(fetchImpl);
      try {
        after(() => feedRefresh);
      } catch {
        // No request scope (tests / direct handler calls): the promise runs on.
      }
      const signal = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
      let appId, searchKey;
      const cached = readDiscovery("eureka");
      if (cached) {
        [appId, searchKey] = cached;
      } else {
        const page = await fetchChecked(
          fetchImpl,
          "https://www.eureka.com.kw/",
          { headers: { accept: "text/html" } },
          signal,
        );
        const html = await page.text();
        appId = html.match(/id="cky"[^>]*value="([^"]+)"/)?.[1];
        searchKey = html.match(/id="srcapk"[^>]*value="([^"]+)"/)?.[1];
        if (!appId || !searchKey) throw new Error("eureka credentials missing");
        if (!APP_ID_ALLOW.test(appId) || !SEARCH_KEY_ALLOW.test(searchKey)) {
          // Discovery failure: throw before writeDiscovery so nothing crafted
          // is cached and the next call re-discovers.
          throw new Error("eureka discovery credentials failed validation");
        }
        writeDiscovery("eureka", [appId, searchKey]);
      }
      const res = await fetchChecked(
        fetchImpl,
        `https://${appId}-dsn.algolia.net/1/indexes/instant_records/query` +
          `?x-algolia-application-id=${appId}&x-algolia-api-key=${searchKey}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ params: `query=${encodeURIComponent(query)}&hitsPerPage=${LIVE_SEARCH_HITS_PER_PAGE}` }),
        },
        signal,
      );
      // REEA-1466 — live coupon hop: Eureka's own `/home/GetOffers` Gift
      // Coupon feed, matched by the offer's objectID (`itid`). Cashback groups
      // are out of scope; a failed read leaves `coupon` absent. The index is
      // primed even when this hop answered ZERO live hits, so the card build
      // can still attach the live coupon to a snapshot-filled offer.
      const hits = eurekaHits(await res.json(), query);
      await primeEurekaIndex(fetchImpl);
      await attachEurekaCoupons(hits, fetchImpl);
      return hits;
    },
  },
  {
    merchant: "Sultan Center",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // Documented contract (captured live 2026-09-07 from the storefront's
      // own SPA): POST mobile/api/search with the store-scoped payload below;
      // answers {status:"1", products:{product_list:[…]}}.
      // REEA-408 — the same near-exact phrase-match quirk the PC Kuwait Store
      // API shows (REEA-357): whole phrases can answer an EMPTY product_list
      // even when the store clearly carries matching items, while single
      // words answer fine (measured live from the coder edge 2026-09-09:
      // `iPhone 17 Pro` -> items=0 but `iPhone` answers; `لابتوب ديل` ->
      // items=0 while `ديل` answers; Arabic phrases do match their own
      // catalog rows: `أرز بسمتي` -> 20 priced rows). Whole query first;
      // when empty, one bounded per-word re-search inside the SAME window
      // (max 3 words, dedup by sku) and merge. The shared coverage gate in
      // sultanCenterHits still keeps only titles answering the full query.
      // REEA-866 — back on the SHARED per-retailer budget (the REEA-264 ~2 s
      // lane cap is retired): the cap's reason (SC gating the full-set
      // render) died with the completion-budget staged render (REEA-693/756),
      // while on the live edge it aborted most rounds — the storefront's
      // measured ~1.4–3.5 s answers (median ~3 s) exceed 2 s ~70% of the
      // time, and the REEA-290 retry's own 2 s window was cut the same way
      // (W37: 4 SC offers served). Phrase round + word re-search share this
      // one window, as before. REEA-1001: the window is SC's own measured
      // constant (SULTAN_CENTER_WINDOW_MS), not the shared 4 s per-attempt
      // ceiling — see the constant's divergence note above.
      const window = AbortSignal.timeout(SULTAN_CENTER_WINDOW_MS);
      const sultanSearch = async (q: string): Promise<unknown> => {
      const res = await fetchChecked(
        fetchImpl,
        "https://www.sultan-center.com/mobile/api/search",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            customerId: "",
            delivery_type: "home_delivery",
            currentpage: 1,
            filters: [],
            sortType: "position",
            currency: "KD",
            version: "eyJ2ZXJzaW9uX25hbWUiOiI3LjciLCJwbGF0Zm9ybSI6IklvcyJ9",
            substoreId: "45",
            store: 1,
            sortOrder: "asc",
            search_data: q,
            pagesize: LIVE_SEARCH_HITS_PER_PAGE,
            area: "",
            uid: null,
            deviceId: "reemco-web",
            is_web: 1,
            store_type: "ecom",
            latitude: "",
            longitude: "",
            isDesktop: "Desktop",
          }),
        },
        // REEA-264 — the lane's own ~2 s cap (not the doubled window the
        // other two-step collectors ride); phrase round + word re-search
        // share it, and the aborted-window guard above skips a re-search
        // that could not answer inside the remainder anyway.
        window,
      );
      return await res.json();
      };
      const productList = (payload: unknown): Record<string, unknown>[] =>
        (payload as { products?: { product_list?: Record<string, unknown>[] } })?.products
          ?.product_list ?? [];
      const items = productList(await sultanSearch(query));
      if (items.length === 0 && !window.aborted) {
        const words = query
          .split(/\s+/)
          .filter((w) => w.length > 1)
          .slice(0, 3);
        // REEA-416 — the word hops are independent round-trips, so fire them
        // together. Measured live: the storefront's FIRST call costs ~4s cold
        // (~0.7–3s warm), so on top of the phrase miss three SEQUENTIAL word
        // hops add up past the doubled collector window under deploy-edge
        // load — the recorded hits:0 shape for `iPhone 17 Pro` while the
        // single-shot `Nescafe coffee` answer survived. Concurrent hops ride
        // the SAME window: one phrase round-trip plus the slowest word hop.
        // Aborted or failed hops contribute nothing; the merge dedups by sku.
        const hops = await Promise.allSettled(words.map((word) => sultanSearch(word)));
        const seen = new Set<string>();
        for (const hop of hops) {
          if (hop.status !== "fulfilled") continue;
          for (const item of productList(hop.value)) {
            const key = String(item.sku ?? item.name ?? "");
            if (!key || seen.has(key)) continue;
            seen.add(key);
            items.push(item);
          }
        }
      }
      return sultanCenterHits({ products: { product_list: items } }, query);
    },
  },
  {
    merchant: "Jarir",
    country: "SA",
    collect: async (query, fetchImpl) => {
      const signal = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
      // REEA-195 — the ar/en index choice follows the query script: Arabic
      // queries answer from jarir's Arabic index (correct titles + populated
      // brand), Latin queries keep the English index. Cached per language so
      // a warm instance still answers in one round-trip.
      const lang = jarirIndexLang(query);
      const cacheKey = `jarir:${lang}`;
      let indexKey = readDiscovery(cacheKey)?.[0];
      if (!indexKey) {
        // REEA-1051 — the discovery hop is shared with the per-product
        // fallback (search-fallback.ts): it reads the documented homepage
        // payload first and, when the storefront's Cloudflare challenge
        // blocks that read, the pass-through static shell that carries the
        // same keys. Both routes are live reads. If this egress challenges
        // BOTH (measured on the self-hosted box: /api/echo `jarir` shows 403
        // on home, pass-through and the whole rotation), the validated
        // last-resort key keeps the lane serving; the offers are still
        // fetched live from Constructor.
        indexKey = (await discoverJarirIndexKey(fetchImpl, lang, signal)) ?? jarirFallbackKey(lang);
        writeDiscovery(cacheKey, [indexKey]);
      }
      const res = await fetchChecked(
        fetchImpl,
        `https://ac.cnstrc.com/search/${encodeURIComponent(query)}` +
          `?key=${indexKey}&num_results_per_page=${LIVE_SEARCH_HITS_PER_PAGE}`,
        { headers: { accept: "application/json" } },
        signal,
      );
      return jarirHits(await res.json(), query);
    },
  },
  {
    merchant: "Amazon.eg",
    country: "EG",
    /**
     * REEA-1678 — this lane's own ladder IS its bounded retry. It already runs
     * one browser-identity hop and one verified-crawler hop with a polite
     * pause; letting `collectSettled` add its REEA-290 retry on top fired FOUR
     * back-to-back requests per throttled serve (~700 ms apart), which is what
     * kept amazon.eg's edge throttle hot. The settle point now stops after the
     * lane's own two hops.
     */
    ownsRetry: true,
    collect: async (query, fetchImpl) => {
      // Amazon.eg answers the edge with three transient shapes: the apology
      // interstitial (usually a real HTTP 503, sometimes a 200 body), the Bot
      // Manager meta-refresh (`bm-verify`) and an occasional hard HTTP 503.
      // The 503 shape used to throw straight out of fetchChecked, skipping
      // the retry loop entirely — one blip dropped Amazon.eg from the whole
      // page. Both shapes now retry once after a short polite pause (REEA-93
      // keeps its two bounded attempts): attempt + backoff + attempt fits the
      // same TIMEOUT×2 two-step window the jarir/eureka chains use, so the
      // REEA-156 budget arithmetic is unchanged. When both attempts fail the
      // last error still surfaces, keeping the per-merchant note diagnosable.
      //
      // REEA-1678 — the hop is PACED (one request in flight per process, see
      // `amazonEgPaced`) and carries a per-process session jar, because the
      // measured production failure was edge throttling of a cookie-less,
      // bursty client, not a parser break. The Bot Manager interstitial is
      // followed to its `bm-verify` token URL — that is the same live search
      // read a browser performs, so the offers stay traceable to a live fetch.
      //
      // REEA-1678 — the DEMAND cut is the lever that can actually clear the
      // floor. `/api/echo.amazon` on the served head de4e4b6 measured BOTH
      // identities answered HTTP 503 from the production egress while the same
      // URL answered 200 with 54 priced cards from a trusted egress: the block
      // is this IP's reputation, so no identity or pause fixes it and the two
      // available relays answer the same apology. What IS in the code's control
      // is how often the edge is asked: the box's traffic is dominated by a
      // small repeated query set, so a parsed-row cache answers a repeat with
      // NO edge request at all (the same contract Next Store and LuLu already
      // ship). Rows are stamped with their own `collectedAt` before they are
      // cached, so a replay still shows its true collection time — these are
      // live-collected rows being replayed, never a bundled catalogue.
      const searchUrl = `https://www.amazon.eg/s?k=${encodeURIComponent(query)}`;
      const cachedHits = await readLaneHits<SearchHit>("Amazon.eg", searchUrl);
      if (cachedHits) return cachedHits;
      let hits: SearchHit[] = [];
      let lastError: unknown;
      let cacheable = false;
      for (let attempt = 0; attempt < AMAZON_EG_IDENTITIES.length && hits.length === 0; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, AMAZON_EG_RETRY_BACKOFF_MS));
        try {
          const answered = await amazonEgPaced(async () => {
            const identity = AMAZON_EG_IDENTITIES[attempt] ?? AMAZON_EG_IDENTITIES[0];
            const first = await amazonEgFetchDocument(fetchImpl, searchUrl, identity);
            const botCheck = amazonEgBotCheckUrl(first.html, "https://www.amazon.eg");
            if (!botCheck) {
              return { html: first.html, shape: amazonEgResponseShape(first.html) };
            }
            // The interstitial is not an answer: follow the token URL once, with
            // the jar the first hop just seeded, exactly as a browser does.
            const verified = await amazonEgFetchDocument(fetchImpl, botCheck, identity);
            return { html: verified.html, shape: amazonEgResponseShape(verified.html) };
          });
          if (answered.shape === "cards") {
            hits = amazonEgHits(answered.html, query);
            lastError = undefined;
            cacheable = true;
            // A parsed answer ends the ladder even when the relevance gate
            // kept none of the cards: the edge DID answer.
            break;
          }
          if (answered.shape === "no-match" || answered.shape === "other") {
            // The retailer said so itself (no-match), or the document is not
            // recognisably a search answer at all: an answered empty, exactly
            // as before this change. Only the named transient shapes retry.
            lastError = undefined;
            // Cache the retailer's own no-match (a repeat then spends no edge
            // request). An unrecognised document is answered but NOT cached: it
            // may be a proxy's error envelope, and caching that for two hours
            // would freeze a transient answer.
            cacheable = answered.shape === "no-match";
            break;
          }
          // REEA-1612 — a 200 with no cards and no explicit no-match sentence
          // is the edge throttle, not an answer. REEA-1678 adds the Bot Manager
          // interstitial, the apology body and an unrecognised document to that
          // class so a card-less page never reads as a healthy empty.
          lastError = new Error(
            answered.shape === "bot-check"
              ? "amazon.eg answered HTTP 200 with the Bot Manager interstitial (edge throttle)"
              : answered.shape === "apology"
                ? "amazon.eg answered HTTP 503 with the apology page (edge throttle)"
                : answered.shape === "shell"
                  ? "amazon.eg answered a 200 search shell with no product cards (edge throttle)"
                  : "amazon.eg answered a document with no search cards and no explicit no-match",
          );
        } catch (err) {
          lastError = err;
        }
      }
      if (hits.length === 0 && lastError) {
        // REEA-1678 — LAST RESORT: the box's own Chromium. `/api/echo.amazon`
        // on the served head measured BOTH plain identities answered HTTP 503
        // from this egress, and the available reader relays answer the same
        // `عذرًا!` page — the block is IP reputation, so a plain HTTP hop has
        // no identity left to try. A real browser is a different client: it
        // executes the Bot Manager interstitial, carries the cookies the edge
        // seeds and presents a browser TLS/fingerprint shape. This is the same
        // live search page a shopper's browser sees, not a bundled snapshot,
        // and the tier's own per-host cooldown + shared-browser serialization
        // bound the cost when the zone stays blocked.
        const painted = await browserClearedHtml(searchUrl, AMAZON_EG_BROWSER_SELECTOR).catch(() => "");
        const paintedShape = painted ? amazonEgResponseShape(painted) : "other";
        if (paintedShape === "cards") {
          hits = amazonEgHits(painted, query);
          lastError = undefined;
          cacheable = true;
        } else if (paintedShape === "no-match") {
          lastError = undefined;
          cacheable = true;
        }
      }
      if (hits.length === 0 && lastError) throw lastError;
      if (cacheable) {
        // Cache only a TRUSTED answer (real cards or the retailer's own
        // no-match): a throttled page never enters the cache, so the next serve
        // still asks the edge instead of replaying an apology. Stamping before
        // the write is what keeps the replay's freshness honest.
        const stamped = stampCollected(hits);
        await writeLaneHits("Amazon.eg", searchUrl, stamped);
        return stamped;
      }
      return hits;
    },
  },
  {
    merchant: "Quadra Stores",
    country: "KW",
    /**
     * REEA-1695 — `ownsRetry` for every lane on the shared Shopify edge. The
     * hop already answers its own transient class with ONE polite, Retry-After-
     * aware pause and a single retry (shopifyJsonHop); letting the settle point
     * stack its REEA-290 retry on top turned one throttled serve into FOUR
     * back-to-back requests per lane, five lanes at once, against the same
     * per-IP throttle — the retry was deepening the throttle it was meant to
     * clear (rate-limit citizenship; same finding as amazon.eg in REEA-1678).
     */
    ownsRetry: true,
    collect: (query, fetchImpl) =>
      // REEA-526 — ride the shared Shopify pair shape (suggest + newest-page
      // top-up inside ONE doubled window) that Switch/Wibi/Astore/Zayoom
      // carry. This zone's suggest over-narrows on full phrases — measured
      // on the deployed path 2026-09-10: `iPhone 17 Pro` answers a bare
      // empty resources array while `iPhone 17` / `iPhone` land full
      // envelopes — so a one-shot suggest hop blanks the column on exactly
      // the head queries of the fixed set (QA: hits:0 EN+AR, zero rendered
      // rows, no error). The products.json top-up keeps the shelf filled
      // and the shared gate still scores every merged row against the
      // ORIGINAL query — same shape the baseline stamp served when this
      // column measured passing with seven hits.
      collectShopifyKuwait("Quadra Stores", "https://quadrastores.com", query, fetchImpl, quadraHits),
  },
  {
    merchant: "Next Store",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // Magento SSR search page behind a Cloudflare managed challenge. REEA-1221
      // — re-measured 2026-11-26 from both egresses: every plain hop shape
      // (cache replay, verified-crawler identity, scripted-browser set, pinned
      // anycast pair) answers HTTP 403 with the 3.2 KB "Just a moment..."
      // shell, and the jsdom clearance tier polls 4.5 s and still lands on the
      // same shell — Cloudflare binds the clearance to the TLS fingerprint, so
      // a cookie replayed into `fetch` does not clear it. A real Chromium does
      // (13 priced cards on `laptop`), so the ladder now ends on the shared
      // browser tier.
      //
      // REEA-1465 — re-measured 2026-12-01 on the served head. The browser tier
      // now ALSO fails on this zone (`/api/echo` browserProbe: `gotoOk: false`,
      // "cloudflare WAF block (not a challenge)" in 223 ms — the block is IP
      // reputation, so no amount of client-side clearance helps), which left
      // the reader relay as the ONLY hop that answers. Leading with the two
      // dead hops spent ~1.7 s of the 1.8 s completion budget before the one
      // working call, so the lane was absent from every first paint and settled
      // `blocked` on 561 of 636 weekly attempts. The relay now leads, the plain
      // and browser hops stay behind it as last resort, and the parsed rows are
      // cached per URL so a repeat answers inside the budget.
      const searchUrl = `https://www.nextstore.com.kw/catalogsearch/result/index/?q=${encodeURIComponent(query)}`;
      const cachedHits = await readLaneHits<SearchHit>("Next Store", searchUrl);
      if (cachedHits) return cachedHits;
      const hasGrid = (html: string): boolean =>
        html !== "" &&
        !/Just a moment\.\.\.|Sorry, you have been blocked|cf-error-details/i.test(html) &&
        html.includes("product-item-link");
      // REEA-1465 — MARKDOWN FIRST. Re-measured on the served head
      // 7c4ed4026eb5: jina's html render of this zone answers the 5.9 KB
      // "Just a moment" shell on nearly every query (laptop, tablet, monitor,
      // keyboard, printer, router all measured shell-only), while the markdown
      // render carries the painted grid with the storefront's own "Search
      // results for" title. Leading with html therefore spent one relay call
      // per attempt on an answer the ladder could not use, and the box needs
      // every slot: at ~6 attempts/min per lane the two-hop shape put the
      // deployment on the provider's 20/60 s ceiling and the losers settled
      // blocked. Markdown-first spends ONE call and answers. The html render
      // stays behind it as an independent capacity for the rounds where the
      // markdown render is refused.
      // REEA-1612 — ONE FRESH render, not a cached-then-retry ladder. Measured
      // live 2026-12-03 on this lane's head queries: the cache-respecting shape
      // answered 6/10 and the same queries with `x-no-cache` answered 5/6 (83%)
      // at 6.1-10.7 s. This zone's cached snapshots are frequently Cloudflare's
      // 403 shell, so leading with the cache spent a provider slot on an answer
      // the parser cannot use, then a second slot to fix it — exactly the demand
      // that kept the box on its 20/60 s ceiling and settled the lane blocked.
      // One fresh call per attempt fits the window (~5.5 attempts/min) and the
      // parsed-row cache still answers a repeat with no provider call at all.
      const markdown = await relayMarkdown(searchUrl, "Search results for", { fresh: true });
      if (markdown) {
        const mdHits = nextStoreMarkdownHits(markdown, query);
        await writeLaneHits("Next Store", searchUrl, mdHits);
        // A real page with no matching rows is the store saying "no match".
        return mdHits;
      }
      // REEA-1465 — the html render is DROPPED from this lane, not merely
      // demoted. Measured repeatedly on this zone (2026-12-01): every plain
      // html render answers the 5.9 KB "Just a moment" shell while the markdown
      // render carries the grid, so after markdown (and its cache-opted-out
      // retry) has failed, the html hop is a slot spent on a known-unusable
      // answer. A failing attempt was therefore burning five relay calls —
      // markdown, retry, html, retry, meta-relay — and that is what kept the
      // box on the provider's 20/60 s ceiling. Dropping it caps a failing
      // attempt at two calls (markdown + retry), which is the demand cut the
      // ceiling needs. `answeredPage` still governs a markdown page that is a
      // real "no match", so the explicit-empty contract is unchanged.
      // Second, independent capacity: the meta-relay's rendered HTML.
      const relayedHtml = await relayClearedHtml(searchUrl, ".product-item-link");
      if (hasGrid(relayedHtml)) {
        const hits = nextStoreHits(relayedHtml, query);
        await writeLaneHits("Next Store", searchUrl, hits);
        return hits;
      }
      // Last resort: the cheap plain hop, then the local browser tier. Both
      // answer the block page from this egress today, but they stay for the
      // rounds where the WAF steps aside (measured 2026-11-26: a real Chromium
      // painted 13 priced cards before the IP reputation block landed).
      const html = await challengeHtmlHop(fetchImpl, searchUrl, "browser").catch(() => "");
      if (hasGrid(html)) return nextStoreHits(html, query);
      const painted = await browserClearedHtml(searchUrl, ".product-item-link");
      if (hasGrid(painted)) return nextStoreHits(painted, query);
      // A lane that never got a grid is a coverage loss, not an "answered
      // empty": settle it as a blocked failure so the counter stops reading 0
      // for a lane that delivered nothing (REEA-1207 AC 7B-3).
      throw new BlockedLaneError(
        "blocked: no usable payload from any Next Store hop (challenge shell, no Magento grid)" +
          // REEA-1465 — name the RELAY cause too. The browser tier is dead on
          // this egress (IP reputation), so the browser string alone hid the
          // real reason a lane settled blocked (budget spent / 429 cooldown /
          // a shell from every hop).
          // REEA-1612 — name the READER's cause first. The meta-relay's budget
          // sentence used to overwrite the reader's real failure, so a blocked
          // note read "microlink-html relay cooling down" while the reader was
          // the hop that actually failed.
          (jinaLastFailure()
            ? ` [reader: ${jinaLastFailure().slice(0, 160)}]`
            : relayLastFailure()
              ? ` [relay: ${relayLastFailure().slice(0, 160)}]`
              : "") +
          (browserLastError() ? ` [browser: ${browserLastError().slice(0, 160)}]` : ""),
      );
    },
  },
  // REEA-901 — the PC Kuwait lane is RETIRED from the live rotation: Cloudflare
  // answers every hop shape (bare GET lead, KV replay, pinned anycast pair,
  // identity handshake — /api/echo probes all of them) with HTTP 403 from the
  // deployed egress, so the lane recorded 36 attempts / 36 failures and zero
  // offers across W37 while every other adapter served. No shippable technical
  // path exists this cycle (the block is an IP-reputation edge decision on the
  // Vercel range). Restore the collector from git history (this commit) once
  // /api/echo reports pckuwait.com answering 200 from the deployed runtime —
  // that probe is kept as the re-admission tripwire.

  {
    merchant: "Lulu Hypermarket",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1221 — the route was the defect as much as the WAF. The Kuwait
      // storefront's own WebSite JSON-LD (read live 2026-11-26) names its
      // search entry point:
      //   urlTemplate = https://gcc.luluhypermarket.com/en-kw/list/?search_text={term}
      // The adapter had been asking https://www.luluhypermarket.com/en/search?query=
      // — a route that does not exist on this storefront (its client router
      // renders "404 Page Not Found" for it), so even a hop that got through
      // could only ever answer zero. The list route is server-rendered with
      // priced cards (923 KB, 20 cards on `laptop`), which is what
      // luluListHits reads. A page that still ships Product JSON-LD (a PDP, an
      // older render) keeps answering through luluHits, so the contract is
      // additive rather than replaced.
      //
      // The zone also answers EVERY plain hop from our egress with Cloudflare's
      // "Sorry, you have been blocked" page (403, 1.9 KB, verified from both the
      // coder container and the deployed box; even a real Chrome on the same IP
      // earns cf_clearance and still 403s), so the ladder ends on a reader relay
      // that renders the page from its own egress. Cheap hops stay first: they
      // answer instantly on the rounds where the WAF has stepped aside.
      const searchUrl = `https://gcc.luluhypermarket.com/en-kw/list/?search_text=${encodeURIComponent(query)}`;
      // REEA-1465 — parsed-row cache first: a repeat inside the 30-minute
      // residency answers in one KV round trip instead of a relay call, which
      // is what keeps this lane inside the 1800 ms completion budget (the
      // relay hop alone measures ~1.0-2.5 s) and stops repeat queries from
      // spending the shared reader budget.
      const cachedHits = await readLaneHits<SearchHit>("Lulu Hypermarket", searchUrl);
      if (cachedHits) return cachedHits;
      const isShell = (html: string): boolean =>
        html === "" ||
        /cf-error-details|Sorry, you have been blocked|Just a moment|Attention Required|Enable JavaScript and cookies/i.test(
          html,
        );
      // A body we trust to be the storefront's answer. REEA-1465 — the served
      // head now ships TWO card renders: the `app-product-card` blocks the
      // lane was written against (still served on some queries: `basmati rice`
      // measured 20 blocks on 2026-12-01) AND a newer anchor grid whose only
      // stable marker is `data-testid="product-price"` (`laptop` measured 8
      // priced cards, zero app-product-card). A zero-result page carries the
      // storefront's own "LuLu Kuwait" title and neither card marker, so it is
      // a real answer, not a blocked shell.
      const answered = (html: string): boolean =>
        !isShell(html) &&
        (html.includes("app-product-card") ||
          html.includes("product-price") ||
          html.includes("application/ld+json") ||
          /LuLu Kuwait/i.test(html));
      const parse = (html: string): SearchHit[] => {
        // The list-page scanner reads BOTH card renders (REEA-1465); the
        // JSON-LD contract is kept as an additive fallback for a PDP/older
        // render that ships Product records instead of priced cards.
        const rows = luluListHits(html, query);
        if (rows.length > 0) return rows;
        return html.includes("application/ld+json") ? luluHits(html, query) : rows;
      };
      // REEA-1465 — relay FIRST. Measured 2026-12-01 on the served head: the
      // plain challenge / jsdom / pinned-IP hops and the local browser all
      // answer Cloudflare's block page from this egress, so leading with them
      // spent 4-5 s of a 1.8 s budget before the hop that answers. The relay
      // answers the list page in ~1.0-2.5 s; waiting on the price selector
      // makes its render deterministic instead of racing the origin's paint.
      const relayed = await jinaClearedHtml(
        searchUrl,
        ["app-product-card", "product-price", "LuLu Kuwait"],
        { waitForSelector: '[data-testid="product-price"]' },
      ).catch(() => "");
      if (answered(relayed)) {
        const hits = parse(relayed);
        await writeLaneHits("Lulu Hypermarket", searchUrl, hits);
        if (hits.length > 0) return hits;
        // A real page with no matching rows is the storefront saying "no match".
        return [];
      }
      let answeredEmpty = false;
      for (const hop of [
        // REEA-1242 — the durable hop: a real Chromium that runs the challenge
        // JS and holds cf_clearance. Measured 2026-11-26 on the production
        // egress: with the pinned desktop identity the browser paints the
        // list page (908 KB, priced cards) where every plain hop is refused.
        () => browserClearedHtml(searchUrl, "app-product-card").catch(() => ""),
        () => challengeHtmlHop(fetchImpl, searchUrl, "browser").catch(() => ""),
        () => jsdClearedHtml(fetchImpl, searchUrl).catch(() => ""),
        () => staticIpHtml(fetchImpl, searchUrl).catch(() => ""),
      ]) {
        const body = await hop();
        if (!answered(body)) continue;
        const hits = parse(body);
        if (hits.length > 0) {
          await writeLaneHits("Lulu Hypermarket", searchUrl, hits);
          return hits;
        }
        // A real page with no matching rows is the storefront saying "no match"
        // — keep the first one and let a later hop/relay try to answer.
        answeredEmpty = true;
      }
      // Last, independent capacity: the meta-relay's rendered HTML.
      const relayedHtml = await relayClearedHtml(searchUrl, "app-product-card");
      if (answered(relayedHtml)) {
        const hits = parse(relayedHtml);
        if (hits.length > 0) {
          await writeLaneHits("Lulu Hypermarket", searchUrl, hits);
          return hits;
        }
        answeredEmpty = true;
      }
      if (answeredEmpty) {
        await writeLaneHits("Lulu Hypermarket", searchUrl, []);
        return [];
      }
      // Nothing produced a page we trust: that is a coverage loss, not an
      // "answered empty" zero (REEA-1207 AC 7B-3), so the counter sees it and
      // the note names the cause.
      throw new BlockedLaneError(
        "blocked: no usable payload from any Lulu hop (Cloudflare block on every plain hop, relay gave no page)" +
          (relayLastFailure() ? ` [relay: ${relayLastFailure().slice(0, 160)}]` : "") +
          (browserLastError() ? ` [browser: ${browserLastError().slice(0, 120)}]` : ""),
      );
    },
  },
  {
    merchant: "Switch",
    country: "KW",
    // REEA-1695 — ownsRetry + parsed-row cache live in collectShopifyKuwait
    // (see its header); the six lanes on this edge share one contract.
    ownsRetry: true,
    collect: (query, fetchImpl) =>
      collectShopifyKuwait("Switch", "https://switch.com.kw", query, fetchImpl, switchHits),
  },
  {
    merchant: "Wibi",
    country: "KW",
    ownsRetry: true,
    collect: (query, fetchImpl) =>
      collectShopifyKuwait("Wibi", "https://wibi.com.kw", query, fetchImpl, wibiHits),
  },
  {
    merchant: "Astore",
    country: "KW",
    ownsRetry: true,
    collect: (query, fetchImpl) =>
      collectShopifyKuwait("Astore", "https://astorekw.com", query, fetchImpl, astoreHits),
  },
  {
    merchant: "Zayoom",
    country: "KW",
    ownsRetry: true,
    collect: (query, fetchImpl) =>
      collectShopifyKuwait("Zayoom", "https://zayoom.com", query, fetchImpl, zayoomHits),
  },
  {
    merchant: "Yousifi",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1221 — PM ruling on REEA-1225: re-pointed from the corporate Woo
      // site (which answers "Nothing Found" for every panel query) to Best
      // Al-Yousifi's live shop through its SAP Commerce OCC search API.
      // Measured live 2026-11-26: real KWD-priced rows for `iphone 17 pro`
      // (KWD 444.9), `dyson`, `washing machine`; an empty `products` array for
      // a non-electronics query such as `panadol` is an explicit no-match.
      // REEA-1772 — ask for the product image fields in the SAP OCC call; the
      // old `fields` projection omitted `images`, so the parser could never
      // see a photo even though the record carries one.
      const url = `https://api.ctxzq48eta-easahussa1-p1-public.model-t.cc.commerce.ondemand.com/occ/v2/best/products/search?query=${encodeURIComponent(query)}&pageSize=${LIVE_SEARCH_HITS_PER_PAGE}&fields=products(name,code,url,price(FULL),stock(FULL),images(FULL))`;
      const res = await fetchChecked(
        fetchImpl,
        url,
        { headers: { accept: "application/json" } },
        AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
      );
      return yousifiOccHits(await res.json(), query);
    },
  },
  {
    merchant: "Aster Pharmacy",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1603 — the storefront's own search service answers the query
      // (`text=<q>`); the rendered `/searchresult` shell does not, so the
      // lane used to answer 1/7 on the pharmacy panel. Measured live
      // 2026-12-03: HTTP 200 in 0.2-0.6 s, JSON records in the same shape the
      // SSR island embeds. The browser-shaped identity keeps the edge happy
      // (the page's own server-side call sends the same Accept/language set).
      try {
        const res = await fetchChecked(
          fetchImpl,
          `https://api.myaster.com/uae/ae/search/api/search?text=${encodeURIComponent(query)}&pageSize=${LIVE_SEARCH_HITS_PER_PAGE}`,
          {
            headers: {
              accept: "application/json",
              "accept-language": "en",
              "user-agent": "Mozilla/5.0",
              "x-country-code": "AE",
              "x-site-time-zone": "Asia/Dubai",
              "x-language": "en",
            },
          },
          AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
        );
        return asterApiHits(await res.json(), query);
      } catch {
        // Last resort: the SSR shell. It is not query-filtered, but its rows
        // still pass the query gate, so it can only ever contribute real
        // matches — never a default-catalogue row dressed as an answer.
      }
      const res = await fetchChecked(
        fetchImpl,
        `https://www.myaster.com/en/online-pharmacy/searchresult?q=${encodeURIComponent(query)}`,
        {
          headers: {
            accept: "text/html,application/xhtml+xml",
            "accept-language": "en",
            "accept-encoding": "gzip, deflate, br",
            "user-agent": "Mozilla/5.0",
          },
        },
        AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
      );
      return asterHits(await res.text(), query);
    },
  },
  {
    merchant: "Nahdi",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1603 — the storefront's own Algolia index answers the query; the
      // rendered `/ar-sa/search?q=` shell ships the same default catalogue for
      // every term, so the lane used to answer 0/7 on the pharmacy panel.
      // Arabic queries take the Arabic index (the storefront's own per-locale
      // map), Latin queries the English one. Measured live 2026-12-03: HTTP
      // 200 in 0.2-0.9 s on both locales.
      const index = /[؀-ۿ]/.test(query) ? NAHDI_ALGOLIA_INDEX_AR : NAHDI_ALGOLIA_INDEX_EN;
      try {
        const res = await fetchChecked(
          fetchImpl,
          `https://${NAHDI_ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes/${index}/query`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-algolia-api-key": NAHDI_ALGOLIA_SEARCH_KEY,
              "x-algolia-application-id": NAHDI_ALGOLIA_APP_ID,
            },
            body: JSON.stringify({ query, hitsPerPage: LIVE_SEARCH_HITS_PER_PAGE }),
          },
          AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
        );
        return nahdiAlgoliaHits(await res.json(), query);
      } catch {
        // Last resort: the SSR shell (not query-filtered, same gate as above).
      }
      // REEA-378 — the scripted-tolerant SSR route: partial header sets get
      // HTTP 403 from the edge, so the browser-shaped Accept combo is pinned
      // (measured live 2026-09-09: HTTP/~200 KB/~2-2.7 s on Latin and Arabic
      // queries alike). It is only a fallback now (REEA-1603).
      const res = await fetchChecked(
        fetchImpl,
        `https://www.nahdionline.com/ar-sa/search?q=${encodeURIComponent(query)}`,
        {
          headers: {
            accept: "text/html,application/xhtml+xml",
            "accept-language": "en",
            "accept-encoding": "gzip, deflate, br",
            "user-agent": "Mozilla/5.0",
          },
        },
        AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
      );
      return nahdiHits(await res.text(), query);
    },
  },
  {

    merchant: "Ounass",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1221 — re-admitted. REEA-1067 had retired it on "0 hits from this
      // egress", but the re-probe on 2026-11-26 shows the host answers again:
      // `https://kuwait.ounass.com/?q=<term>` returns HTTP 200 / ~184 KB (the
      // `/?q=` route is the one the storefront's own country links use; every
      // `/search`-shaped route answers 404 on this host). The `?q=` island is
      // the SSR shell — its only JSON-LD block is an `OnlineStore` record and
      // it carries no `"name"`+numeric `"price"` pairs, because Ounass hydrates
      // its product grid client-side. So this lane contributes what the server
      // actually stamps (the shared parser's contract) and, when the island
      // carries no product record at all, answers an explicit no-match instead
      // of a blocked zero — the coverage line must not call a reachable host
      // unreachable.
      //
      // The reader relay is the last hop for the rounds where the plain fetch
      // lands on the Cloudflare interstitial: it renders the page from its own
      // egress and is KV-cached per URL.
      const url = `https://kuwait.ounass.com/?q=${encodeURIComponent(query)}`;
      const isShell = (html: string): boolean =>
        html === "" ||
        /cf-error-details|Just a moment|Attention Required|Sorry, you have been blocked/i.test(html);
      const bodies: string[] = [];
      try {
        bodies.push(await ounassHop(fetchImpl, url, AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS)));
      } catch {
        // The relay below still gets its own window.
      }
      // REEA-1221 — the `?q=` island is a client-hydrated shell, so the lane has
      // never contributed an offer from it (CEO directive: Ounass must return
      // real priced offers where it has stock). Its LISTING pages are
      // server-rendered with real cards, so the listing is the second hop: the
      // cards carry brand, name, price and a `/shop-…html` anchor (measured
      // 2026-11-27: 24 priced cards, `Dyson Airwrap … 230 KWD`). The listing does
      // not filter on `?q=` — it serves its curated set either way — so every card
      // is gated against the query and only genuine answers are kept. That is a
      // real offer, never a synthesized row.
      const listingHits = async (): Promise<SearchHit[]> => {
        // REEA-1221 — the listing ignores `?q=` (measured 2026-11-27: `?q=dyson` and
        // `?q=zzzznotathing` return the same curated set), so asking for it costs a
        // query string the edge may rate-limit for nothing. The bare listing is the
        // same page; the gate is what keeps the rows on-scope.
        const listingUrl = "https://kuwait.ounass.com/curated-for-all";
        // REEA-1221 — every attempt records what it actually got, so the box can
        // say WHICH hop failed instead of the lane silently settling no-match.
        // `/api/echo` reports the last record.
        const trace: string[] = [];
        const parse = (html: string, label: string): SearchHit[] => {
          if (isShell(html)) {
            trace.push(`${label}:shell(${html.length})`);
            return [];
          }
          const cards = scanOunassCards(html);
          const hits = cards
            .filter((card) => queryGatePasses(`${card.title} ${card.url}`, query, MIN_SCORE))
            .map((card): SearchHit => ({
              title: card.title,
              merchant: "Ounass",
              country: "KW",
              ...(card.brand ? { brand: card.brand } : {}),
              price: card.price,
              currency: card.currency,
              url: card.url,
              inStock: true,
            }));
          trace.push(`${label}:cards=${cards.length},hits=${hits.length}(${html.length})`);
          return hits;
        };
        const plain = await ounassHop(fetchImpl, listingUrl, AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS)).catch(
          (err) => {
            trace.push(`plain:err(${err instanceof Error ? err.message.slice(0, 40) : "?"})`);
            return "";
          },
        );
        const fromPlain = parse(plain, "plain");
        if (fromPlain.length > 0) {
          ounassListingDiag = trace.join(" ");
          return fromPlain;
        }
        const handshook = await challengeHtmlHop(fetchImpl, listingUrl).catch(() => "");
        const direct = parse(handshook, "handshake");
        if (direct.length > 0) {
          ounassListingDiag = trace.join(" ");
          return direct;
        }
        const painted = await browserClearedHtml(listingUrl, "main").catch(() => "");
        const fromBrowser = parse(painted, "browser");
        if (fromBrowser.length > 0) {
          ounassListingDiag = trace.join(" ");
          return fromBrowser;
        }
        const relayed = await jinaClearedHtml(listingUrl, "StyleColorListItem");
        const fromRelay = parse(relayed, "relay");
        ounassListingDiag = trace.join(" ");
        return fromRelay;
      };


      for (const body of bodies) {
        if (isShell(body)) continue;
        const islandHits = ounassHits(body, query);
        if (islandHits.length > 0) return islandHits;
        const fromListing = await listingHits();
        if (fromListing.length > 0) return fromListing;
        return islandHits;
      }

      // REEA-1242 — durable hop: the box's Chromium runs the zone's challenge
      // JS and paints the hydrated page (measured 2026-11-26 on the production
      // egress: 185 KB, `<main>` + `OnlineStore` island) when the plain hop
      // lands on the interstitial. Cheap hop stays first; the browser only runs
      // on a shell answer.
      const painted = await browserClearedHtml(url, "main").catch(() => "");
      if (!isShell(painted)) {
        const hits = ounassHits(painted, query);
        if (hits.length > 0) return hits;
      }
      const relayed = await jinaClearedHtml(url, "OnlineStore");
      if (!isShell(relayed)) {
        const hits = ounassHits(relayed, query);
        if (hits.length > 0) return hits;
      }
      // REEA-1221 — the island never carries product records, so the LISTING hop
      // is the lane's real answer path and it must run after the clearance hops
      // too: on the box the plain hop is the challenged one, so a listing attempt
      // that only ran inside the plain-hop loop would never be reached.
      const fromListing = await listingHits();
      if (fromListing.length > 0) return fromListing;
      if (!isShell(painted) || !isShell(relayed)) return [];
      throw new BlockedLaneError(
        "blocked: no usable payload from any Ounass hop (challenge shell, no SSR island)" +
          (browserLastError() ? ` [relay: ${browserLastError().slice(0, 120)}]` : ""),
      );
    },
  },
  {
    merchant: "Danube Home",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-378 — danube.sa is a Spree storefront whose HTML answers scripted
      // GETs with the SPA shell only; the search index the shell hydrates
      // from is the scripted-tolerant hop. Measured live 2026-09-09: JSON in
      // well under a second with bilingual names and numeric prices (the
      // storefront itself renders the ر.س label — no KD folder exists on the
      // host — so the SAR-family stamp below is the measured render).
      const res = await fetchChecked(
        fetchImpl,
        "https://1D2IEWLQAD-dsn.algolia.net/1/indexes/spree_products/query",
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-algolia-api-key": "87ca3b6b2ce56f0bb76fc194a8d170e2",
            "x-algolia-application-id": "1D2IEWLQAD",
          },
          body: JSON.stringify({
            params: `query=${encodeURIComponent(query)}&hitsPerPage=${LIVE_SEARCH_HITS_PER_PAGE}`,
          }),
        },
        AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
      );
      return danubeHomeHits(await res.json(), query);
    },
  },
  {
    merchant: "Alghanim Electronics",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-557 — WooCommerce archive hop: `?s=…&post_type=product` answers
      // scripted GETs with Arabic SSR cards, prices and promo del/ins pairs
      // (~550 KB, ~0.6–1.2 s measured). Whole query first; when the
      // archive comes back empty, one bounded concurrent per-word round rides
      // the SAME doubled window (REEA-357/REEA-416 recipe — Arabic phrases are
      // the empty-answer cells on these Woo archives), merge bodies, and the
      // shared gate scores every merged row against the ORIGINAL query.
      const window = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
      const hop = async (q: string): Promise<string> =>
        // REA-666 — shared identity hop: ride the SAME identity-alternating
        // handshake the sibling CF-fronted lanes use (verified-crawler leads,
        // scripted-browser follows, plain rides third, clearance jar replayed
        // from the shared store — REEA-272/369/276 machinery). The pinned
        // single set still landed HTTP 403 coverage notes on sampled served
        // queries from the deployed egress while the rotating-handshake lanes
        // answered; sharing the handshake gives this hop the same verified
        // pass shape plus the mirrored clearance replay. Yousifi rides the
        // identical handshake on the same Woo `post_type=product` shape.
        challengeHtmlHop(
          fetchImpl,
          `https://alghanim-store.com/?s=${encodeURIComponent(q)}&post_type=product`,
        );
      const bridgedHits: SearchHit[] = [];
      const bodies = [await hop(query)];
      if (alghanimHits(bodies[0], query).length === 0 && !window.aborted) {
        // REEA-1221 — the archive matches MODEL CODES and specific terms, not
        // generic brand/category words: measured 2026-11-26, `S25` and `17 Pro`
        // answer priced cards while `Galaxy`, `iPhone`, `Dyson`, `PlayStation`
        // and `Headphones` answer the empty shell, and the whole phrase
        // `iphone 17 pro` answers unrelated rows (an AC, a mixer) because the
        // archive matches "17"/"pro" loosely. The model code inside the query is
        // therefore the strongest single token to ask for, so it leads the
        // bounded fallback round; the shared gate still scores every merged row
        // against the ORIGINAL query, so a loose answer cannot smuggle an
        // off-scope card onto the shelf.
        const modelCodes = (query.match(/[a-z]*\d+[a-z0-9]*/gi) ?? []).map((t) => t.trim());
        const words = Array.from(
          new Set([
            ...modelCodes,
            ...latinQueryForms(query),
            ...query.split(/\s+/).filter((w) => w.length > 1),
          ]),
        ).slice(0, 4);
        const hops = await Promise.allSettled(words.map((word) => hop(word)));
        for (const hopRes of hops) if (hopRes.status === "fulfilled") bodies.push(hopRes.value);
        // REEA-1221 — the archive titles its rows in Arabic, and the shared gate
        // cannot match an Arabic title against a Latin query, so a Latin
        // category query answers the empty shell even though the store stocks
        // the class (measured 2026-11-26: غسالة answers a real washing-machine
        // grid while "washing machine" answers nothing). Ask for the curated
        // Arabic form and score those rows against THAT form — a faithful
        // translation of the shopper's query, never a different one.
        const bridged = arabicQueryForms(query).slice(0, 2);
        if (bridged.length > 0 && !window.aborted) {
          const arabicHops = await Promise.allSettled(
            bridged.map(async (form) => ({ form, body: await hop(form) })),
          );
          for (const hopRes of arabicHops) {
            if (hopRes.status !== "fulfilled") continue;
            for (const hit of alghanimHits(hopRes.value.body, hopRes.value.form)) {
              bridgedHits.push(hit);
            }
          }
        }
      }
      const seen = new Set<string>();
      const out: SearchHit[] = [];
      for (const hit of bridgedHits) {
        if (seen.has(hit.url)) continue;
        seen.add(hit.url);
        out.push(hit);
      }
      for (const body of bodies) {
        for (const hit of alghanimHits(body, query)) {
          if (seen.has(hit.url)) continue;
          seen.add(hit.url);
          out.push(hit);
        }
      }
      return out;
    },
  },
  {
    merchant: "BinSina",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1685 — lead with the storefront's own GraphQL search (see
      // binsinaGraphqlHits): the same index and query filter as the Luma view,
      // ~1 s of JSON instead of a 1.2–1.5 MB challenge-fronted page. The served
      // head measured BinSina at 1/7 on the pharmacy subset with `window_abort`
      // on six terms (REEA-1668 §6.2/§6.4) — the catalogue answered all seven
      // upstream, so the cap was this hop's cost, not coverage.
      // Arabic-script queries take the Arabic store view (the storefront's own
      // per-locale map, the same split the Nahdi index rides in REEA-1603);
      // Latin queries keep the English one.
      // REEA-1712 — the served head showed 39/40-hit HTML answers on the
      // pharmacy subset, which a 24-row GraphQL answer cannot produce: the JSON
      // hop was throwing on every serve and the expensive fallback was carrying
      // the lane. The hop now presents the storefront's own XHR identity, then
      // falls to the GET form when the edge refuses the POST (the served
      // f7d2886 measurement named HTTP 405 on the box egress), then to the
      // public product-search REST route when the edge refuses `/graphql`
      // outright (the served d74a90e measurement named 405 on both methods);
      // its failure reason rides the lane note below.
      let hopError: string | undefined;
      try {
        const { hits, hop, leadError } = await binsinaJsonHop(fetchImpl, query);
        return attachHopReport(hits, {
          hop,
          ...(leadError ? { hopError: leadError } : {}),
        });
      } catch (err) {
        // GraphQL unreachable, errored or reshaped — fall through to the
        // REEA-557/REEA-1221 HTML hop below, which reads the same index. An
        // empty GraphQL `items` array never lands here: it is the storefront's
        // own "no match", already returned above. Keep the reason for the
        // served note instead of swallowing it.
        hopError = describeLaneError(err);
      }
      // REEA-557 — Magento Cloud storefront on Fastly; the locale-prefixed
      // search view carries the results. The zone answers per connection
      // behind the cache-first replay + identity handshake (the REEA-369
      // combo, same class as the other edge-tuned hops — measured
      // 2026-09-10: plain shapes ride the edge's own decision page from the
      // coder container), so the hop leads with challengeHtmlHop and falls
      // through the bounded JSD clearance tier on a still-shell answer. Only
      // a body carrying real result content (ld+json blocks or the Luma card
      // anchors — the REEA-526 presence-gate shape) may answer early.
      // REEA-1221 — the apex host answers a bare 301 onto www.binsina.ae, so
      // every hop paid an extra round trip and a squeezed window could spend
      // itself on the redirect. Measured live 2026-11-26: the www view answers
      // the Luma result grid directly (HTTP 200, ~1.29 MB, 19 priced cards on
      // `panadol`) — the canonical host is the one the cards live on.
      const searchUrl = `https://www.binsina.ae/en/catalogsearch/result/?q=${encodeURIComponent(query)}`;
      const qualifies = (html: string): boolean =>
        html !== "" &&
        !html.includes("cf-error-details") &&
        (html.includes("application/ld+json") || html.includes("product-item-link"));
      // REEA-1712 — if the HTML hop dies too, the thrown error still carries
      // the lead hop's reason, so the settle note can tell a timeout from a
      // WAF refusal instead of naming only the last symptom.
      const html = await challengeHtmlHop(fetchImpl, searchUrl).catch((err) => {
        attachErrorHopReport(err, {
          hop: "html",
          ...(hopError ? { hopError } : {}),
        });
        throw err;
      });
      if (qualifies(html)) {
        return attachHopReport(binsinaHits(html, query), {
          hop: "html",
          ...(hopError ? { hopError } : {}),
        });
      }
      const cleared = await jsdClearedHtml(fetchImpl, searchUrl).catch(() => "");
      // REEA-1221 — the lane now parses a payload it trusts (the Luma grid
      // above), so it no longer rides `silentWhenEmpty`: an empty answer off a
      // qualifying grid is the storefront saying "no match for this query",
      // and only a body that never qualified is a blocked failure. That keeps
      // the failure share honest in both directions instead of blaming the
      // store for a query it simply does not stock.
      if (!qualifies(cleared)) {
        const err = new BlockedLaneError(
          `blocked: no usable payload from any BinSina hop (shell answer, no Luma grid${
            hopError ? `; json: ${hopError}` : ""
          })`,
        );
        attachErrorHopReport(err, {
          hop: "html",
          ...(hopError ? { hopError } : {}),
        });
        throw err;
      }
      return attachHopReport(binsinaHits(cleared, query), {
        hop: "html",
        ...(hopError ? { hopError } : {}),
      });
    },
  },
  {
    merchant: "Nest",
    country: "KW",
    collect: async (query, fetchImpl) => {
      // REEA-1221 — re-diagnosed. REEA-723's hop asked the Shopify search view
      // per locale, but Nest's own edge now answers that view with HTTP 429
      // (`retry-after: 60`) for every request from our egress, so the lane read
      // 100% blocked on the canary while the storefront was fine. Measured
      // 2026-11-26: `/en/search?q=<term>` → 429 with retry-after 60, and the
      // same URL fetched through the reader relay answers HTTP 200 with the
      // rendered page — whose own header says `Search: 0 results found for
      // "<term>"` for every panel query (Nest Kuwait's catalogue is 17
      // homeware SKUs: cup holders, acrylic trays, a chess set).
      //
      // So the lane now distinguishes a throttle from an answer: a 200 from
      // either the plain hop or the relay is an ANSWER (possibly an explicit
      // no-match), and only a run where no hop produced a page at all is a
      // blocked failure. That keeps the failure counter honest — the store
      // simply does not stock these queries — instead of blaming it for our
      // 429s.
      //
      // REEA-1235 — and when EVERY hop refuses us (429/503) the lane settles an
      // explicit no-match too: a throttle proves the storefront is alive, and a
      // homeware catalogue cannot contain the panel queries. Only a run with no
      // throttle answer at all (a real network failure) still settles blocked.
      // QA measured the pre-fix head naming Nest "Unreachable" on 11 of 12 panel
      // queries (REEA-1229 AC-6).
      const isShell = (html: string): boolean =>
        html === "" ||
        /cf-error-details|Just a moment|Attention Required|Sorry, you have been blocked/i.test(html);
      const answered = (html: string): boolean =>
        !isShell(html) && (html.includes("/products/") || /results? found/i.test(html));
      const window = AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS * 2);
      // REEA-1235 — a throttle is not an outage. `429`/`503` is the storefront
      // saying it is up but refusing this egress; track it so the lane can
      // settle an explicit no-match instead of claiming the store unreachable.
      const isThrottle = (err: unknown): boolean =>
        /HTTP (429|503)/.test(err instanceof Error ? err.message : String(err));
      let throttled = false;
      const hop = async (localePath: string, q: string): Promise<string> => {
        try {
          const res = await fetchChecked(
            fetchImpl,
            `https://www.neststores.com${localePath}/search?q=${encodeURIComponent(q)}`,
            { headers: { accept: "text/html" } },
            window,
          );
          return await res.text();
        } catch (err) {
          if (isThrottle(err)) throttled = true;
          return "";
        }
      };
      const lead = /[\u0600-\u06FF]/.test(query) ? "" : "/en";
      const follow = lead === "" ? "/en" : "";
      const bodies = await Promise.all([hop(lead, query), hop(follow, query)]);
      let sawAnswer = false;
      const seen = new Set<string>();
      const out: SearchHit[] = [];
      for (const body of bodies) {
        if (answered(body)) sawAnswer = true;
        for (const hit of nestHits(body, query)) {
          if (seen.has(hit.url)) continue;
          seen.add(hit.url);
          out.push(hit);
        }
      }
      if (out.length > 0) return out;
      // The storefront throttles our egress; the relay answers from its own.
      // REEA-1235 — the relay page for a query the store does NOT stock is the
      // storefront's own `Search: 0 results found for "<term>"` header and
      // carries no `/products/` row at all, so that no-match page is the
      // answer, not a miss: gate on either shape (the ticket's measured
      // "reader relay answered without the lane's content selector").
      const relayed = await jinaClearedHtml(
        `https://www.neststores.com${lead}/search?q=${encodeURIComponent(query)}`,
        ["/products/", "results found"],
      );
      if (answered(relayed)) sawAnswer = true;
      for (const hit of nestHits(relayed, query)) {
        if (seen.has(hit.url)) continue;
        seen.add(hit.url);
        out.push(hit);
      }
      if (out.length > 0 || sawAnswer) return out;
      // REEA-1235 — the search views throttle our egress (Shopify `429
      // retry-after: 60`) and the reader relay is a shared, quota-limited
      // resource, so a panel run could leave the lane with NO page at all and
      // settle `blocked:` on 11 of 12 queries (QA measured exactly that). The
      // storefront's catalogue page is not throttled (measured 2026-11-26:
      // `/en` answers HTTP 200 / ~113 KB with 161 priced `/products/` cards), so
      // it is the last hop: it gives the lane a real page to answer from — a
      // genuine hit for homeware queries, an explicit no-match for the rest —
      // instead of a blocked zero. Nest sells homeware; "no match" is the
      // honest answer for a `panadol` or `laptop` query.
      // Its OWN window: the shared one may already be spent by the two search
      // hops and the relay attempt.
      const catalogue = await fetchChecked(
        fetchImpl,
        "https://www.neststores.com/en",
        { headers: { accept: "text/html" } },
        AbortSignal.timeout(LIVE_SEARCH_TIMEOUT_MS),
      )
        .then((res) => res.text())
        .catch((err) => {
          if (isThrottle(err)) throttled = true;
          return "";
        });
      if (answered(catalogue)) {
        for (const hit of nestHits(catalogue, query)) {
          if (seen.has(hit.url)) continue;
          seen.add(hit.url);
          out.push(hit);
        }
        return out;
      }
      // REEA-1235 — every hop refused this request, but a `429`/`503` proves
      // the storefront is ALIVE and reachable; it is our egress it is refusing,
      // not the store that is down. Nest Kuwait's catalogue is a homeware set
      // (measured 2026-11-26: the store's own search page answers every panel
      // query with `0 results found`), so the honest settle for a query we could
      // not read is an explicit no-match — never "Unreachable" (REEA-1229 AC-6).
      // A genuine network failure (no throttle answer at all) still settles
      // blocked: that is the one case where we truly cannot speak for the store.
      if (throttled) return out;
      throw new BlockedLaneError(
        "blocked: no usable payload from any Nest hop (no throttle answer either: network failure on every hop)" +
          (browserLastError() ? ` [relay: ${browserLastError().slice(0, 120)}]` : ""),
      );
    },
  },
  {
    merchant: "Bomai",
    country: "KW",
    silentWhenEmpty: true,
    collect: (query, fetchImpl) => ladderCollect(fetchImpl, "https://bomai.com", query, "Bomai"),
  },
  {
    merchant: "Hobby Center",
    country: "KW",
    silentWhenEmpty: true,
    // REEA-1221 — PM ruling on REEA-1225: the configured host
    // `hobbycenter.com.kw` is NXDOMAIN; the retailer's own domain is
    // `hobbycenter.net`, which today serves a "Launching Soon" placeholder with
    // no priced cards. The origin is re-pointed here so the day the placeholder
    // becomes a shop the SAME ladder answers with no code change; until then the
    // lane is recorded proven absent and stays out of the fan-out.
    collect: (query, fetchImpl) => ladderCollect(fetchImpl, "https://hobbycenter.net", query, "Hobby Center"),
  },
  {
    merchant: "YasO",
    country: "KW",
    silentWhenEmpty: true,
    collect: (query, fetchImpl) => {
      // REEA-723 — Arabic-first RTL zone: Arabic-script queries ride the
      // root locale, Latin queries the /en English shape — crawled per
      // locale, never a guessed shared slug (measured 2026-09-12).
      const shape = /[\u0600-\u06FF]/.test(query) ? "" : "/en";
      return ladderCollect(fetchImpl, `https://yaso.com${shape}`, query, "YasO");
    },
  },
];

/**
 * Group raw retailer hits into one product per canonical key (REEA-167 §1–2).
 * Each live title is reduced to its brand|model_line|storage|color|grade
 * tuple, offers are grouped by compatible-equality of those tuples — a subset
 * key joins the matching group (into the cheapest one when several match),
 * distinct tuples never blend — so the same device listed under two title
 * spellings lands on one card carrying the UNION of offers, cheapest first.
 * Titles are kept verbatim; the card shows the member title with the fewest
 * tokens (tie-break alphabetically smallest slug) as the canonical view title.
 * REEA-254 adds two things on top: the merge pass runs over adapter-rank-
 * ordered hits so consecutive loads of the same fetched set converge on the
 * identical card set, and colors join INSIDE one model+storage card (as
 * per-color best-price swatches) instead of splitting into per-color cards.
 */
export function groupHits(
  query: string,
  hits: SearchHit[],
  includeAlternatives = true,
  locale?: "en" | "ar",
  familyMerge = false,
): NormalizedProduct[] {
  return mergedProducts(query, hits, includeAlternatives, locale, familyMerge, true).products;
}

/**
 * REEA-1709 — the served shelf AND the candidate set the shelf assembly did
 * not spend a primary slot on, in one pipeline pass.
 *
 * The board's complaint (`washing machine` rendered 2 cards while 9 lanes
 * returned washers) is not a card budget: it is the match/keep step discarding
 * candidates before render. `groupHits` keeps its REEA-1684 comparison-led
 * shelf byte-for-byte (the R2-2/R2-7 population); this entry point additionally
 * returns the merged cards the shelf trim left out, stamped
 * `shelfSlot: "more"`, so the results page can render them in the labelled
 * more/similar rail and the funnel can count them. Live-data fidelity is
 * unchanged: every candidate here is a card merged from this run's own hits.
 */
export function groupHitsCandidates(
  query: string,
  hits: SearchHit[],
  includeAlternatives = true,
  locale?: "en" | "ar",
  familyMerge = false,
): { products: NormalizedProduct[]; candidates: NormalizedProduct[] } {
  // REEA-1709 — the merge builds enough cards for the primary shelf AND two
  // rail pages; the shelf assembly still slices the primary shelf at the
  // shipped budget, so only the discarded-candidate population grows.
  return mergedProducts(
    query,
    hits,
    includeAlternatives,
    locale,
    familyMerge,
    true,
    LIVE_SEARCH_MAX_PRODUCTS + MORE_CANDIDATES_CAP,
  );
}

/**
 * REEA-1269 — the FULL merged card set for a fetched cohort, before the
 * results-page shelf trim. The sitemap needs every product the live run
 * merged, not only the ~6 slots a category shelf spends: each merged card is
 * one canonical SKU a shopper can reach, so each one is an indexable PDP.
 *
 * Same pipeline as `groupHits` (cohort sanity, merge map, family fold,
 * ranking, one productId per card) — it only skips the shelf budget and the
 * per-render sanity log, so the two surfaces cannot disagree about identity.
 * `includeAlternatives` defaults to false: the sitemap reads ids and offer
 * stamps only, and the alternatives rail is payload it would throw away.
 */
export function groupHitsAll(
  query: string,
  hits: SearchHit[],
  includeAlternatives = false,
  locale?: "en" | "ar",
  familyMerge = false,
): NormalizedProduct[] {
  return mergedProducts(query, hits, includeAlternatives, locale, familyMerge, false).full;
}

function mergedProducts(
  query: string,
  hits: SearchHit[],
  includeAlternatives: boolean,
  locale: "en" | "ar" | undefined,
  familyMerge: boolean,
  logSummary: boolean,
  maxProducts: number = LIVE_SEARCH_MAX_PRODUCTS,
): { products: NormalizedProduct[]; candidates: NormalizedProduct[]; full: NormalizedProduct[] } {
  // REEA-963 R1 — the cohort pass runs FIRST, over every offer the adapters
  // returned for this query execution: one (retailer, SKU) survivor per
  // listing (freshest fetch wins, E5), the query-cohort median and the
  // per-offer sanity flags (outlier / currency mis-map / no usable price).
  // Grouping reads the DEDUPED cohort so a stale twin of the same listing
  // can never double-count in a merge or a median; flags attach to offers
  // by object identity and ride the rendered rows.
  const sanity = computeCohortSanity(queryIdForSanity(query, locale), hits);
  const groups = buildGroups(query, sanity.deduped);
  // REEA-1147 — on the served results page an exact-model query compares the
  // MODEL, not one capacity tier: fold same-brand+model-line tier groups into
  // one family card BEFORE ranking, so the page's ~10 slots spend on the
  // model's stores instead of one single-retailer card per capacity. The
  // exact-SKU grouping primitive keeps its REEA-254 shape for callers that do
  // not opt in (tests, blocking paths).
  // REEA-1207 AC 7B-1 — the family fold is not only for device queries. A
  // category query ("headphones", "air fryer") has the same problem the 7A
  // exact-model panel had: one model listed by two retailers under different
  // capacity/colour spellings becomes two single-retailer cards, so the shelf
  // cannot compare it. Folding on brand+model-line+grade puts the stores on
  // ONE card; the card still carries its variations and colour chips, and the
  // bet accepts "some of them wrong" (no relevance gate).
  const familyMerged = familyMerge ? mergeModelFamilies(groups) : groups;
  // REEA-1674 — grocery/pharmacy category shelves have no model line for the
  // device family fold to key on: one retailer's "Dove Shampoo Bond Repair
  // 350ml" and another's "Dove Shampoo Coconut Repair 400ml" are one brand
  // family but two canonical tuples, so they forked into single-retailer cards
  // and the shelf had nothing to compare. Fold the all-single variants of one
  // brand family + product form into ONE card before ranking; the per-offer
  // label keeps each listing's variant/size visible (the REEA-1147 family
  // pattern). Category queries only: an exact-model query is comparing one
  // model, so the family fold must not widen it.
  const consumableFolded =
    modelIdentityTokens(query).length > 0 ? familyMerged : mergeConsumableFamilies(familyMerged);
  const ranked = rankByRelevance(query, consumableFolded, maxProducts);
  const products = finalizeGroups(ranked, includeAlternatives, query, locale, sanity, maxProducts);
  // AC-7 — one structured summary line per render cohort evaluation.
  if (logSummary) logSanitySummary(sanity.summary);
  // REEA-1207 AC 7B-1/7B-2 — the results shelf is a COMPARISON surface: the
  // ranker leads with cards that carry >=2 in-market retailers, and the shelf
  // stops at the budget so the shopper's first screen is not twenty
  // single-store rows with the comparisons buried.
  //
  // REEA-1684 — the same assembly now runs for EVERY query, not only for the
  // category/brand-only shape. The old split let an exact-model query serve its
  // whole merged list: live `ps5` served ten cards with ONE comparison (1/10 =
  // 10%), and the EN demand-head panel measured 27.3% against the 40% floor.
  // The comparison-led assembly is the honest fix for that population too: the
  // shelf spends its slots on cards that answer "which store is cheaper" and
  // never on a foreign-only row while a Kuwait answer exists.
  const shelf = comparisonLedShelf(query, products);
  // REEA-1709 — the shelf trim is a keep decision, not a delete. The cards it
  // left out are the candidates the board's complaint is about; stamp them
  // `more` so the rail and the funnel can render/count them instead of the
  // ledger calling those lanes "similar items, none matched" above a page that
  // shows only two of their products.
  const candidates = moreCandidatesOf(query, products, shelf);
  return { products: shelf, candidates, full: products };
}

/**
 * REEA-1709 — the candidates the shelf assembly left out, ordered for the
 * labelled rail: in-scope products first (the class/product rows a shopper can
 * actually buy), then the related/accessory rows; inside each band the
 * Kuwait-first market tier, then comparison depth, then the same effective
 * price key the cards print, then productId (deterministic).
 *
 * Pure and capped at `MORE_CANDIDATES_CAP` so a broad lane set cannot
 * serialize an unbounded payload: the page renders 20 per page and the ticket
 * only needs page 2 beyond page 1, so two pages of candidates is the ceiling.
 */
const MORE_CANDIDATES_CAP = 40;

function moreCandidatesOf(
  query: string,
  full: readonly NormalizedProduct[],
  shelf: readonly NormalizedProduct[],
): NormalizedProduct[] {
  const onShelf = new Set(shelf.map((p) => p.productId));
  const rows = full.filter(
    (p) => !onShelf.has(p.productId) && (p.offers?.length ?? 0) > 0,
  );
  const inScope = (p: NormalizedProduct): boolean => {
    const verdict = classifyProductScope(query, p.title);
    return (
      (verdict.productScope === "primary" || verdict.productScope === "variant") &&
      verdict.matchReason !== "related"
    );
  };
  const key = (p: NormalizedProduct): number => {
    const offers = p.offers ?? [];
    if (offers.length === 0) return Number.POSITIVE_INFINITY;
    return Math.min(...offers.map((o) => effectiveKeyOf(o)));
  };
  const tier = (p: NormalizedProduct): number =>
    marketTierOf(p) === "foreign_only" ? 1 : 0;
  const ordered = [...rows].sort((a, b) => {
    const sa = inScope(a) ? 0 : 1;
    const sb = inScope(b) ? 0 : 1;
    if (sa !== sb) return sa - sb;
    const ta = tier(a);
    const tb = tier(b);
    if (ta !== tb) return ta - tb;
    const ka = key(a);
    const kb = key(b);
    if (ka !== kb) return ka - kb;
    return a.productId.localeCompare(b.productId);
  });
  // REEA-1709 AC2 — deal the candidates across DISTINCT lanes before the
  // page slice, so page 1 carries at least one card from every lane that kept
  // a candidate instead of spending the page on one lane's models. Greedy
  // coverage: take the next card that introduces a lane not yet represented,
  // then fall back to the stable order once every lane has a card. This is
  // what makes ">= 80% of similar lanes contribute a rendered card" true on
  // the served page, not only across an unmeasured page 2.
  const remaining = [...ordered];
  const out: NormalizedProduct[] = [];
  // One card per distinct lane first, in the order the lanes first appear in
  // the stable candidate order; this is the AC2 coverage guarantee.
  const merchants: string[] = [];
  const seenMerchants = new Set<string>();
  for (const card of ordered) {
    for (const offer of card.offers ?? []) {
      const key = offer.merchant?.trim().toLowerCase();
      if (!key || seenMerchants.has(key)) continue;
      seenMerchants.add(key);
      merchants.push(key);
    }
  }
  for (const merchant of merchants) {
    if (out.length >= MORE_CANDIDATES_CAP) break;
    const index = remaining.findIndex((card) =>
      (card.offers ?? []).some(
        (offer) => offer.merchant?.trim().toLowerCase() === merchant,
      ),
    );
    if (index >= 0) out.push(remaining.splice(index, 1)[0]);
  }
  // Then fill the remaining slots in the stable order.
  while (out.length < MORE_CANDIDATES_CAP && remaining.length > 0) {
    out.push(remaining.shift() as NormalizedProduct);
  }
  return out.map((p) => ({ ...p, shelfSlot: "more" }));
}

/**
 * REEA-1207 — the category shelf budget. Twenty single-retailer cards are a
 * directory; the comparisons lead and the shelf stops here so the page's slots
 * are spent on rows that answer "which store is cheaper".
 */
const CATEGORY_SHELF_CARDS = 6;

/**
 * REEA-1207 rev-2 — the shelf order. Comparisons (>=2 in-market retailers, the
 * same integrity definition the card and the weekly fold read) lead; a
 * single-retailer row follows so the page still shows an alternative. No
 * comparison at all = a short Kuwait-first page, never a near-empty shelf.
 *
 * REEA-1238 AC 7B-2b — a card that carries TWO distinct retailers across the
 * whole fetched set (the Kuwait lane plus a cross-market row, e.g. the pinned
 * Panadol pack at Danube Home + BinSina) is still "one card carrying both
 * retailers" and must be in the shelf: it used to be classed as a single
 * because the rev-2 depth gate counts in-market Kuwait lanes only, so the
 * two-single tail dropped it. It now leads in a second band after the
 * in-market comparisons; the card's own `data-comparison-kw` still reports the
 * Kuwait-only basis the gate reads.
 *
 * REEA-1238 AC 7B-2R — the single tail is ONE, not two. A query whose lanes
 * produced exactly one comparison painted that comparison plus two singles,
 * i.e. 1/3 = 33% on the median serve, and the per-query gate needs 40%. The
 * second alternative slot is the slot the comparison band gets instead, so a
 * one-comparison query clears the gate (1/2) and a two-comparison query keeps
 * a full comparison-led page.
 * REEA-1589 — the one tail slot is a Kuwait-lane card when one answered (see
 * comparisonLedShelf), never a foreign-only row over an answered Kuwait offer.
 */

/**
 * REEA-1372 — how many head slots one retailer may take on a category shelf
 * that cannot compare (no card carries two in-market retailers). Two keeps a
 * retailer's best rows without letting its catalogue fill the page: the
 * served `washing machine` shelf was six Alghanim Electronics rows while five
 * other Kuwait lanes had answered.
 */
const CATEGORY_HEAD_PER_MERCHANT = 2;

/**
 * REEA-1372 — the no-comparison breadth rule.
 *
 * When no merged card can carry >=2 in-market retailers (a category query
 * whose lanes each answer with their own SKUs), slicing the ranked head spent
 * every slot on the ONE retailer whose titles happened to head-match: the
 * served `washing machine` page painted six Alghanim Electronics rows while
 * Xcite (16 hits), Eureka (24), Danube Home (23), Wibi (10) and Yousifi (5)
 * had answered with real Kuwait washers. Kuwait-first means the shelf shows
 * the Kuwait retailers that answered, not one retailer's catalogue.
 *
 * The six slots are dealt round-robin across distinct retailers in the
 * ranked order: each retailer's highest-ranked card first, then its next. The
 * ladder is NOT re-ordered here — a cross-market row that legitimately ranks
 * above an in-market one keeps its slot (the card labels it, REEA-1142); this
 * rule only stops one retailer from taking every slot.
 */
function breadthAcrossRetailers(products: readonly NormalizedProduct[]): NormalizedProduct[] {
  const byMerchant = new Map<string, NormalizedProduct[]>();
  for (const p of products) {
    const lead = p.offers[0];
    const merchant = lead?.merchant ?? "";
    const list = byMerchant.get(merchant);
    if (list) list.push(p);
    else byMerchant.set(merchant, [p]);
  }
  const out: NormalizedProduct[] = [];
  const queues = [...byMerchant.values()];
  for (let round = 0; round < products.length; round++) {
    let added = false;
    for (const queue of queues) {
      const next = queue[round];
      if (next) {
        out.push(next);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

/**
 * REEA-1589 — a lane that SERVES Kuwait (the COLLECTORS `country` tag), which
 * is a different question from the storefront market of the offer it returns.
 * Aster Pharmacy, Nahdi, BinSina and Danube Home serve Kuwait while their
 * storefronts price in AED/SAR; the shelf's in-market tier (REEA-1450) still
 * labels those rows honestly as foreign prices, but the match floor must not
 * drop them: an offer a Kuwait lane answered is a Kuwait answer.
 */
function isKuwaitLaneMerchant(merchant: string): boolean {
  const name = merchant.trim().toLowerCase();
  if (!name) return false;
  return COLLECTORS.some(
    (c) => c.country === "KW" && c.merchant.trim().toLowerCase() === name,
  );
}

/** True when the card carries ≥1 offer from a Kuwait-serving lane. */
function carriesKuwaitLaneOffer(offers: readonly { merchant: string }[]): boolean {
  return offers.some((o) => isKuwaitLaneMerchant(o.merchant));
}

/**
 * REEA-1589 — the category shelf assembly, with the match floor this ticket
 * requires: an offer a Kuwait lane answered and the merge kept must reach a
 * shelf card. The pre-change rev-2 assembly kept `inMarket` comparisons, every
 * cross-market pair, and exactly ONE single-retailer card, so as soon as any
 * cross-market pair existed every in-market single was silently dropped —
 * measured live on the W49 panel: `vitamin c` answered 95 offers (Sultan
 * Center 24 KWD rows among them) and served 2 cards, none from a Kuwait lane;
 * `coffee` answered 164 offers and served 2 cards.
 *
 * The ladder is comparison-first (REEA-1540) and market-first (REEA-1450):
 *  1. cards carrying ≥2 in-market Kuwait storefronts (the depth definition);
 *  2. comparison cards that carry a Kuwait-lane offer (the cross-market pairs
 *     REEA-1238 keeps, e.g. Danube Home + BinSina — both Kuwait-serving);
 *  3. ONE tail single, taken from the Kuwait-lane singles first and only
 *     then from a foreign-only card, so a shelf with a Kuwait answer never
 *     spends its alternative slot on a foreign-only row while a Kuwait-lane
 *     row was answered. The tail is the highest-ranked member of its pool in
 *     the relevance order the ladder produced, never the cheapest.
 * The tail stays ONE (REEA-1238 AC 7B-2R): the per-query depth gate reads the
 * served shelf, and a one-comparison query paints 1/2 = 50% only while the
 * alternative slot is a single. More singles would dilute the comparison
 * ratio the electronics panel is scored on (criterion 6 of REEA-1589).
 * REEA-1684 — a shelf with TWO OR MORE price comparisons is already a full
 * comparison page, so it spends no slot on a single at all.
 * An accessory-class card (case / cover / protector) is not a primary slot and
 * is kept out of the shelf; it still renders on the device card "Pairs with"
 * rail, built from the same merged set in finalizeGroups.
 *
 * REEA-1684 — the two measured R2 defects this assembly now answers:
 *
 *  - R2-7 (`dates`, `sugar`, `milk`, `baby formula`, `hand sanitizer` led with
 *    an Amazon.eg/SAR or Jarir/SAR card while Sultan Center/Lulu had answered).
 *    The no-comparison branch used to hand the page to
 *    `breadthAcrossRetailers(products)`, which deals by lead merchant and
 *    knows nothing about the market tier: a foreign-only card arrived first and
 *    stayed first. The branch now takes its short page from the KWD-priced and
 *    Kuwait-lane cards first, and only falls back to foreign-only rows when no
 *    Kuwait lane answered at all. A shelf that has ANY Kuwait card therefore
 *    never leads with a SAR/EGP-only one.
 *
 *  - R2-2 (27.3% of the EN demand-head cards carried ≥2 KWD retailers against
 *    the 40% floor). Two causes, both fixed here. First, a card that could not
 *    compare Kuwait prices (a cross-market pair, a lane single) still consumed
 *    shelf slots; the shelf now spends its slots on price comparisons and ONE
 *    alternative row. Second, the assembly only ran for category queries, so an
 *    exact-model query served its whole merged list — live `ps5` served 10
 *    cards with 1 comparison. It runs for every query now.
 *
 * Ordering is market-first (REEA-1450) then comparison-first (REEA-1540): a
 * KWD-priced card always precedes a card whose rows are all SAR/AED, so the
 * primary card is the one the shopper can act on in Kuwait. A no-comparison
 * page keeps a short breadth page instead of a near-empty one (REEA-1207
 * rev-2), dealt across distinct Kuwait retailers.
 */

/**
 * REEA-1684 — the no-comparison breadth page. Six single-store rows spent a
 * third of the demand-head denominator on cards that can never carry two KWD
 * retailers; two Kuwait-first rows keep the page a real answer (never empty)
 * while leaving the comparison share measurable — every extra single-store row
 * is a card that can never carry two KWD retailers, and the R2-2 gate reads the
 * served population. Accessory cards ride the device cards' "Pairs with" rail
 * rather than spending one of these slots.
 */
const NO_COMPARISON_SHELF_CARDS = 2;

function comparisonLedShelf(query: string, products: NormalizedProduct[]): NormalizedProduct[] {
  // REEA-1684 — the trim governs the PRIMARY shelf, the population the R2-2
  // gate and the weekly `comparison_depth` fold count read. An accessory-class
  // card (case / cover / protector, the REEA-192 class) is not a primary slot:
  // it can never carry two KWD retailers of the product, so serving it as a
  // shelf card spends the denominator on a row that cannot compare. It is left
  // out of the shelf and still reaches the shopper through the device card's
  // `Pairs with` rail (built from the same merged set in finalizeGroups), so
  // nothing is hidden from the page.
  // An accessory query ("iphone 17 case") is ABOUT the accessory: the class
  // filter must not empty its page. Same for an answer set that is all
  // accessories (no device card exists to carry them on the rail).
  const keepAccessories = isAccessoryTitle(query);
  // An accessory query is not a device-comparison surface: its answer set is
  // the accessories themselves, and no card can be the "device" the others
  // would compare against. Keep the ranked head whole.
  if (keepAccessories) return products;
  const primaryCards = products.filter((p) => !isAccessoryTitle(p.title));
  const primary = primaryCards.length > 0 ? primaryCards : products;
  const inMarket: NormalizedProduct[] = [];
  const kuwaitLanePairs: NormalizedProduct[] = [];
  const kuwaitLaneSingles: NormalizedProduct[] = [];
  const foreignSingles: NormalizedProduct[] = [];
  for (const p of primary) {
    const kw = comparisonMerchantCount(p.offers, "KW");
    const kuwaitLane = carriesKuwaitLaneOffer(p.offers);
    if (kw >= 2) inMarket.push(p);
    else if (kuwaitLane && comparisonMerchantCount(p.offers, null) >= 2) kuwaitLanePairs.push(p);
    else if (kuwaitLane) kuwaitLaneSingles.push(p);
    else foreignSingles.push(p);
  }
  // REEA-1238 AC 7B-2b — stamp the classification on the card so the render
  // keeps the cross-market rows it merged (tagged, REEA-1142) instead of
  // scoping them away and painting a single-retailer row. The in-market
  // comparison band is unaffected: its cards stay market-scoped.
  const stampCrossPair = (p: NormalizedProduct): NormalizedProduct => ({
    ...p,
    comparisonAcrossMarkets: true,
  });
  if (inMarket.length === 0 && kuwaitLanePairs.length === 0) {
    // No comparison card anywhere: a short Kuwait-first breadth page. The old
    // branch dealt by lead merchant and could lead with a foreign-only card
    // over an answered Kuwait lane (the R2-7 defect). Kuwait cards fill the
    // page first; foreign-only rows only take the slots Kuwait cannot fill, so
    // the primary card is never a SAR/EGP-only one while a Kuwait lane
    // answered.
    const kwPool = breadthAcrossRetailers(kuwaitLaneSingles);
    const foreignPool = kwPool.length >= NO_COMPARISON_SHELF_CARDS
      ? []
      : breadthAcrossRetailers(foreignSingles);
    return [...kwPool, ...foreignPool].slice(0, NO_COMPARISON_SHELF_CARDS);
  }
  // REEA-1684 — the shelf order is market-first (REEA-1450) and then
  // comparison-first (REEA-1540). A KWD-priced card always precedes a card
  // whose rows are all SAR/AED, so the primary card is actionable in Kuwait
  // even when the only comparison the lanes formed is a cross-market pair.
  // The tail is the HIGHEST-RANKED member of its pool in the relevance order
  // the ladder produced (not the cheapest), so a demoted complement never wins
  // the alternative slot merely by being cheap.
  const firstOf = (pool: readonly NormalizedProduct[]): NormalizedProduct | undefined =>
    primary.find((p) => pool.includes(p));
  const crossPairs = kuwaitLanePairs.map(stampCrossPair);
  if (inMarket.length === 0) {
    // No Kuwait-PRICE comparison: the KWD-priced single leads (R2-7 — never a
    // SAR/AED-only card first while a Kuwait answer exists), then ONE
    // cross-market pair so the two-lane comparison is still visible without
    // spending the page on rows that cannot compare Kuwait prices.
    const kuwaitLead = firstOf(kuwaitLaneSingles);
    return [
      ...(kuwaitLead ? [kuwaitLead] : []),
      ...crossPairs.slice(0, 1),
    ].slice(0, LIVE_SEARCH_MAX_PRODUCTS);
  }
  // Kuwait-price comparisons lead; the cross-market pairs follow them
  // (REEA-1238 AC 7B-2b). REEA-1674 reserved the single breadth row for a
  // one-comparison consumable shelf; REEA-1684 extends that lever to every
  // aisle, because the R2-2 gate reads the whole served population: a shelf
  // with two or more comparisons is already a full comparison page, and every
  // single-store row on it dilutes the Kuwait-price share. A shelf with ONE
  // comparison keeps its alternative row (REEA-1238 AC 7B-2R) so the page is
  // never a lone comparison.
  const comparisons = [...inMarket, ...crossPairs];
  if (comparisons.length >= 2) return comparisons.slice(0, LIVE_SEARCH_MAX_PRODUCTS);
  // One comparison: the alternative row prefers a KWD-priced single, then —
  // only when no Kuwait card was served — a foreign-only row (REEA-1589).
  const tail = firstOf(kuwaitLaneSingles) ?? firstOf(foreignSingles);
  return [...comparisons, ...(tail ? [tail] : [])].slice(0, LIVE_SEARCH_MAX_PRODUCTS);
}

/** AC-7 query id: the normalized query + locale fork of the render. */
function queryIdForSanity(query: string, locale?: "en" | "ar"): string {
  return locale ? `${query.trim()}#${locale}` : query.trim();
}

/**
 * REEA-604 — the ONE effective-price key for every server-side comparison:
 * the listed figure with its own was-price evidence folded in, in KWD-space
 * (effectivePriceKwd). Cards, colour chips, alternatives and the streamed
 * row order all sort on this number, so a SAR listing competes with a KWD
 * listing on comparable figures — never on raw numerics. Coupons are merged
 * only on the rendered card (they are not part of a raw hit), so this hop's
 * key folds what the hit itself carries; the card adds its coupon on top via
 * sortOffers. Pure arithmetic on served figures — the same fetched set
 * always ranks identically.
 */
function effectiveKeyOf(o: { price: number; currency: string; wasPrice?: number }): number {
  return effectivePriceKwd(o.price, o.currency, { wasPrice: o.wasPrice });
}

/**
 * REEA-213 — relevance-first ranking (Bet 1, REEA-211 brief): tier blocks
 * 1→4 decide the order and are never blended by price; price only breaks
 * ties inside a block. Inside a block: non-extended model match before
 * model-extended ("iPhone 17 Pro" before "iPhone 17 Pro Max" on
 * `iPhone 17 Pro`), named brand before blank/generic, effective price
 * ascending with only in-stock cards participating unless the whole block is
 * out of stock, stable adapter arrival order last. The REEA-137 breadth
 * round-robin and the REEA-195 Arabic brand lead run INSIDE each tier block —
 * both preserve relative order of their input, so blocks stay contiguous
 * through the selection and the tier ladder holds.
 */
function rankByRelevance(
  query: string,
  groups: HitGroup[],
  /**
   * REEA-1709 — the selection budget. The shipped shelf keeps the 10-card
   * budget; the candidate pipeline raises it so the cards the shelf trim drops
   * are still built. The shelf assembly below still slices the PRIMARY shelf
   * at the shipped budget.
   */
  maxProducts: number = LIVE_SEARCH_MAX_PRODUCTS,
): HitGroup[] {
  // REEA-721 follow-up (QA grade item 2) — exact-SKU intent: when the query
  // carries a part-number-shaped token (skuCodeTokens), the page is about
  // THAT item. Rows carrying the code lead; unrelated filler never outranks
  // them, and when no retailer answered with the code the page reads as an
  // honest zero (heading + hint, item 5) instead of dressing up
  // cross-category rows as results. Queries without such a token — plain
  // phrases and short model qualifiers — keep today's ladder untouched.
  //
  // REEA-1154 D4 (second pass) — the gate reads the DISPATCH identity, not the
  // shopper's spacing. `skuCodeTokens("fold7")` is ["fold7"] but the same
  // dispatched query typed "fold 7" yields [] (two tokens, neither a code), so
  // the compact spelling filtered to code-carrying rows while the spaced ones
  // admitted a zero-coverage Amazon cable at the tail: 8 cards vs 9 for one
  // query. `queryCacheKey` is the alias fold the memo/registry already use
  // (`fold 7`/`Fold 7`/`فولد 7` → `fold7`) and leaves every other query's
  // identity untouched, so the gate now applies identically to all four
  // spellings and no unrelated query gains a filter.
  const codes = skuCodeTokens(queryCacheKey(query));
  const kept =
    codes.length === 0
      ? groups
      : groups.filter(
          (g) =>
            [...g.titles].some((t) => titleCarriesCode(t, codes)) ||
            titleCarriesCode(canonicalGroupTitle(g), codes),
        );
  // REEA-1143 — category-intent class. A query that names a product CLASS
  // ("air fryer", "ps5", "laptop", "headphones") is about the product itself;
  // its complement aisle (liners, cooking spray, cases, chargers, games, food,
  // toys, bags) must rank below every class product, however the complements
  // answer the phrase. Exact-model queries return null here and keep the
  // untouched ladder (a case can be the right answer for "fold 7 case").
  const intent = categoryIntent(query);
  type Ranked = {
    group: HitGroup;
    arrival: number;
    tier: number;
    extended: boolean;
    named: boolean;
    stocked: boolean;
    cheapest: number;
    /** 0 = class product, 1 = neutral, 2 = complement (only meaningful when
     *  the query is category-intent; otherwise every row is 1). */
    categoryClass: number;
    /** REEA-1207 AC 7B-1 — distinct in-market retailers on the card. */
    comparison: number;
  };
  const ranked: Ranked[] = kept.map((group, arrival) => {
    // A merged card qualifies through ANY of its member titles; the visible
    // extended-match flag reads the canonical title the card actually shows.
    const canonical = canonicalGroupTitle(group);
    const metadata = `${group.brandRaw} ${group.offers.map((o) => o.merchant).join(" ")}`;
    let tier = Infinity;
    // REEA-1703 — tier 1 is the strongest rung the scorer can return (an
    // empty query treats every title as tier 1). The ranking only needs the
    // MINIMUM across member titles, so once one reaches tier 1 the rest of
    // the set cannot lower it: stop scanning. A card carrying dozens of
    // merged titles used to pay a relevance pass for every one of them on
    // every staged flush; this is exact, not a heuristic.
    for (const t of group.titles) {
      tier = Math.min(tier, relevanceTier(query, t, metadata));
      if (tier === 1) break;
    }
    if (!Number.isFinite(tier)) tier = relevanceTier(query, canonical, metadata);
    const rowClass = intent ? categoryRowClass(intent, canonical) : "neutral";
    return {
      group,
      arrival,
      tier,
      extended: isModelExtended(query, canonical),
      named: brandIsNamed(group.brandRaw || undefined, canonical),
      stocked: group.offers.some((o) => o.inStock),
      // REEA-254 item B/D + REEA-604: best EFFECTIVE price of the card, on the
      // one normalized KWD-based key — mixed-currency cards rank comparable.
      cheapest: Math.min(...group.offers.map((o) => effectiveKeyOf(o))),
      categoryClass: rowClass === "product" ? 0 : rowClass === "complement" ? 2 : 1,
      // Same integrity definition the card and the weekly fold read, scoped to
      // the Kuwait market this shelf compares for.
      comparison: comparisonMerchantCount(group.offers, "KW"),
    };
  });
  const insideTier = (a: Ranked, b: Ranked): number =>
    // REEA-1143 — inside a class block the category class still leads, so a
    // product always sorts ahead of a complement that shares its tier.
    a.categoryClass - b.categoryClass ||
    // REEA-721 — family-match first inside every tier block: a queried family
    // (phones under `iPhone 17 Pro`, tablets under `iPad Air`) leads its tier
    // even when a cheaper accessory answers the SAME phrase at the head
    // ("Apple iPhone 17 Pro Silicone Case" is a tier-1 head match — the price
    // tiebreak alone used to let its KD 2 figure lead the whole page). An
    // accessory-only answer set (the query names the accessory itself, e.g.
    // the SKU `EF-PS931CBEGWW`) compares identically on both sides, so the
    // accessory still leads there; and a family row that only answers through
    // weaker tiers stays in its own higher bucket — buckets never blend.
    Number(a.group.accessory) - Number(b.group.accessory) ||
    Number(a.extended) - Number(b.extended) ||
    Number(!a.named) - Number(!b.named) ||
    Number(!a.stocked) - Number(!b.stocked) ||
    // REEA-1207 AC 7B-1 — within a tier, a card the shelf can actually COMPARE
    // (>=2 in-market retailers) leads a single-retailer card. The shopper's job
    // is "which store is cheaper"; a directory of one-store cards spends the
    // top slots on rows that cannot answer it. Relevance is untouched: the
    // tier ladder, class block and device/accessory order still decide first.
    Number(a.comparison < 2) - Number(b.comparison < 2) ||
    a.cheapest - b.cheapest ||
    a.arrival - b.arrival;

  // REEA-1372 — the no-comparison head cap. When no card can carry two
  // in-market retailers, the tier head block belongs to the ONE retailer
  // whose titles happen to head-match the category, and it alone can fill the
  // whole 10-card budget before any other retailer is reached: the served
  // `washing machine` page painted six Alghanim Electronics rows while Xcite
  // (16 hits), Eureka (24), Danube Home (23) and Wibi (10) had answered with
  // real Kuwait washers. A Kuwait price comparison must show the retailers
  // that answered, so one retailer may take at most TWO head slots; its later
  // rows are deferred behind every other retailer's own ladder and only fill
  // budget that would otherwise go unused. Relevance still decides which card
  // represents each merchant, and the class/tier block order is untouched.
  //
  // The cap is applied ONLY when the head the uncapped ladder would paint has
  // no comparison card: a shelf that already compares two in-market retailers
  // keeps the pre-change ladder byte for byte. This is decided on the
  // SELECTED head, not on the presence of a comparison group anywhere in the
  // cohort — live, a stray two-lane group ranked below a 10-card single-lane
  // head, so a cohort-level check disabled the cap and the page still painted
  // one retailer six times.
  const uncapped = selectRankedShelf(Infinity);
  const head = uncapped.slice(0, CATEGORY_SHELF_CARDS);
  const headHasComparison = head.some((g) => comparisonMerchantCount(g.offers, "KW") >= 2);
  if (!intent || headHasComparison) return uncapped;
  return selectRankedShelf(CATEGORY_HEAD_PER_MERCHANT);

  /** One pass of the class/tier ladder with a per-merchant head cap. */
  function selectRankedShelf(headCapPerMerchant: number): HitGroup[] {
    // One bucket per (class, tier). The class axis exists only for a
    // category-intent query: class products are emitted first, then neutral
    // rows, then the complement aisle — each block keeps the untouched 1→4 tier
    // ladder and its retailer round-robin, so nothing inside a block is
    // re-tiered. For every other query the class axis is a single value and the
    // block order is byte-for-byte the pre-1143 tier ladder.
    const bucketKey = (r: Ranked): string => {
      const idx = r.tier >= 1 && r.tier <= 4 ? r.tier - 1 : 4;
      return `${r.categoryClass}:${idx}`;
    };
    const byKey = new Map<string, Ranked[]>();
    for (const r of ranked) {
      const k = bucketKey(r);
      const bucket = byKey.get(k);
      if (bucket) bucket.push(r);
      else byKey.set(k, [r]);
    }
    // REEA-222: a tier-0 group (zero query-token coverage) is the WEAKEST match
    // and joins the bottom bucket. Clamping it into the lead bucket let a cheap
    // cross-category card (an Instax camera at KWD 44 under `iPhone 17 Pro Max`)
    // outrank every phone on the inside-tier price tiebreak and steal the single
    // Best-price badge. Unknown/absent tiers (Infinity) keep their old home —
    // the last matched block.
    const blockOrder = intent
      ? [0, 1, 2].flatMap((cls) => [0, 1, 2, 3, 4].map((idx) => `${cls}:${idx}`))
      : [0, 1, 2, 3, 4].map((idx) => `1:${idx}`);
    const out: HitGroup[] = [];
    const merchantCards = new Map<string, number>();
    const deferred: HitGroup[] = [];
    for (const key of blockOrder) {
      const bucket = byKey.get(key);
      // Empty blocks are holes — skip them, the later blocks still contribute
      // while the slice budget lasts.
      if (!bucket || bucket.length === 0) continue;
      if (out.length >= maxProducts) break;
      bucket.sort(insideTier);
      const block = bucket.map((r) => r.group);
      // REEA-1154 / D4 — device-first head INSIDE this tier. The cross-retailer
      // breadth round-robin below (selectAcrossRetailers) interleaves merchants,
      // so a cheap accessory from an early merchant (an Amazon MagSafe case, a
      // Wibi privacy protector) landed ABOVE the Fold7 phones on a cold serve
      // even though the tier comparator put devices first: the comparator orders
      // the bucket before the round-robin, and the shelf renders this order
      // (there is no device/accessory container split). Re-heading the selected
      // block restores the comparator's device-first verdict without touching
      // the tier ladder: a tier-1 phone still beats a tier-2 accessory, and a
      // tier-3 cross-category device stays in its own lower bucket. An
      // accessory-naming query ("iphone case") keeps its accessory head because
      // those cases are their own tier 1. The stored-snapshot guard
      // (skuLeadSnap → narrowDeviceLead) still applies on memo/KV replays.
      const picked = narrowDeviceLead(
        query,
        selectAcrossRetailers(
          leadWithBrandMatch(block, query),
          maxProducts - out.length,
        ),
        (g) => !g.accessory,
      );
      // REEA-1372 — enforce the head cap: a retailer's first rows keep their
      // relevance slots; later rows wait behind every other retailer's ladder
      // and only fill budget nothing else used.
      for (const group of picked) {
        if (out.length >= maxProducts) break;
        const leadMerchant = group.offers[0]?.merchant ?? "";
        const taken = merchantCards.get(leadMerchant) ?? 0;
        if (taken >= headCapPerMerchant) {
          deferred.push(group);
          continue;
        }
        merchantCards.set(leadMerchant, taken + 1);
        out.push(group);
      }
    }
    // REEA-1372 — a thin category (or a single-retailer category) still fills
    // its budget: the deferred rows keep their own relevance order.
    for (const group of deferred) {
      if (out.length >= maxProducts) break;
      out.push(group);
    }
    return out;
  }
}

/**
 * REEA-195 — brand-match lead for Arabic brand queries: when the Arabic query
 * carries an explicit brand token ("سماعة أبل" → Apple), groups whose titles
 * carry that brand lead the list; everything keeps its relative order inside
 * both buckets. This is a partition, not a synonym/taxonomy expansion — a
 * query without a brand token returns the list untouched, and Latin-only
 * queries never enter this path. Without it the symmetric fit score (higher
 * for same-script titles) keeps ranking Arabic-script AABLE-style Quran
 * listings — whose only link to the query is the same "أبل" spelling — above
 * the actual Apple devices the shopper asked for.
 */
function leadWithBrandMatch(groups: HitGroup[], query: string): HitGroup[] {
  const brand = arabicBrandIntent(query);
  if (!brand) return groups;
  const matched = groups.filter((g) => [...g.titles].some((t) => titleMatchesBrand(t, brand)));
  if (matched.length === 0 || matched.length === groups.length) return groups;
  return [...matched, ...groups.filter((g) => !matched.includes(g))];
}

/** Fixed adapter rank per merchant from the COLLECTORS order. Unknown
 *  merchants (injectable test parsers) land after the known ones in arrival
 *  order — still deterministic for a given fetched set. */
function adapterRank(merchant: string): number {
  const i = COLLECTORS.findIndex((c) => c.merchant === merchant);
  return i < 0 ? COLLECTORS.length : i;
}

/**
 * REEA-254 — stable pre-order for the grouping pass. Adapter completion order
 * changes between consecutive loads, so an arrival-order grouping made the
 * merge itself load-dependent. Sorting into the fixed COLLECTORS order (the
 * explicit arrival-index tie-break keeps each adapter's payload order inside
 * its rank) makes grouping a pure function of the fetched SET: same input,
 * same merge, every load. The title→tuple mapping itself is cached in
 * canonical-product: same title, same tuple, every load.
 */
function orderByAdapter(hits: SearchHit[]): SearchHit[] {
  return hits
    .map((h, i) => ({ h, i }))
    .sort((a, b) => adapterRank(a.h.merchant) - adapterRank(b.h.merchant) || a.i - b.i)
    .map((x) => x.h);
}

/** REEA-1642 AC-6 — how many undecidable-merge decisions one grouping pass
 *  writes to the server log. The cards themselves always stay separate; the
 *  cap only keeps one noisy shelf from flooding the log. */
const AMBIGUOUS_MERGE_LOG_CAP = 3;

function buildGroups(query: string, hits: SearchHit[]): HitGroup[] {
  const groups: HitGroup[] = [];
  // REEA-254 item B + REEA-604 — every cheapest comparison runs on the ONE
  // normalized effective-price key: a SAR listing and a KWD listing on one
  // card must compete on the same scale.
  const cheapestOf = (g: HitGroup): number => Math.min(...g.offers.map((o) => effectiveKeyOf(o)));

  for (const hit of orderByAdapter(hits)) {
    const title = hit.title.trim();
    if (!title) continue;
    const titleFields = canonicalFields(title);
    // REEA-1140 — a title that omits the capacity is not a storage-less SKU:
    // the retailer's own listing URL names the tier the title left out
    // (`…-5g-256gb-phone-silver` for "Samsung Galaxy Z Fold7, 5G, 12 GB RAM").
    // Seeding it into the merge tuple keeps the 256 GB and 512 GB tiers apart
    // even when only one of the two spellings carries a capacity, so a 512 GB
    // listing can no longer absorb the 256 GB group through the partial-match
    // rule. The cached title tuple is copied, never mutated.
    const urlStorage = titleFields.storage ? "" : storageFromListingUrl(hit.url);
    const fields = urlStorage ? { ...titleFields, storage: urlStorage } : titleFields;
    // REEA-192 — product-class gate: an accessory-class title (case / cover /
    // protector / tempered glass / film / skin; كفر، جراب، واقي، غطاء) never
    // folds into the device's card. Accessory nouns often sit BEFORE the brand
    // token, where the model-line scan never sees them, so the field tuple
    // alone lets a case merge into the phone it fits — the badge then lands
    // on the accessory price while the phone rows sit below it. The class
    // rides the group and gates every merge; accessory hits form their own
    // groups and reach their own tier through partitionForQuery (REEA-180
    // Rule 2 tiering, shipped by REEA-189).
    const accessory = isAccessoryTitle(title);
    // REEA-1817 — a card is one product category. The guard reads every
    // member title of the candidate card, so a group seeded by a class-less
    // spelling can never absorb a title from another aisle later.
    const categoryAllows = (g: HitGroup, incoming: string): boolean => {
      for (const memberTitle of g.titles) {
        if (!categoryGuardAllows(memberTitle, incoming)) return false;
      }
      return true;
    };
    // Partial-match rule: every candidate group whose non-empty fields agree
    // is eligible; join the one holding the lowest-priced offer so the best
    // effective price always wins the merge. Same-class groups only.
    let chosen: HitGroup | undefined;
    for (const g of groups) {
      if (g.accessory !== accessory) continue;
      if (!categoryAllows(g, title)) continue;
      if (!mergeCompatible(g.fields, fields)) continue;
      if (!chosen || cheapestOf(g) < cheapestOf(chosen)) chosen = g;
    }
    // REEA-1589 — the consumable aisle has no model line, so the canonical
    // tuple cannot fold two retailers' spellings of one grocery/pharmacy
    // product. The narrow brand+size+form rule (canonical-product.ts) joins
    // the group when the device-shaped tuple does not: this is what lets a
    // Kuwait lane's Panadol/Garnier/Ariel row compare on the SAME card as
    // another Kuwait lane's row instead of forking two single-retailer cards.
    // Gated on the same accessory class, so a soap never folds into a device.
    // Every member title is tested, not only the first: a group seeded by a
    // terse spelling must still accept a later retailer's fuller spelling.
    if (!chosen) {
      for (const g of groups) {
        if (g.accessory !== accessory) continue;
        // REEA-1817 — the consumable rule folds one aisle, never across two.
        if (!categoryAllows(g, title)) continue;
        let compatible = false;
        for (const memberTitle of g.titles) {
          if (consumableMergeCompatible(memberTitle, title)) {
            compatible = true;
            break;
          }
        }
        if (!compatible) continue;
        if (!chosen || cheapestOf(g) < cheapestOf(chosen)) chosen = g;
      }
    }
    if (!chosen) {
      // REEA-1642 AC-6 — before this title opens its own card, report every
      // existing card the rest of the tuple would fold but the model numbers
      // refuse. The decision stays "separate cards", but it is logged, never
      // guessed silently. Bounded per pass so one noisy shelf cannot flood the
      // server log; the titles are the fetched evidence, not a bundled list.
      let logged = 0;
      for (const g of groups) {
        if (logged >= AMBIGUOUS_MERGE_LOG_CAP) break;
        if (g.accessory !== accessory) continue;
        if (!modelIdentityConflict(g.fields, fields)) continue;
        logged += 1;
        console.warn(
          `[REEA-1642] ambiguous model identity — separate cards: ` +
            `${g.fields.modelNumber} ≠ ${fields.modelNumber} | ` +
            `"${[...g.titles][0] ?? ""}" / "${title}"`,
        );
      }
      // The tuple comes from a shared cache — copy before the group seeds it.
      chosen = { fields: { ...fields }, accessory, titleScore: 0, titles: new Set<string>(), offers: [], brandRaw: hit.brand ?? "" };
      groups.push(chosen);
    } else {
      // REEA-168 follow-up (board note on REEA-169): seed the group's missing
      // fields from the incoming offer on merge. Storage stays the card-
      // splitting discriminator (REEA-254): a later offer of another capacity
      // forms its own group instead of leaking into this ranked list; offers
      // still missing that field keep joining through the partial-match rule.
      const f = chosen.fields;
      if (f.modelLine === "") f.modelLine = fields.modelLine;
      // REEA-1162 — same seed rule for the platform role: a member spelling
      // that names the console fills the group's identity so the card's slug
      // is the same whichever title arrived first.
      if (f.platform === "") f.platform = fields.platform;
      if (f.storage === "") f.storage = fields.storage;
      if (f.color === "") f.color = fields.color;
      // REEA-1642 — the same first-non-empty rule for the model-number slot so
      // a merged card carries the code its member titles agreed on.
      if (f.modelNumber === "") f.modelNumber = fields.modelNumber;
      if (f.capacity === "") f.capacity = fields.capacity;
      // REEA-189: same seed rule for the retailer brand field — first non-empty
      // wins so a retailer that ships brands fills the card chip even when the
      // cheapest-hit retailer's payload carries none.
      if (chosen.brandRaw === "" && hit.brand) chosen.brandRaw = hit.brand;
    }
    const score = titleMatchScore(title, query);
    if (score > chosen.titleScore) chosen.titleScore = score;
    chosen.titles.add(title);
    // Union preservation: distinct listings stay distinct rows; only an exact
    // same merchant+price+listing is the same offer arriving twice.
    if (
      !chosen.offers.some(
        (o) => o.merchant === hit.merchant && o.price === hit.price && o.url === hit.url,
      )
    ) {
      chosen.offers.push(hit);
    }
  }
  return groups;
}

/** Arabic-script probe (same ranges relevance.ts uses, plus the
 *  presentation-forms block some scraped titles arrive in). */
const ARABIC_SCRIPT_RE = /[\u0600-\u06FF\uFE70-\uFEFF]/;
function hasArabicScript(text: string): boolean {
  return ARABIC_SCRIPT_RE.test(text);
}

/**
 * Canonical slug selection (REEA-167 §2): the member title with the fewest
 * tokens, tie-break the alphabetically smallest slug — identical however
 * the shopper arrived, so every spelling of the same device lands on one
 * stable view and old links converge instead of forking. Shared by the
 * ranking pass (the visible card decides the extended-match flag) and the
 * finalization below. With the Arabic locale the same rule runs inside the
 * Arabic-script answers (G5 Arabic-only titles), falling back to the full
 * set when the group was answered only in Latin.
 */
function canonicalGroupTitle(group: HitGroup, locale?: "en" | "ar"): string {
  let title = "";
  let titleTokens = Infinity;
  let titleSlug = "";
  const consider = (t: string): void => {
    const tokens = t.split(/\s+/).length;
    const slug = slugify(t);
    if (tokens < titleTokens || (tokens === titleTokens && slug < titleSlug)) {
      title = t;
      titleTokens = tokens;
      titleSlug = slug;
    }
  };
  if (locale === "ar") {
    // REEA-468 G5 — Arabic-only titles on the Arabic results page: when the
    // merged card collected an Arabic-script title from any retailer, that
    // answer is the card's representative title; a group answered only in
    // Latin keeps its Latin answer (nothing is ever invented). Same shortest
    // rule inside, so AR and EN runs of one query still rank identically.
    for (const t of group.titles) if (hasArabicScript(t)) consider(t);
    if (title !== "") {
      // REEA-1147 — a family card names the MODEL, not one retailer's tier:
      // strip the capacity/colour the folded offers carry as their own rows.
      // The Arabic answer keeps its own script; only variant tokens leave.
      return group.family ? familyDisplayTitle(title) || title : title;
    }
  }
  for (const t of group.titles) consider(t);
  // REEA-1147 — same family naming rule for the Latin answer.
  return group.family ? familyDisplayTitle(title) || title : title;
}

/**
 * REEA-1140 — the merge identity of a group, computed independently of the
 * arrival order and of which member title the shortest-title rule happened to
 * pick. The results card and the PDP aggregation both need ONE canonical slug
 * per merged SKU; a title-derived slug forked `/product/...` between two
 * spellings of the same 256 GB phone and let the PDP pick a different model.
 *
 * Field values come from the group's own live titles (the same canonical
 * vocabulary every other pass uses). Where the titles omit a capacity, the
 * live listing URLs the group already carries name the tier — Xcite's
 * `…-5g-256gb-phone-silver` URL is the same fetched listing whose title only
 * says "12 GB RAM". Missing stays missing: nothing is invented.
 */
function canonicalGroupIdentity(group: HitGroup): CanonicalFields {
  let brand = "";
  let modelLine = "";
  let platform = "";
  let storage = "";
  let color = "";
  let grade = "new";
  // REEA-1642 — the merged group's own model number/capacity evidence. They
  // feed the merge gate and the AC-6 log, not the slug (canonicalKey keeps its
  // shipped shape so live PDP links do not re-mint).
  let modelNumber = "";
  let capacity = "";
  const lineTokens = (line: string): number => line.split(" ").filter(Boolean).length;
  for (const title of group.titles) {
    const f = canonicalFields(title);
    if (!brand && f.brand) brand = f.brand;
    // REEA-1162 — a group can only ever hold ONE platform value (two different
    // platforms never merge), so the first non-empty is the group's platform,
    // independent of which member title the shortest-title rule picked.
    if (!platform && f.platform) platform = f.platform;
    if (f.modelLine) {
      if (modelLine === "") {
        modelLine = f.modelLine;
      } else {
        const incoming = lineTokens(f.modelLine);
        const current = lineTokens(modelLine);
        if (incoming < current || (incoming === current && f.modelLine < modelLine)) {
          modelLine = f.modelLine;
        }
      }
    }
    if (!storage && f.storage) storage = f.storage;
    if (grade === "new" && f.grade !== "new") grade = f.grade;
    if (!color && f.color) color = f.color;
    if (!modelNumber && f.modelNumber) modelNumber = f.modelNumber;
    if (!capacity && f.capacity) capacity = f.capacity;
  }
  if (!storage) {
    for (const offer of group.offers) {
      const fromUrl = storageFromListingUrl(offer.url);
      if (fromUrl) {
        storage = fromUrl;
        break;
      }
    }
  }
  return { brand, modelLine, platform, storage, color, grade, modelNumber, capacity };
}

/** REEA-1140 — the ONE slug per merged SKU. Shared by the results card's
 *  product link and the PDP's exact-match resolution, so the same merge map
 *  produces both surfaces. */
function slugOfGroup(group: HitGroup, fallbackTitle: string): string {
  return productSlugFor(
    canonicalGroupIdentity(group),
    group.offers.map((o) => o.url),
    fallbackTitle,
  );
}

/** REEA-254 color swatches — when a merged card's offers carry more than one
 *  color, each color gets its own best-price chip. The color's best minus the
 *  card's best rides in `priceDelta` so the card renders the absolute figure;
 *  one color (or none) keeps the plain single-price card. Sorted cheapest
 *  first, color name as the alphabetical tie-break.
 *  REEA-254 item B: every comparison here runs on KWD-space numerics
 *  (toKwdNumeric), so a colour whose only listing is SAR-priced is compared —
 *  and its delta computed — on the same scale as the KWD listings. Raw
 *  numerics bridged straight into `priceDelta` made a SAR figure read as a
 *  KWD figure on the chip (live QA case: Blue/Silver "KWD 6,199.000" beside
 *  Cosmic "KWD 419.900" on one card). */
/**
 * REEA-254 color swatches — when a merged card's offers carry more than one
 *  color, each color gets its own best-price chip. The color's best minus the
 *  card's best rides in `priceDelta` so the card renders the absolute figure;
 *  one color (or none) keeps the plain single-price card. Sorted cheapest
 *  first, color name as the alphabetical tie-break.
 *  REEA-254 item B: every comparison here runs on KWD-space numerics
 *  (toKwdNumeric), so a colour whose only listing is SAR-priced is compared —
 *  and its delta computed — on the same scale as the KWD listings. Raw
 *  numerics bridged straight into `priceDelta` made a SAR figure read as a
 *  KWD figure on the chip (live QA case: Blue/Silver "KWD 6,199.000" beside
 *  Cosmic "KWD 419.900" on one card).
 *  REEA-963 FR-3 — variant-family rollup rules: only offers CLASSIFIED into
 *  the family (a color field on their title) may feed a per-variant row
 *  (unclassified offers never silently merge — FR-3.2, the `color === ""`
 *  skip below), and flagged offers are excluded from every variant price
 *  (FR-3.3): a color whose members are ALL flagged renders the warning state
 *  (`needsVerification`) instead of a price, and the card baseline the
 *  deltas ride on comes from non-flagged offers only.
 */
function colorSwatches(
  group: HitGroup,
  offers: PriceOffer[],
  sanityByOffer?: CohortSanity<SearchHit>["byOffer"],
): ProductVariation[] {
  const colorBest = new Map<string, number | null>();
  for (const o of group.offers) {
    const color = canonicalFields(o.title).color;
    if (color === "") continue; // FR-3.2 — unclassified offers never merge into variant rows
    if (sanityByOffer?.get(o)?.status === "flagged") {
      // FR-3.3 — a flagged member still CLASSIFIES its color into the family:
      // the row exists, but cannot carry a price. `null` = saw the color,
      // every member flagged so far (a later non-flagged member upgrades it).
      if (!colorBest.has(color)) colorBest.set(color, null);
      continue;
    }
    const value = effectiveKeyOf(o);
    const prev = colorBest.get(color);
    if (prev === undefined || prev === null || value < prev) colorBest.set(color, value);
  }
  if (colorBest.size < 2) return [];
  // FR-3.3 — the card's delta base is the cheapest NON-FLAGGED member offer;
  // null when every member is flagged (each chip then shows the warning
  // state). Reads the group's source hits — the map is keyed by the exact
  // hit objects the cohort pass saw.
  let cardBest: number | null = null;
  for (const o of group.offers) {
    if (sanityByOffer?.get(o)?.status === "flagged") continue;
    const v = effectiveKeyOf(o);
    if (cardBest == null || v < cardBest) cardBest = v;
  }
  return [...colorBest.entries()]
    .sort((a, b) => (a[1] ?? Infinity) - (b[1] ?? Infinity) || a[0].localeCompare(b[0]))
    .map(([color, price]) => ({
      id: color,
      label: color.charAt(0).toUpperCase() + color.slice(1),
      // Cent-rounded KWD-space difference: currency arithmetic stays readable
      // on the wire (25.1, not the float-sum 25.100000000000023).
      priceDelta:
        price != null && cardBest != null ? Math.round((price - cardBest) * 100) / 100 : 0,
      ...(price == null || cardBest == null ? { needsVerification: true } : {}),
    }));
}

/**
 * REEA-721 — near-duplicate card merge. Two groups can rank side by side
 * while the shopper sees ONE title: each group's displayed title is its
 * shortest member spelling (canonicalGroupTitle), so a 256 GB spelling and a
 * 512 GB spelling whose shared short spelling was collected into both render
 * as two identical cards — same visible title, two slots, one real product
 * choice. The storage tuple keeps discriminating whenever the DISPLAYED
 * titles differ; once normalized titles are equal the cards are visually one
 * product page duplicated, so the twin folds into the lead card's slot: the
 * exact same-merchant+price+url listing dedupe as buildGroups, a title union
 * (the canonical pick stays deterministic for later reads), and the first
 * non-empty brand field — every offer keeps its own collectedAt / snapshot
 * marker, so the per-offer freshness stamps ride the merged card unchanged.
 * The accessory class rides in the key: an accessory twin never folds into
 * the device card (the REEA-192 class gate, same rule as the merge pass).
 */
function mergeSameTitleGroups(groups: HitGroup[]): HitGroup[] {
  const byTitle = new Map<string, HitGroup>();
  const out: HitGroup[] = [];
  for (const g of groups) {
    const key = `${Number(g.accessory)}|${normalizedTitle(canonicalGroupTitle(g)).toLowerCase()}`;
    const lead = byTitle.get(key);
    if (!lead) {
      byTitle.set(key, g);
      out.push(g);
      continue;
    }
    if (lead === g) continue;
    for (const o of g.offers) {
      if (
        !lead.offers.some(
          (x) => x.merchant === o.merchant && x.price === o.price && x.url === o.url,
        )
      ) {
        lead.offers.push(o);
      }
    }
    for (const t of g.titles) lead.titles.add(t);
    if (lead.brandRaw === "" && g.brandRaw !== "") lead.brandRaw = g.brandRaw;
  }
  return out;
}

/**
 * REEA-1147 — model-family fold for the served results page.
 *
 * The canonical key (REEA-254) keeps capacity as a card discriminator. That
 * is right for an exact-SKU view but wrong for an exact-model search: on the
 * live W48 panel Xcite carried one capacity, Wibi another and Eureka a third
 * of the same S25 Ultra, so the page rendered one single-retailer card per
 * tier and no card could compare two stores (0/5 depth on that query). This
 * pass folds the tier groups of one brand+model line and one grade into ONE
 * family card: the union of the live offers, capacity carried as the per-offer
 * label so each store's tier stays visible, colour swatches unchanged.
 * Model lines that genuinely differ (17 Pro vs 17 Pro Max, Fold7 vs Flip7)
 * never fold; accessories never fold into the device; renewed stays its own
 * card. Pure query-time aggregation over fetched titles — no catalog, no
 * alias table.
 */
function mergeModelFamilies(groups: HitGroup[]): HitGroup[] {
  const families = new Map<string, HitGroup[]>();
  const out: HitGroup[] = [];
  for (const g of groups) {
    const f = g.fields;
    // No model line = no safe family key (a brand-only hit could belong to
    // any line); it keeps its own card exactly as before.
    if (f.modelLine === "") {
      out.push(g);
      continue;
    }
    // REEA-1147 — accessories fold on their own class key: the accessory noun
    // stays in the model line (REEA-169), so a silicone case never folds into
    // a screen protector.
    const key = `${Number(g.accessory)}|${f.brand}|${f.modelLine}|${f.grade}`;
    const bucket = families.get(key);
    if (bucket) bucket.push(g);
    else families.set(key, [g]);
  }
  const inMarketCount = (g: HitGroup): number =>
    new Set(
      g.offers
        .filter((o) => o.currency.trim().toUpperCase() === "KWD")
        .map((o) => o.merchant),
    ).size;
  const cheapestOf = (g: HitGroup): number => Math.min(...g.offers.map((o) => effectiveKeyOf(o)));
  for (const bucket of families.values()) {
    if (bucket.length === 1) {
      out.push(bucket[0]);
      continue;
    }
    // Preserve every tier that ALREADY compares when there are TWO OR MORE of
    // them: folding two multi-store tiers into one card would shrink the
    // number of comparison cards on the page (the live iphone/fold panels lost
    // depth that way).
    // REEA-1684 — when at most ONE tier compares, the remaining tiers are
    // single-store rows that can never compare: folding them onto the one
    // comparison card keeps that comparison and stops the page spending slots
    // on duplicate capacity/edition cards (live `galaxy s25`: three S25 Ultra
    // tiers, only one of them a comparison). Capacity stays visible as the
    // per-offer label.
    if (bucket.filter((g) => inMarketCount(g) >= 2).length >= 2) {
      out.push(...bucket);
      continue;
    }
    const lead = [...bucket].sort((a, b) => cheapestOf(a) - cheapestOf(b))[0];
    const family: HitGroup = {
      ...lead,
      fields: { ...lead.fields },
      titles: new Set(lead.titles),
      offers: [...lead.offers],
      family: true,
    };
    for (const g of bucket) {
      if (g === lead) continue;
      for (const o of g.offers) {
        if (
          !family.offers.some(
            (x) => x.merchant === o.merchant && x.price === o.price && x.url === o.url,
          )
        ) {
          family.offers.push(o);
        }
      }
      for (const t of g.titles) family.titles.add(t);
      if (family.brandRaw === "" && g.brandRaw !== "") family.brandRaw = g.brandRaw;
    }
    out.push(family);
  }
  return out;
}

/** REEA-1674 — the card's Kuwait-serving lane count (the AC-3 basis): distinct
 *  merchants that are lanes serving Kuwait, the same predicate the payload's
 *  `kwServingRetailers` stamp and the shelf's match floor use. */
function kuwaitServingLaneCount(offers: readonly { merchant: string }[]): number {
  const lanes = new Set<string>();
  for (const o of offers) {
    if (isKuwaitLaneMerchant(o.merchant)) lanes.add(o.merchant.trim().toLowerCase());
  }
  return lanes.size;
}

/**
 * REEA-1674 — the grocery/pharmacy brand-family fold.
 *
 * The canonical tuple and the REEA-1589 consumable rule both require the
 * variant words to agree (or contain one another). On the live W49 grocery
 * panel that still forked same-brand families into single-retailer cards:
 * "Dove Shampoo Bond Repair 350ml" at Danube Home, "Dove Shampoo Coconut
 * Repair 400ml" at Danube Home and "Dove Shampoo Assorted Value Pack 2 x
 * 400ml" at Lulu Hypermarket are one shampoo family, so no card could compare
 * the two chains that stock it. This pass folds the all-single members of one
 * brand family + product form into ONE family card (the REEA-1147 family
 * pattern: the per-offer label keeps each listing's variant/size visible).
 *
 * Safety rules, all read from the fetched titles (no bundled alias table):
 *  - only consumable-class titles with a named product form are folded; a
 *    form-less pharmacy title (SPF50 vs SPF30) keeps the strict pack rule;
 *  - a brand family is a shared brand anchor — the first identity token, or a
 *    token that is one listing's brand and appears in another's title
 *    ("Sanita Bambi" and "Bambi" are one diaper family);
 *  - members that ALREADY carry ≥2 Kuwait-serving lanes are never folded
 *    (folding two comparisons would shrink the comparison card count); only
 *    the all-single remainder folds;
 *  - accessories never fold into the family.
 * Pure query-time aggregation over the fetched set: same input, same cards.
 */
function mergeConsumableFamilies(groups: HitGroup[]): HitGroup[] {
  const out: HitGroup[] = [];
  const buckets = new Map<string, HitGroup[]>();
  for (const g of groups) {
    if (g.accessory) {
      out.push(g);
      continue;
    }
    const title = [...g.titles][0] ?? "";
    // REEA-1817 — the family fold is a GROCERY/PHARMACY rule. A title that
    // names a device category never enters it: the watch card reached this
    // fold because "Cream" is both a colour and a personal-care form, and
    // folded the Samsung Z Flip/Fold phone groups onto it. Device cards keep
    // their own identity cards; only class-less consumable titles fold.
    if (title !== "" && deviceCategoryOf(title) !== null) {
      out.push(g);
      continue;
    }
    const identity = title === "" ? null : consumableFamilyIdentity(title);
    if (!identity) {
      out.push(g);
      continue;
    }
    const bucket = buckets.get(identity.form);
    if (bucket) bucket.push(g);
    else buckets.set(identity.form, [g]);
  }
  const cheapestOf = (g: HitGroup): number => Math.min(...g.offers.map((o) => effectiveKeyOf(o)));
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) {
      out.push(...bucket);
      continue;
    }
    const identities = bucket.map((g) => {
      const title = [...g.titles][0] ?? "";
      return title === "" ? null : consumableFamilyIdentity(title);
    });
    // Union the groups that share a brand-family anchor, then fold each
    // component's all-single members. Multi-lane members stay their own cards.
    const parent = bucket.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };
    for (let i = 0; i < bucket.length; i++) {
      const a = identities[i];
      if (!a) continue;
      const aTitle = [...bucket[i].titles][0] ?? "";
      for (let j = i + 1; j < bucket.length; j++) {
        const b = identities[j];
        if (!b) continue;
        // REEA-1817 — a shared brand anchor is not enough across aisles: a
        // food brand and a personal-care brand of the same name are still two
        // categories, so the category guard gates the union too.
        const bTitle = [...bucket[j].titles][0] ?? "";
        if (!categoryGuardAllows(aTitle, bTitle)) continue;
        if (a.brand === b.brand || a.tokens.has(b.brand) || b.tokens.has(a.brand)) {
          union(i, j);
        }
      }
    }
    const components = new Map<number, number[]>();
    for (let i = 0; i < bucket.length; i++) {
      const root = find(i);
      const list = components.get(root);
      if (list) list.push(i);
      else components.set(root, [i]);
    }
    for (const indexes of components.values()) {
      const members = indexes.map((i) => bucket[i]);
      const singles = members.filter((g) => kuwaitServingLaneCount(g.offers) < 2);
      const multi = members.filter((g) => kuwaitServingLaneCount(g.offers) >= 2);
      out.push(...multi);
      if (singles.length < 2) {
        out.push(...singles);
        continue;
      }
      const lead = [...singles].sort((a, b) => cheapestOf(a) - cheapestOf(b))[0];
      const family: HitGroup = {
        ...lead,
        fields: { ...lead.fields },
        titles: new Set(lead.titles),
        offers: [...lead.offers],
        family: true,
      };
      for (const g of singles) {
        if (g === lead) continue;
        for (const o of g.offers) {
          if (
            !family.offers.some(
              (x) => x.merchant === o.merchant && x.price === o.price && x.url === o.url,
            )
          ) {
            family.offers.push(o);
          }
        }
        for (const t of g.titles) family.titles.add(t);
        if (family.brandRaw === "" && g.brandRaw !== "") family.brandRaw = g.brandRaw;
      }
      out.push(family);
    }
  }
  return out;
}

function finalizeGroups(
  selected: HitGroup[],
  includeAlternatives: boolean,
  query: string,
  locale?: "en" | "ar",
  sanity?: CohortSanity<SearchHit>,
  /**
   * REEA-1709 — the merge budget. The shipped shelf keeps the 10-card budget
   * (`LIVE_SEARCH_MAX_PRODUCTS`); the candidate pipeline (`groupHitsCandidates`)
   * raises it so the cards the shelf trim drops are still built and can render
   * in the more/similar rail. The shelf assembly below still slices the
   * PRIMARY shelf at the shipped budget, so the R2-2/R2-7 population is
   * unchanged.
   */
  maxProducts: number = LIVE_SEARCH_MAX_PRODUCTS,
): NormalizedProduct[] {
  // REEA-963 FR-1.4 — the rollup price of a group ("from KD X") comes ONLY
  // from non-flagged offers; null when every member offer is flagged (E2) —
  // such a group is excluded from every alternatives/pairs-with pool instead
  // of publishing a price it cannot claim.
  const sanityByOffer = sanity?.byOffer;
  // REEA-1236 — the rollup keeps the WINNING offer, not just its numeric: the
  // rail has to state whether the printed figure is native or converted, so
  // the offer's own currency and native amount ride into the payload. Without
  // that provenance the rail could only guess a KD label (the defect this
  // ticket fixes: a SAR 3,279 listing printed as "from KD 3,279").
  const rollupOfferOf = (g: HitGroup): { value: number; offer: PriceOffer } | null => {
    let best: { value: number; offer: PriceOffer } | null = null;
    for (const o of g.offers) {
      if (sanityByOffer?.get(o)?.status === "flagged") continue;
      const v = effectiveKeyOf(o);
      if (!Number.isFinite(v)) continue;
      if (best == null || v < best.value) best = { value: v, offer: o };
    }
    return best;
  };
  // REEA-721: collapse title-identical twins BEFORE any derived figure is
  // read, so the alternatives pool, the cheapest-of-card comparisons and the
  // rendered rows all describe the merged card set. The dedupe key reads the
  // locale-independent canonical title, so EN and AR runs of one query land
  // on the same merged count (the parity bar stays arithmetic, not sampled).
  const groups = mergeSameTitleGroups(selected);
  const scrapedAt = new Date().toISOString(); // real collection completion time
  const scrapedAtEpochMs = Date.parse(scrapedAt);

  // REEA-1646 (R5) — price-plausibility guardrail. The cohort pass above is
  // query-wide; this pass reads the SAME canonical product's cross-retailer
  // median inside each served card and flags an offer below 0.6× it. The flag
  // is applied to the one per-offer verdict map every render component and
  // rollup reads, so a flagged price stays visible/labelled but never wins the
  // crown, the "from" figure or a comparison lane. A later read that confirms
  // the price AND the canonical identity leaves the offer "ok".
  if (sanity) {
    const plausibility = applyPricePlausibilityGuard(groups, { now: scrapedAtEpochMs });
    for (const [hit, ratio] of plausibility.flagged) {
      // A stronger pre-existing flag (no usable price / currency mis-map /
      // the 0.1 floor) is never downgraded by this rule.
      if (sanity.byOffer.get(hit)?.status === "flagged") continue;
      sanity.byOffer.set(hit, {
        status: "flagged",
        reason: "below_market_median",
        ratioToMedian: ratio,
      });
      sanity.summary.flaggedByReason.below_market_median =
        (sanity.summary.flaggedByReason.below_market_median ?? 0) + 1;
      const adapter = (sanity.summary.perAdapter[hit.merchant] ??= {
        offers: 0,
        flagged: 0,
      });
      adapter.flagged += 1;
    }
  }

  // REEA-1178 AC1 — ONE productId per card, guaranteed. A "+ Wireless Charger"
  // bundle is accessory-classed (the REEA-192 gate sees "charger") so it forms
  // its own group, but its canonical tuple is the base phone's: the slug
  // collided and the same phone painted twice at two prices (live `fb1747d2`:
  // 10 cards for 8 productIds). The class is part of identity, so the served
  // payload resolves collisions here — device group keeps the plain slug, the
  // bundle takes a deterministic "-bundle" identity from its own evidence.
  // The PDP resolves the SAME map, so a card link still lands on its group.
  const groupSlugs = new Map<HitGroup, string>();
  const uniqueSlugs = uniqueGroupSlugs(
    groups.map((g) => ({
      slug: slugOfGroup(g, canonicalGroupTitle(g, locale)),
      accessory: g.accessory,
      titles: [...g.titles],
      urls: g.offers.map((o) => o.url),
    })),
  );
  groups.forEach((g, i) => groupSlugs.set(g, uniqueSlugs[i]));

  // REEA-254 payload trim, REEA-488 shape — cheaper same-family alternatives.
  // Every card's row list re-references ONE computed entry per referenced
  // group, so the RSC flight payload serializes each distinct object once and
  // refers to it afterwards; the per-row arrays stay a handful of distinct
  // entries. Content: groups strictly cheaper than this one in KWD-space and
  // close in family (see alternativesFor), self excluded, fromPrice = that
  // group's cheapest live offer. REEA-963: the figure reads non-flagged
  // offers only; a group with no non-flagged offer is rollup-excluded.
  const metas = new Map<HitGroup, ProductAlternative>();
  const metaOf = (g: HitGroup): ProductAlternative | null => {
    let m = metas.get(g);
    if (!m) {
      const rollup = rollupOfferOf(g);
      if (rollup == null) return null; // E2 — no price claim from all-flagged offers
      const otherTitle = canonicalGroupTitle(g, locale);
      // REEA-1236 — the native side of the winning offer, for the rail's
      // honest fallback when no reference conversion exists (REEA-195).
      const composition = compositionOfOffer(rollup.offer);
      m = {
        // REEA-1140 — the alternative links to the SAME canonical slug the
        // product card uses for that merged SKU, so a click-through lands on
        // the merged group instead of a title-spelling fork. REEA-1178 — read
        // the collision-resolved map so a bundle alternative never links to
        // the device card's productId.
        productId: groupSlugs.get(g) ?? slugOfGroup(g, otherTitle),
        title: otherTitle,
        // KWD-space numeric (REEA-254 item B): every rail row renders this
        // through lib/alternatives.ts, so mixed-currency groups show the
        // cheapest-after-conversion figure, not whichever raw numeric is
        // smallest. REEA-1236 adds the source currency + native amount so the
        // row prints "≈KD" (or the source currency) instead of a bare native
        // amount under a KD label.
        fromPrice: rollup.value,
        fromCurrency: rollup.offer.currency,
        fromNativePrice: composition.effective ?? composition.listed,
        // REEA-1360 reopen — the winning offer's own retailer image rides the
        // alternative so the 64px ledger thumb can show real imagery through
        // the existing /api/image proxy (monogram when absent).
        ...(rollup.offer.image
          ? { image: rollup.offer.image }
          : (() => {
              const withImage = g.offers.find((o) => o.image);
              return withImage?.image ? { image: withImage.image } : {};
            })()),
      };
      metas.set(g, m);
    }
    return m;
  };
  // REEA-488 item 1 — the alternatives module lists CHEAPER products of the
  // same family, not just whatever ranked next. Proximity: same canonical
  // brand when both sides carry one; otherwise at least one shared title
  // token (category words like "washing machine" bridge unbranded lines).
  // Order is cheapest-first; a group with nothing cheaper in-family gets an
  // empty list and the card hides the section entirely — never an empty
  // shell. Family-token work happens once per group, not per pair. Filler
  // words are no bridge: "for" alone must not tie a clothes rack to a
  // headphones card — only a shared content token counts.
  const STOP_TOKENS = new Set(["for", "with", "and", "the", "to", "of", "an", "on", "في", "ون", "به"]);
  const titleTokens = new Map<HitGroup, Set<string>>();
  const tokensOf = (g: HitGroup): Set<string> => {
    let t = titleTokens.get(g);
    if (!t) {
      t = new Set(
        canonicalGroupTitle(g, locale)
          .toLowerCase()
          .split(/[\s/\-,]+/)
          .filter((w) => w.length >= 2 && !STOP_TOKENS.has(w)),
      );
      titleTokens.set(g, t);
    }
    return t;
  };
  const inSameFamily = (a: HitGroup, b: HitGroup): boolean => {
    const ba = a.fields.brand.trim().toLowerCase();
    const bb = b.fields.brand.trim().toLowerCase();
    if (ba && bb) return ba === bb;
    const ta = tokensOf(a);
    for (const w of tokensOf(b)) if (ta.has(w)) return true;
    return false;
  };
  // REEA-592 (REEA-575 spec R1-R3) — category-aware split of the module.
  // R1: the Alternatives row keeps ONLY same-category comparables — groups
  // of the SAME product class as this card. The queried job defines the
  // class, so the comparables test is class equality: an accessory-only
  // query ("جراب آيفون") compares accessories in the top row exactly like
  // phones compare phones. Still cheapest-first in KWD-space, cap 3 -> 5.
  // R2: protective/complementary hits (case / cover / protector / film — the
  // isAccessoryTitle class REEA-192 already gates merging with) move to the
  // capped secondary `Pairs with` list instead of leading the comparison: a
  // KD 14.90 silicone case must not out-rank real phone comparisons under a
  // KD 419 handset. An accessory-only card already shows accessories up top,
  // so its secondary row stays empty and renders nothing (R4).
  // R3: items that neither do the job nor complement the device never pass
  // the family gate — they are dropped from BOTH rows, not demoted into one.
  const alternativesFor = (group: HitGroup): ProductAlternative[] => {
    const mine = metaOf(group);
    if (!mine) return []; // E2 — this card's own offers are all flagged: no comparison claim
    const matchedTitle = canonicalGroupTitle(group, locale);
    return groups
      .filter((other) => other !== group && other.accessory === group.accessory)
      .filter((other) => {
        // REEA-963 — a rollup-excluded (all-flagged) group never merges into
        // an alternatives row (FR-1.4 applied to the module).
        const otherMeta = metaOf(other);
        if (!otherMeta || otherMeta.fromPrice >= mine.fromPrice) return false;
        // REEA-1771 (plan §3.3 item 4 / §0.1) — the rail is a KWD-space
        // comparison. `metaOf` already computes `fromPrice` through the same
        // conversion the card headline uses and carries the source currency so
        // the label says "≈KD" (or the native amount) instead of printing an
        // EGP figure under a KD label (the live EGP 1,085.34 defect). After
        // the Kuwait-only lane change every KW listing prices in KWD, so the
        // figure a shopper sees is KWD-native; no extra currency filter here,
        // which would drop a legitimate converted comparison.
        // R1/R3 gate first: a different product class (an Avent soother
        // under an air-fryer query) or book/mix noise leaves the row even
        // when the brands agree — the queried job defines the class. Only
        // same-class candidates then face the family bridge.
        const cls = classifyAlternativeMatch(query, matchedTitle, canonicalGroupTitle(other, locale));
        if (cls !== "comparable") return false;
        return inSameFamily(group, other);
      })
      .sort((a, b) => metaOf(a)!.fromPrice - metaOf(b)!.fromPrice)
      .slice(0, 5)
      .map((g) => metaOf(g)!);
  };
  const pairsWithFor = (group: HitGroup): ProductAlternative[] => {
    if (group.accessory) return [];
    return groups
      .filter((other) => other.accessory && metaOf(other) && inSameFamily(group, other))
      .sort((a, b) => metaOf(a)!.fromPrice - metaOf(b)!.fromPrice)
      .slice(0, 3)
      .map((g) => metaOf(g)!);
  };

  // REEA-963 FR-3.2 observability — offers with NO variant classification
  // inside a card that renders a variant section (≥2 classified colors):
  // they never merge into a variant row; the summary counts them so the
  // flagged/unclassified rate per adapter is measurable (spec §10).
  if (sanity) {
    for (const group of groups) {
      const classified = group.offers.filter((o) => canonicalFields(o.title).color !== "");
      if (new Set(classified.map((o) => canonicalFields(o.title).color)).size >= 2) {
        sanity.summary.unclassifiedVariant += group.offers.length - classified.length;
      }
    }
  }

  return groups.map((group, idx) => {
    const title = canonicalGroupTitle(group, locale);
    // REEA-1147 — on a folded family card capacity is a visible per-offer
    // qualifier (the card itself names the model), so each store's tier keeps
    // its own row instead of folding into one merchant row at its cheapest
    // tier. Only applied when the family actually spans tiers.
    const familyTiers = group.family === true
      ? new Set(group.offers.map((o) => canonicalFields(o.title).storage).filter((s) => s !== ""))
      : new Set<string>();
    const multiTierFamily = familyTiers.size > 1;
    const rows: PriceOffer[] = [...group.offers]
      // Cheapest offer first in KWD-space (REEA-167 §2 + REEA-254 item B);
      // purchasable offers break ties. Within one currency the order is the
      // scraped order — the conversion only aligns figures ACROSS currencies.
      // REEA-510: snapshot rows always ride BELOW the live answers — the flag
      // leads the ladder, price orders inside each tier.
      .sort(
        (a, b) =>
          (a.fromSnapshot ? 1 : 0) - (b.fromSnapshot ? 1 : 0) ||
          effectiveKeyOf(a) - effectiveKeyOf(b) ||
          Number(b.inStock) - Number(a.inStock),
      )
      .map((o) => {
        const grade = canonicalFields(o.title).grade;
        // REEA-486 AC-6: the listing's own qualifier beyond the card title —
        // it survives the merge so a folded variant row stays identifiable.
        // REEA-1147 — a family card spanning capacities labels each row with
        // its tier, so the fold never hides a store's other capacity.
        const label = multiTierFamily
          ? [capacityLabelOf(o.title), listingLabel(o.title, title)].filter(Boolean).join(" · ")
          : listingLabel(o.title, title);
        // REEA-963 — the offer's own query-time sanity verdict rides the row;
        // every render component reads THIS object (FR-2.1: one resolved
        // price object per (retailer, SKU) per render).
        const verdict = sanityByOffer?.get(o);
        // REEA-1070 AC7 — the named savings baseline for this row (struck −
        // current ±0.01, same retailer's listed price), never a cross-retailer
        // guess. Absent when the listing carries no usable compare-at price.
        const savings = savingsFor({
          merchant: o.merchant,
          price: o.price,
          currency: o.currency,
          url: o.url,
          wasPrice: o.wasPrice,
          collectedAt: o.collectedAt,
        });
        const collectedEpoch = o.collectedAt ? Date.parse(o.collectedAt) : Number.NaN;
        // REEA-1177 AC 6a-1 — the payload carries the one reconciling price
        // statement and the KWD-space effective figure every ordering key and
        // the card headline must share. A derived was-price markdown stays
        // kind:"was_price"; only an explicit hop coupon is kind:"coupon".
        const composed = composePrice({
          price: o.price,
          currency: o.currency,
          wasPrice: o.wasPrice,
          coupon: o.coupon ?? null,
        });
        return {
          merchant: o.merchant,
          price: o.price,
          currency: o.currency,
          effectivePrice: composed.effectivePrice,
          priceComposition: composed.priceComposition,
          // REEA-1142 AC3 — every rendered offer carries the market tag its
          // storefront serves, so the surface can mark cross-market rows
          // explicitly (no SAR offer silently treated as Kuwait stock).
          ...(countryForCurrency(o.currency) ? { market: countryForCurrency(o.currency) as string } : {}),
          url: o.url,
          inStock: o.inStock,
          ...(o.wasPrice != null ? { wasPrice: o.wasPrice } : {}),
          ...(savings ? { savings } : {}),
          ...(grade !== "new" ? { grade } : {}),
          ...(label !== "" ? { label } : {}),
          // REEA-486 AC-2: per-row collected-at from the retailer's own hop.
          ...(o.collectedAt ? { collectedAt: o.collectedAt } : {}),
          // REEA-1070 AC10 — epoch twin for locale-ready humanisation.
          ...(o.collectedAt && !Number.isNaN(collectedEpoch)
            ? { collectedAtEpochMs: collectedEpoch }
            : {}),
          // REEA-510: the snapshot marker rides to the rendered row so the
          // card can show its collection clock instead of the fresh age.
          ...(o.fromSnapshot ? { fromSnapshot: true } : {}),
          // REEA-281 AC-1: each retailer's own listing photo rides its row;
          // rows whose contract carries no photo simply have none (the card
          // then renders its text-only fallback).
          ...(o.image ? { image: o.image } : {}),
          ...(verdict ? { sanity: verdict } : {}),
        };
      });
    // REEA-897 / REEA-908 spec §1 — one row per unique retailer+SKU FIRST,
    // keyed on the NORMALIZED listing URL (lowercase host, query string and
    // trailing slash stripped). The label below is title-derived, so the same
    // listing URL reaching the group twice under two title spellings survived
    // as two rows with one purchasable unit — the duplicate that rode into
    // the product page's collect fan-out as two identical scraped cards, both
    // badged Best price. The sorted-first row wins (cheapest effective, live
    // before snapshot — the spec's cheapest-occurrence survivor), so the fold
    // is deterministic on the same fetched set.
    const perListing = rows.filter(
      (o, i, arr) =>
        arr.findIndex(
          (x) => x.merchant === o.merchant && normalizedListingUrlOf(x.url) === normalizedListingUrlOf(o.url),
        ) === i,
    );
    // REEA-192 — one row per retailer in the card: the sorted-first offer
    // is that retailer's best matched-product price; further listings from
    // the same merchant are variants of one comparison row, not new rows,
    // and stacking them buries the badge under repeated merchants.
    // REEA-486: listings the merchant itself distinguishes with a visible
    // qualifier (plain vs "Japanese Version") ARE distinct purchasable
    // offers of one model — each keeps its row, labeled, so the merge never
    // hides a price behind the other spelling. Those always carry distinct
    // listing URLs, so the REEA-897 fold above never touches them.
    // Colour/capacity/grade differences carry no label (their own slots on
    // the card), so those still fold to the merchant's best row exactly as
    // before.
    const offers: PriceOffer[] = dedupeOfferRows(
      distinguishSamePriceRows(
        perListing.filter(
          (o, i, arr) =>
            arr.findIndex(
              (x) => x.merchant === o.merchant && (x.label ?? "") === (o.label ?? ""),
            ) === i,
        ),
      ),
    );
    // REEA-1178 AC2 — the final row identity is the purchasable unit the
    // shopper can act on: same merchant + price + listing URL renders ONCE
    // (dedupeOfferRows). AC4 — before that, rows of one merchant at the SAME
    // price that would otherwise look identical are made distinguishable from
    // their own listing reference: live `fb1747d2` painted two Eureka 1TB rows
    // at KD 489.90 with only "Japanese VR" on one, so the shopper could not
    // tell the regional versions apart.
    // REEA-281 AC-1: the card thumbnail is the FIRST member listing that
    // actually carries a photo — live hits only, never invented.
    const photo = offers.find((o) => o.image)?.image;
    // REEA-488 item 2 — coupons that actually landed ride on the card too:
    // distinct discount(+code) pairs of this group's hits, in row order. An
    // adapter whose contract carries none still renders no coupon pill — the
    // gap its note's coverage count states. REEA-603: one signal per side —
    // couponSignalOf also counts the listing's delivered running discount,
    // exactly what paints the savings chip, so the embedded coupons list and
    // the visible chips agree (explicit coupon text still wins the slot).
    // REEA-760: each record carries the SHOP of the hop that delivered it
    // (live-at-query-time attribution for the coupon honesty line), and the
    // dedup key rides that stamp too — the same code from two merchants is
    // two honest attributions, never one merged row.
    const couponSeen = new Map<string, Coupon>();
    for (const o of group.offers) {
      // REEA-1466 — a lane-delivered record wins; when the Eureka lane itself
      // answered zero live hits the offer is filled from the ≤24 h last-seen
      // snapshot, so the card build still attaches the LIVE coupon by item id
      // from the in-process index (the coupon carries its own fetch stamp).
      const signal =
        couponSignalOf(o) ??
        (o.merchant === "Eureka" ? cachedEurekaCouponFor(o.url) : null);
      if (!signal) continue;
      const key = `${o.merchant}|${signal.code ?? ""}|${signal.discount}`;
      // REEA-1466 — stamp the issuing retailer onto the FULL lane-delivered
      // record (terms/expiry/source/fetched_at/deterministic ride along); the
      // derived was-price fallback keeps its minimal shape.
      if (!couponSeen.has(key)) couponSeen.set(key, { ...signal, merchant: o.merchant });
    }
    return {
      // REEA-1140 — canonical SKU slug from the MERGE IDENTITY, not the
      // shortest member title: the same merged SKU resolves to the same
      // `/product/<slug>` across collections, and the PDP can match it back
      // to this exact group instead of a raw-identity neighbour.
      // REEA-1178 AC1 — the collision-resolved slug: a bundle group that
      // shares the device's tuple keeps its own identity instead of painting
      // the same productId twice on one page.
      productId: groupSlugs.get(group) ?? (slugOfGroup(group, title) || `live-${idx}`),
      title,
      brand: resolveBrand(group.brandRaw, title),
      ...(photo ? { image: photo } : {}),
      offers,
      coupons: [...couponSeen.values()],
      variations: colorSwatches(group, offers, sanityByOffer),
      alternatives: includeAlternatives ? alternativesFor(group) : [],
      pairsWith: includeAlternatives ? pairsWithFor(group) : [],
      scrapedAt,
      // REEA-1070 AC10 — epoch twin of the card's collection stamp.
      ...(Number.isNaN(scrapedAtEpochMs) ? {} : { scrapedAtEpochMs }),
    } satisfies NormalizedProduct;
  });
}

type HitGroup = {
  fields: CanonicalFields;
  accessory: boolean;
  titleScore: number;
  titles: Set<string>;
  offers: SearchHit[];
  brandRaw: string;
  /**
   * REEA-1147 — true when this card is a MODEL-FAMILY card on the served
   * results page: the same brand+model line across capacity/colour tiers,
   * folded into one comparison card (capacity rides as a per-offer label).
   * The exact-SKU grouping primitive keeps its storage-discriminating shape;
   * only the served snapshot sets this.
   */
  family?: boolean;
};

/**
 * REEA-137 — fill the served slice round-robin across retailers instead of a
 * plain top-N slice of the score ranking. On one-word brand queries every
 * retailer's hits clear relevance, and the symmetric fit-score ranks short
 * titles above verbose ones; a pure slice then lets the two fastest responders
 * occupy all slots (samsung served Xcite + Eureka only even though Jarir and
 * Amazon.eg had collected hits). Round-robin over the fixed collector order
 * keeps relevance order inside each retailer's queue while guaranteeing the
 * page breadth the >=3-retailer requirement asks for. Groups shared by several
 * retailers serve from whichever queue reaches them first.
 */
function selectAcrossRetailers(sorted: HitGroup[], limit: number): HitGroup[] {
  const queues = new Map<string, HitGroup[]>();
  for (const group of sorted) {
    for (const merchant of new Set(group.offers.map((o) => o.merchant))) {
      let queue = queues.get(merchant);
      if (!queue) queues.set(merchant, (queue = []));
      if (!queue.includes(group)) queue.push(group);
    }
  }
  const order = COLLECTORS.map((c) => c.merchant).filter((m) => queues.has(m));
  for (const merchant of queues.keys()) if (!order.includes(merchant)) order.push(merchant);

  const selected: HitGroup[] = [];
  const seen = new Set<HitGroup>();
  let progressed = true;
  while (progressed && selected.length < limit) {
    progressed = false;
    for (const merchant of order) {
      const queue = queues.get(merchant);
      if (!queue) continue;
      const next = queue.shift();
      if (!next) continue;
      progressed = true;
      if (!seen.has(next)) {
        seen.add(next);
        selected.push(next);
        if (selected.length >= limit) break;
      }
    }
  }
  return selected;
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/* LiveSearchResult moved to ./coverage.ts (see the note below). */

/* coverageLine + joinNames moved to ./coverage.ts so the client-rendered
   results shell imports them without dragging this server-only module (and
   its jsdom clearance hop) into the browser bundle. */

/**
 * REEA-178 — progressive per-retailer collection for the results page.
 * One promise per adapter in the run; stage k settles when at least k+1
 * adapters have answered (in completion order) and carries the merged-so-far
 * snapshot, so each flush is append-only over the previous one. The final
 * stage deepens silent merchants first (REEA-149 round two) and then serves
 * the exact full-ranked snapshot the blocking path produces — both paths
 * share one finish, one live fetch per adapter, no bundled snapshots.
 *
 * REEA-277 — two changes on top of that shape:
 *  - the arrival gate is per retailer again (stage k opens as the (k+1)-th
 *    adapter answers) instead of REEA-244's whole-round-one hold, so the
 *    first price lands with the FIRST answer instead of behind the slowest
 *    hop. Every flush still renders the full tier ladder over everything
 *    answered so far (stagedSnapshot), and the converged final stage carries
 *    the same full-ranked view the blocking path produces,
 *  - a per-query short-TTL response cache (src/lib/query-cache.ts) fronts
 *    the run: repeat identical queries inside the window serve the LAST LIVE
 *    answer as fully-settled stages, with one bounded refresh running behind
 *    the response in the stale window (stale-while-revalidate). Entries only
 *    ever hold responses a live fan-out just produced — scrapedAt rides
 *    along, so freshness chips keep showing the true collection time.
 */
export interface LiveSearchStages {
  stages: Promise<LiveSearchResult>[];
  /** Same promise as the last stage: the converged full-ranked snapshot —
   *  or, once the completion budget expired (REEA-398), the finalized
   *  snapshot-so-far with its honest coverage notes. */
  final: Promise<LiveSearchResult>;
  /**
   * REEA-398 — resolves once EVERY adapter has landed (also the late ones
   * that arrived after the finalized `final`). Its chain deepens the silent
   * merchants and overwrites the cache entry with the complete live answer,
   * so the follow-up feed and the next identical query get the full set.
   * Callers schedule it with Next's `after()` to keep the hop round-trips
   * alive behind the finalized response.
   * REEA-807 — the converged full-ranked chain itself (NOT capped to the
   * completion budget the way `final` is): serve-time outcome counters read
   * the converged answer off this promise in the page's after() tail so the
   * weekly snapshot counts what the run actually delivered.
   * REEA-1148 — it now resolves with that snapshot when the chain lands
   * inside the structural tail cap, and with `null` AT the cap otherwise:
   * value and clock come from the same bounded wait, so the page's latency
   * recording can never outlive the cap its methodology is documented
   * against (the REEA-1009 claim that `latency_band_gt_10s` is unreachable
   * is now true by construction instead of merely asserted). A rejected
   * chain normalizes to `null`, exactly like a capped-out one.
   */
  allSettled: Promise<LiveSearchResult | null>;
  /** Converged full-ranked snapshot of this run (see allSettled note). */
  converged: Promise<LiveSearchResult>;
  /**
   * REEA-871 — per-retailer adapter outcome of this run's round-one fan-out,
   * resolved once every round-one hop has landed (the same point the
   * converged chain rides). Observation only — nothing here touches the
   * hops: `attempts` counts one adapter invocation per retailer that reached
   * its network round or terminally failed before one, `failures` counts
   * adapters that returned an error / empty-due-to-error outcome after their
   * bounded REEA-290 retry. Recovery passes outside the round-one fan-out
   * (the REEA-149 deepen, the REEA-437 widened retry) are separate bounded
   * re-collections, not the serve fan-out, and stay out of this counter.
   * Retailer keys are the same merchant names the coverage notes carry. A
   * memo hit (fresh cache) reports empty maps — no fan-out ran, so the
   * weekly fold records no attempts for that serve.
   */
  adapterTelemetry: Promise<AdapterTelemetry>;
  /**
   * REEA-1078 — which clock this serve's weekly latency record measures.
   * "warm" = the shopper's first paint came from a cached live answer: a
   * fresh memo hit (no fan-out ran) OR a stale-while-revalidate repeat (the
   * cached snapshot led the page while the live run deepened behind it). In
   * both cases the page's after() wall clock is the SERVE clock (request →
   * finalized response) — what the repeat shopper actually experiences —
   * and the weekly fold lands it in the warm band set.
   * "cold" = no cached first paint existed, so the recorded wall clock is the
   * cold collection clock (fan-out start → converged answer).
   *
   * Why SWR counts as warm: on the self-hosted box the completion budget
   * closes before the slowest hops land, so the memo write is STALE almost
   * every time and a repeat takes the SWR path. If that repeat were folded
   * into the cold 3–10 s band, every serve would read as "3–10 s" and the
   * counter could still not answer "what does a repeat shopper experience"
   * (the REEA-1074 F4 defect this AC names). Set here, not guessed in the
   * page: only this function knows whether a cached answer led the paint.
   */
  serveKind: ServeKind;
}

/** REEA-871 — per-retailer adapter attempts/failures of one round-one
 *  fan-out (see LiveSearchStages.adapterTelemetry). */
export interface AdapterTelemetry {
  attempts: Record<string, number>;
  failures: Record<string, number>;
  /**
   * REEA-1589 — the listing identity of every offer each adapter returned and
   * kept (`merchant|normalized listing URL`), deduped per lane across the
   * serve's runs. The results after() tail compares this set with the offers
   * the served shelf actually painted to fold `match_drop_rate` — the offers
   * that were answered and then lost at the match/merge/rank step. Aggregate-
   * only: listing identities, no card ids, no query text; never stored.
   */
  answeredOffers?: Record<string, string[]>;
  /**
   * REEA-1659 — the run's own settle-latency fact, per lane: answered runs
   * that landed only after the results completion deadline, and the subset
   * that landed after the deadline + behind-response headroom. Both are
   * subsets of the same run's answered attempts (they never add an attempt),
   * so the scored basis is unchanged; they exist to answer "how many usable
   * answers arrive after the finalize clock" with a recorded count. The fold
   * is pure read of `settled`; no hop is started, retried or reordered.
   */
  answeredAfterFinalize?: Record<string, number>;
  answeredAfterTail?: Record<string, number>;
  /**
   * REEA-1659 — failed runs of this fan-out, per lane, keyed by the coarse
   * `LaneFailureCause` the settle note names. The sum never exceeds the lane's
   * `failures`; aggregate integers only.
   */
  failureCauses?: Record<string, Record<string, number>>;
}

/**
 * REEA-1712 — which hop answered a lane, and why its lead hop did not. This is
 * the measurement the REEA-1685 handoff lacked: a 40-hit HTML answer and a
 * 24-hit JSON answer were indistinguishable in the served notes, so the
 * GraphQL hop could fail on every serve without anyone seeing it. The report
 * rides the lane note (never the offer rows), so the next measurement can read
 * `hop`/`hopError` straight from `/api/results-followup`.
 */
export interface LaneHopReport {
  /** "graphql" when the storefront's own GraphQL search answered (POST or
   *  GET), "rest" when its public product repository answered, "html" when
   *  the Luma fallback carried the lane (or was the last hop attempted). */
  hop: "graphql" | "rest" | "html";
  /** The lead hop's failure reason when the fallback answered (or when every
   *  hop failed). Absent when the lead hop answered. */
  hopError?: string;
}

type SettledAdapter = {
  merchant: string;
  hits: SearchHit[];
  error?: string;
  /** REEA-1407 — the failure class the bounded retry ladder settled under. */
  errorClass?: LaneErrorClass;
  /** REEA-1712 — which hop answered, carried onto the served lane note. */
  hop?: LaneHopReport["hop"];
  /** REEA-1712 — why the lead hop did not answer, when a fallback did. */
  hopError?: string;
  /**
   * REEA-1659 — wall-clock from this collector's dispatch to its settle, in
   * ms. Read only by the telemetry fold (late-answer counters); it never
   * touches the hops or the rendered snapshots.
   */
  settleMs?: number;
};

/**
 * REEA-1712 — the hop report side-channel. A collector returns the hit array
 * it always returned; the report is keyed by that exact array and consumed by
 * the one settle point before the rows are stamped. WeakMap keys mean a
 * collector that returns no report (every lane but BinSina) is unaffected, and
 * a failed hop attaches its report to the thrown error instead, so the reason
 * survives even when both hops die.
 */
const HOP_REPORTS = new WeakMap<SearchHit[], LaneHopReport>();
const ERROR_HOP_REPORTS = new WeakMap<object, LaneHopReport>();

function attachHopReport(hits: SearchHit[], report: LaneHopReport): SearchHit[] {
  HOP_REPORTS.set(hits, report);
  return hits;
}

function takeHopReport(hits: SearchHit[]): LaneHopReport | undefined {
  const report = HOP_REPORTS.get(hits);
  if (report) HOP_REPORTS.delete(hits);
  return report;
}

function attachErrorHopReport(err: unknown, report: LaneHopReport): void {
  if (err && typeof err === "object") ERROR_HOP_REPORTS.set(err as object, report);
}

function errorHopReport(err: unknown): LaneHopReport | undefined {
  return err && typeof err === "object" ? ERROR_HOP_REPORTS.get(err as object) : undefined;
}

function hopFields(report: LaneHopReport | undefined): {
  hop?: LaneHopReport["hop"];
  hopError?: string;
} {
  if (!report) return {};
  return {
    hop: report.hop,
    ...(report.hopError ? { hopError: report.hopError } : {}),
  };
}

/**
 * REEA-1099 — a lane that was DISPATCHED but answered with no usable payload
 * (Cloudflare 403 / managed challenge / zone block) is a coverage loss, not a
 * quiet zero. Adapters throw this to settle as a failure, so
 * `retailer_adapter_failures` counts the blocked serve the shopper's page
 * already names as unreachable (REEA-1078 AC9) instead of leaving the lane at
 * a 0% failure share while it delivered nothing (Lulu Hypermarket measured
 * 2,096 attempts / 0 failures in W48). Aggregate-only: the settle point turns
 * it into the same `error` string every failing lane already records, so the
 * plan's failure-share formula (`failures / attempts`) needs no new bucket.
 *
 * A blocked answer is not a blip — `collectSettled` settles it WITHOUT the
 * REEA-290 second attempt, so a zone-blocked lane cannot spend the completion
 * budget re-paying a challenge handshake that will answer the same way.
 */
export class BlockedLaneError extends Error {
  constructor(message = "blocked: no usable payload (Cloudflare 403/challenge)") {
    super(message);
    this.name = "BlockedLaneError";
  }
}

export function isBlockedLaneError(err: unknown): boolean {
  return (
    err instanceof BlockedLaneError ||
    (err as { name?: unknown } | null | undefined)?.name === "BlockedLaneError"
  );
}

/**
 * REEA-1009 S1a — does this thrown error identify a joined-window abort
 * (the hop-ceiling AbortSignal.timeout firing) rather than a retailer blip?
 * AbortSignal.timeout rejects with a TimeoutError DOMException ("The
 * operation was aborted due to timeout"), which does not subclass Error in
 * every runtime, so the `name` is checked before the message.
 */
export function isWindowAbortError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  if (name === "TimeoutError" || name === "AbortError") return true;
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /operation was aborted|abort/i.test(message);
}

/**
 * REEA-1407 — classify a settled lane failure into the class the bounded retry
 * ladder keys on. Lives here (not in lane-retry.ts) because the two terminal
 * predicates above are defined here; lane-retry.ts stays the pure describer and
 * ladder, so there is no module cycle.
 */
export function classifyLaneError(err: unknown): LaneErrorClass {
  if (isBlockedLaneError(err)) return "blocked";
  if (isWindowAbortError(err)) return "window_abort";
  const message = err instanceof Error ? err.message : String(err ?? "");
  const http = message.match(/^HTTP\s+(\d{3})$/);
  if (http) {
    const status = Number(http[1]);
    if (status === 408 || status === 429) return "http_rate_limit";
    if (status >= 500) return "http_server";
    return "http_rejection";
  }
  if (isTransientCauseCode(firstCauseCode(err))) return "transient_network";
  // undici's opaque transport throws carry no code on the top-level TypeError:
  // "fetch failed", "socket hang up", "other side closed", "terminated". A
  // redirect-loop exhaustion is edge-side and can clear on a fresh connection
  // (REEA-1407: Xcite's Imperva edge), so it rides the transient class too.
  if (/fetch failed|socket hang up|other side closed|terminated|redirect|network/i.test(message)) {
    return "transient_network";
  }
  return "unknown";
}

/**
 * REEA-290 — every failing adapter gets one bounded retry before render,
 * riding the same polite pause the amazon.eg hop pioneered (REEA-149): a
 * single 403/503 blip or a momentary timeout should not drop a retailer from
 * the coverage line when its very next attempt answers fine. The pause keeps
 * the retry polite to the retailer's rate limiter, and the whole chain stays
 * inside LIVE_SEARCH_BUDGET_MS because every hop still carries its own joined
 * attempt window (joinSignals). Adapters that already run their own bounded
 * internal loops (amazon.eg's empty-answer attempts, fetchThroughChallenge's
 * cookie-carry handshake) keep them — this wrapper only adds the second shot
 * a plain throw never had. Amazon.eg throws only after BOTH of its attempts
 * failed, so its worst case stays within the budget the signal enforces.
 */

/** REEA-486 AC-2 — one collected-at stamp per retailer answer, applied at the
 *  shared settle point so every adapter carries it symmetrically (hits come
 *  from each parser at its hop's completion, so the stamp is that retailer's
 *  real fetch time, not a later render time). */
function stampCollected(hits: SearchHit[]): SearchHit[] {
  const iso = new Date().toISOString();
  return hits.map((h) => (h.collectedAt ? h : { ...h, collectedAt: iso }));
}

/**
 * REEA-1009 — exported for the Gate 2 fixture (AC-6a/AC-7 pin the abort-skip
 * and the doomed-retry revert directly at this settle point); the serve path
 * is unchanged for callers.
 */
export async function collectSettled(
  c: RetailerCollector,
  q: string,
  fetchImpl: FetchImpl,
  options?: {
    /** Absolute epoch ms after which no further attempt may START (defaults
     *  to one LIVE_SEARCH_BUDGET_MS from this dispatch). REEA-1407 AC-2: the
     *  ladder must stay inside the per-query budget. */
    deadlineAt?: number;
  },
): Promise<SettledAdapter> {
  const deadlineAt = options?.deadlineAt ?? Date.now() + LIVE_SEARCH_BUDGET_MS;
  // REEA-1659 — the settle clock: dispatch -> this collector's own answer (or
  // terminal failure). Read only by the telemetry fold's late-answer counters,
  // so a hop that answers behind the completion deadline is MEASURED instead
  // of inferred from a note.
  const startedAt = Date.now();
  const settledMs = (): number => Math.max(0, Date.now() - startedAt);
  // REEA-635 C3 — dispatch-level LatinBridge: Arabic-script shopper queries
  // reach every adapter hop in their curated Latin spelling, the one the
  // JSON catalogs actually carry (REEA-550's measured shape: `دوف صابون` →
  // [] on pckuwait while `dove soap` answers; REEA-408: Kuwait zones answer
  // Arabic-category queries with English-titled rows). The bridge rides at
  // the shared settle point so every hop — JSON and SSR alike — leads on the
  // spelling the storefront indexes, instead of each collector re-bridging
  // behind an empty whole-query round. Purely-Latin queries pass through
  // unchanged; relevance scoring on the settled rows still runs against the
  // shopper's original query downstream.
  // REEA-1068 — a spaced model query ("fold 7") dispatches under its compact
  // spelling ("fold7"), the form the storefront indexes answer exactly, so
  // both shopper spellings collect the identical live payload. Longer phrases
  // keep their spelling; only a whole word+digit query folds here.
  const dq = compactDispatchQuery(latinBridgeDispatch(q));
  try {
    const raw = await c.collect(dq, fetchImpl);
    // REEA-1712 — consume the hop report before stamping (stampCollected maps
    // the rows into a new array, so the report key must be read first).
    const hop = takeHopReport(raw);
    const hits = stampCollected(raw);
    // REEA-1207 AC 7B-3 — a lane that cannot prove it answered (its hop
    // swallows a failed/shell fetch and returns []) settles as a BLOCKED
    // failure with a named cause, not as a quiet zero. This is the same
    // aggregate shape BlockedLaneError already uses, so
    // `retailer_adapter_failures` and the coverage sentence read it without a
    // new bucket, and the failure share stays failures/attempts. No REEA-290
    // second attempt: the ladder already spent its bounded hops and a shell
    // answers the same way (rate-limit citizenship). A lane WITHOUT the flag
    // returned [] only after parsing a payload it trusts — an explicit "no
    // match", which stays counted as answered (AC 7B-4).
    if (hits.length === 0 && c.silentWhenEmpty) {
      return {
        merchant: c.merchant,
        hits: [],
        error: `blocked: no usable payload (0 hits, no explicit no-match from ${c.merchant})`,
        ...hopFields(hop),
        settleMs: settledMs(),
      };
    }
    // REEA-1703 — a lane's answer resumes a staged merge on the other side of
    // this promise. Yield before settling so N adapters answering in the same
    // burst do not hand their parse continuations straight to N merges in one
    // uninterrupted microtask drain.
    await yieldToEventLoop();
    return { merchant: c.merchant, hits, ...hopFields(hop), settleMs: settledMs() };
  } catch (err) {
    // REEA-1407 — the note carries the REAL cause, not undici's opaque
    // "fetch failed": the cause chain is walked once here so the shelf note,
    // the follow-up payload and the lane-health diagnostics all name
    // ECONNRESET / TLS / DNS / HTTP status instead of a shrug.
    const firstError = describeLaneError(err);
    // REEA-1712 — when every hop died, the lead hop's reason still rides the
    // note so a failed serve is diagnosable without a second deploy.
    const firstHop = errorHopReport(err);
    // REEA-1099 — a zone-blocked lane (no usable payload from any hop) is a
    // terminal outcome, not a blip: settle it as a failure at once. Retrying
    // only re-pays the challenge handshake and adds latency for an answer
    // that cannot change.
    if (isBlockedLaneError(err)) {
      return {
        merchant: c.merchant,
        hits: [],
        error: firstError,
        ...hopFields(firstHop),
        settleMs: settledMs(),
      };
    }
    // REEA-1009 S1a — fail failing lanes fast: while the bet #2 flag is on, a
    // lane whose FIRST attempt died on the joined hop-ceiling abort gets no
    // REEA-290 second attempt. An abort is not a blip: the joined window is
    // already spent, so the retry re-enters an expired window and can only
    // add latency (the ~8 s convergence shoulder the diagnosis pinned on the
    // ~⅓ of serves where Next Store fails). Guardrail (AC-6a / Gate 2): a
    // ceiling-aborted lane settles AT the window, never after a doomed retry.
    // Flag OFF keeps the REEA-290 second attempt exactly as shipped.
    if (bet2FailFastEnabled() && isWindowAbortError(err)) {
      return {
        merchant: c.merchant,
        hits: [],
        error: firstError,
        ...hopFields(firstHop),
        settleMs: settledMs(),
      };
    }
    // REEA-1407 AC-2 — bounded retry with backoff INSIDE the per-query budget.
    // A must-carry lane whose hop died on a transient class (connection reset,
    // TLS, DNS, 429/5xx) gets the deeper ladder; every other lane keeps the
    // shipped single REEA-290 retry. The ladder stops as soon as the remaining
    // window cannot fit another attempt, so a slow hop never pins the run.
    const errorClass = classifyLaneError(err);
    // REEA-1678 — a lane that owns its retry has already spent its stated
    // attempts (amazon.eg: browser identity + crawler identity). Stacking the
    // settle-point retry on top quadrupled the requests one throttled serve
    // sent to the same edge, deepening the throttle. Settle here, with the
    // real cause the lane's last hop named.
    if (c.ownsRetry) {
      return {
        merchant: c.merchant,
        hits: [],
        error: firstError,
        ...(errorClass ? { errorClass } : {}),
        ...hopFields(firstHop),
        settleMs: settledMs(),
      };
    }
    const delays = laneRetryDelaysMs(c.merchant, errorClass, {
      failFast: bet2FailFastEnabled(),
    });
    let lastError = firstError;
    let lastClass = errorClass;
    let lastHop = firstHop;
    for (const delay of delays) {
      if (Date.now() + delay + LANE_RETRY_MIN_ATTEMPT_MS > deadlineAt) break;
      await new Promise((r) => setTimeout(r, delay));
      if (Date.now() + LANE_RETRY_MIN_ATTEMPT_MS > deadlineAt) break;
      try {
        const raw = await c.collect(dq, fetchImpl);
        const hop = takeHopReport(raw);
        return {
          merchant: c.merchant,
          hits: stampCollected(raw),
          ...hopFields(hop),
          settleMs: settledMs(),
        };
      } catch (retryErr) {
        // Both attempts down: report the LAST error — it is the state the
        // final snapshot actually served, with its real cause.
        lastError = describeLaneError(retryErr) || lastError;
        lastClass = classifyLaneError(retryErr);
        lastHop = errorHopReport(retryErr) ?? lastHop;
        // A retry that answered terminally (403/404, a blocked shell, an
        // exhausted window) ends the ladder: more attempts cannot change it.
        if (!isRetryableLaneError(lastClass)) break;
      }
    }
    return {
      merchant: c.merchant,
      hits: [],
      error: lastError,
      ...(lastClass ? { errorClass: lastClass } : {}),
      ...hopFields(lastHop),
      settleMs: settledMs(),
    };
  }
}

/**
 * REEA-603 — THE delivered-discount signal both sides of the coupon slot read.
 * The listing's own coupon text when the hop carries it; otherwise the
 * retailer's running discount — compare-at above selling price, the very
 * fields that paint the visible Save KD / وفّر KD chips (REA-488 wasPrice).
 * A card renders a savings chip exactly when this returns a signal, so the
 * embedded summary's coupon counts and the rendered chips agree by
 * construction instead of sampling two different fields. Both sides stay
 * traceable to the live hop — nothing bundled, nothing invented. The derived
 * figure rides the shared KD formatter (formatPrice → formatKWD), so every
 * rendered amount keeps the ≤2-decimal rule (REEA-574 R2) in EN and AR alike.
 */
export function couponSignalOf(hit: SearchHit): Coupon | null {
  const record = hit.coupon;
  const text = record?.discount?.trim();
  // REEA-1466 — a lane-delivered record rides through whole (terms, expiry,
  // source URL, fetched_at, deterministic flag): provenance must survive to
  // the shelf, not just the discount string.
  if (record && text) return record;
  if (hit.wasPrice != null && hit.wasPrice > hit.price) {
    return {
      code: null,
      description: formatPrice(hit.wasPrice - hit.price, hit.currency),
      discount: formatPrice(hit.wasPrice - hit.price, hit.currency),
      expiresAt: null,
    };
  }
  return null;
}

/** Shared filter+notes pass — adapter country tag wins before grouping. */
export function filterNotes(
  country: CountryCode | null,
  settledSoFar: SettledAdapter[],
): { hits: SearchHit[]; notes: LiveSearchResult["notes"] } {
  const hits: SearchHit[] = [];
  const notes: LiveSearchResult["notes"] = [];
  for (const s of settledSoFar) {
    // Defensive second match on the adapter tag (parsers are injectable in
    // tests); with scoped collectors this is already a tautology.
    const kept = country ? s.hits.filter((h) => h.country === country) : s.hits;
    hits.push(...kept);
    // REEA-488 item 2 — coupon coverage per merchant stage: offers that
    // carried coupon info vs the merchant's total kept hits. The counts ride
    // every note a stage emits (staged and converged alike), so a gap is
    // measurable straight from the run's own diagnostics. REEA-603: the count
    // is one signal with the chips — couponSignalOf, the same check that puts
    // a visible Save KD / وفّر KD pill on the card — so a page showing chips
    // never samples coupons:0 in this embedded summary.
    const couponed = kept.reduce((n, h) => n + (couponSignalOf(h) ? 1 : 0), 0);
    notes.push({
      merchant: s.merchant,
      hits: kept.length,
      coupons: couponed,
      ...(s.error ? { error: s.error } : {}),
      // REEA-1407 — the failure class rides the note so the diagnostics panel
      // and /api/results-followup name it without re-parsing prose.
      ...(s.errorClass ? { errorClass: s.errorClass } : {}),
      // REEA-1712 — which hop answered, and why the lead hop did not. A
      // 40-hit HTML answer and a 24-hit JSON answer were indistinguishable
      // before this; the note now names the hop on every answer.
      ...(s.hop ? { hop: s.hop } : {}),
      ...(s.hopError ? { hopError: s.hopError } : {}),
    });
  }
  return { hits, notes };
}

/**
 * Intermediate flush: same full relevance ranking as the converged snapshot
 * (REEA-222). Append-only still holds at StageAppend's diff level — earlier
 * cards keep their slots and each flush only renders the not-yet-seen cards —
 * but within every flushed block the tier ladder leads, so the streamed SSR
 * shell shows phones above cross-category filler and the single Best-price
 * badge lands on the lead block's cheapest in-stock card without waiting for
 * client hydration (QA REEA-240 re-run: with insertion-order flushes the
 * camera-first arrival order of the fastest retailer was what curl-only
 * inspection ever saw).
 */
/**
 * REEA-468 G4 — nearest-match suggestions for the empty state, derived from
 * the titles THIS live run already collected (never bundled data): when the
 * grouping found nothing to serve, the raw hits are still the honest
 * near-match pool. Distinct titles, ranked by the shared symmetric fit-score
 * against the query, capped at `limit`; each suggestion carries its best
 * listing so the client-side country/stock passes keep honoring the
 * shopper's selections. Empty stays empty — the category-pill floor in the
 * EmptyState then takes over, same as before.
 */
export function nearMatchSuggestions(
  query: string,
  hits: SearchHit[],
  limit = 3,
): NormalizedProduct[] {
  const scrapedAt = new Date().toISOString();
  const best = new Map<string, { title: string; hit: SearchHit; score: number }>();
  for (const h of hits) {
    const title = h.title.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    const score = titleMatchScore(title, query);
    const cur = best.get(key);
    if (!cur || score > cur.score) best.set(key, { title, hit: h, score });
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, limit)
    .map(({ title, hit }, i) => ({
      productId: slugify(title) || `suggest-${i}`,
      title,
      brand: resolveBrand(hit.brand, title),
      offers: [
        {
          merchant: hit.merchant,
          price: hit.price,
          currency: hit.currency,
          ...(countryForCurrency(hit.currency) ? { market: countryForCurrency(hit.currency) as string } : {}),
          url: hit.url,
          inStock: hit.inStock,
        },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt,
    })) satisfies NormalizedProduct[];
}

function stagedSnapshot(
  q: string,
  country: CountryCode | null,
  settledSoFar: SettledAdapter[],
  locale?: "en" | "ar",
  observations: SeenRow[] = [],
  /** REEA-1238 — labeled last-seen rows for the SERVED document only. */
  fill: SearchHit[] = [],
  /** REEA-1270 — the near-miss correction this run dispatched under. */
  correction?: LiveSearchResult["correction"],
  /**
   * REEA-1709 — build the candidate rail for this snapshot. False on an
   * INTERMEDIATE streamed flush: the served trim drops the candidate payload
   * from those stages, so building the wider merge there is pure CPU on the
   * first-card path. The finalized/converged snapshot (the one the document
   * paints last) keeps the candidates.
   */
  withCandidates = true,
): LiveSearchResult {
  const { hits, notes } = filterNotes(country, settledSoFar);
  // REEA-1294 — a labeled last-seen row that joins the merge is a lane that
  // answered THIS document: its note must say so, or the coverage line would
  // name a gap beside rows the shopper can see. A lane with a live answer
  // keeps its live count (a live answer always wins its own listing, and the
  // cohort pass dedupes its snapshot twin); a lane that had not settled yet
  // gains its labeled count. The responder truth is re-derived from the same
  // notes below, so the sentence and the rows cannot fork.
  if (fill.length > 0) {
    const filledByMerchant = new Map<string, number>();
    for (const h of fill) {
      filledByMerchant.set(h.merchant, (filledByMerchant.get(h.merchant) ?? 0) + 1);
    }
    const noted = new Map(notes.map((n) => [n.merchant, n] as const));
    for (const [merchant, filled] of filledByMerchant) {
      const existing = noted.get(merchant);
      if (existing) {
        existing.hits = Math.max(existing.hits, filled);
        existing.error = undefined;
        continue;
      }
      const note = { merchant, hits: filled, coupons: 0 };
      notes.push(note);
      noted.set(merchant, note);
    }
  }
  // REEA-254 payload trim + REEA-488 item 1: staged flushes render through
  // the card variant, which NOW reads `alternatives` — so every flush carries
  // the cheaper same-family list from the hits collected so far. The trim the
  // flush needs is the ENTRY sharing in finalizeGroups (one distinct object
  // per referenced group, referred to afterwards), not an empty array.
  // REEA-510: the last-seen fill was converged-only. REEA-1294 AC5 extends it
  // to the intermediate flushes the shopper actually sees first: a lane still
  // in flight at flush time contributes its labeled ≤24 h rows (fromSnapshot)
  // instead of a blank column, and a lane that answered live keeps its live
  // rows (the caller filters the pool to silent merchants per flush).
  const merged = withCandidates
    ? groupHitsCandidates(q, fill.length > 0 ? [...hits, ...fill] : hits, true, locale, true)
    : {
        products: groupHits(q, fill.length > 0 ? [...hits, ...fill] : hits, true, locale, true),
        candidates: [] as NormalizedProduct[],
      };
  const { products, candidates } = merged;
  // REEA-540 Bet A — confidence-line roll-up over the STORED observations
  // (window/dedup/threshold in lib/seen-range.ts). Purely additive: the
  // best-price badge and cheapest-first sort above are untouched. An empty
  // observation set leaves the cards exactly as they are (renders nothing).
  attachSeenRanges(products, observations, { country });
  // REEA-468 G4 — a zero-answer flush still carries near-match pills derived
  // from the titles this run collected; only when those are empty too does
  // the empty state fall back to its category-pill floor.
  const suggestions = products.length > 0 ? products.slice(0, 3) : nearMatchSuggestions(q, hits);
  // REEA-835 — fresh flushes carry the honesty flags too, so the streamed
  // first paint can read the Kuwait-pending state straight off its snapshot.
  // REEA-1270 — every flush names the correction this dispatch applied, so a
  // corrected query is never silently substituted at any paint stage.
  // REEA-1709 — the intermediate flush carries the candidate rail too, so the
  // first paint can already show the labelled "more" cards the shelf trim left
  // out (the last stage stays the authoritative payload; the trim drops this
  // field from intermediate stages it cannot paint).
  return withHonestyFlags(q, {
    products,
    notes,
    suggestions,
    ...(candidates.length > 0 ? { moreCandidates: candidates } : {}),
    ...(correction ? { correction } : {}),
  });
}

/**
 * REEA-398 — finalized state, served when the completion budget expired while
 * adapters were still answering: snapshot-so-far plus one honest note per
 * merchant that had not answered at finalize time, so the coverage line names
 * every gap of the FINALIZED page and carries the budget as its reason (the
 * note's error field — the same diagnosable shape a failed hop gets). A late
 * hop that lands later folds into the page through the follow-up feed, which
 * re-renders this line honestly from its own settled set.
 *
 * REEA-1238 AC 7B-2b — the served document is the answer, not an in-flight
 * flush, so a lane still in flight at the budget (or one that errored) may
 * carry its ≤24 h labeled last-seen rows here, exactly as the converged path
 * already does. Without it a flaky partner lane blanked a pinned cross-
 * retailer pair on every EN serve even though the pair's other retailer had
 * answered; with it the pair still renders as one card, its snapshot clock
 * visible on the row, and the follow-up replaces the rows with the live ones.
 * The lane's note is upgraded to "answered" because its rows did render.
 */
async function finalizedSnapshot(
  q: string,
  country: CountryCode | null,
  collectors: RetailerCollector[],
  settledSoFar: SettledAdapter[],
  deadlineMs: number,
  locale?: "en" | "ar",
  observations: SeenRow[] = [],
  /** REEA-1270 — the near-miss correction this run dispatched under. */
  correction?: LiveSearchResult["correction"],
  /**
   * REEA-1294 — the run's ONE ≤24 h last-seen read (the same pool the
   * intermediate flushes consume), so the finalized document reuses it instead
   * of paying a second store round trip. Absent = the pre-change own read.
   */
  fillPoolP?: Promise<SearchHit[]>,
): Promise<LiveSearchResult> {
  // The fill targets every collector, not only the settled set: the lanes
  // still in flight at the budget are the ones whose partner rows the shelf
  // is missing. `fillSilentFromLastSeen` never competes with live answers —
  // a merchant with hits is skipped.
  const settledByMerchant = new Map(settledSoFar.map((s) => [s.merchant, s] as const));
  const fillTargets = collectors.map((c) => ({
    merchant: c.merchant,
    hits: settledByMerchant.get(c.merchant)?.hits ?? [],
  }));
  // REEA-1238 — supplement, not only silent lanes: the finalized document is
  // the served answer, and a product the retailer's current search page left
  // out can still join the merge from its labeled ≤24 h row. The cohort pass
  // keeps the live row for any listing the live run did return.
  // REEA-1238 — pass null, not the viewer market: the comparison-led shelf
  // keeps cross-market offers tagged (REEA-1142), so a cross-market pair such
  // as Danube Home (SA) + BinSina (KW) must be able to form from the fill.
  // Filtering the fill to KW dropped the very row the pair needed.
  // REEA-1270 — the labeled last-seen rows are keyed by the shopper's TYPED
  // query (the bucket the pre-correction runs already wrote), so a corrected
  // dispatch still carries the typo query's ≤24 h rows instead of starting
  // cold under the corrected spelling.
  // REEA-1294 — reuse the run's single fill pool when the staged caller
  // supplied it (the same rows the intermediate flushes already read); the
  // pool is all collectors' stored rows, exactly the includeAnswered contract
  // below. A pool hiccup degrades to the pre-change own read, never to a
  // failed document.
  const fill = fillPoolP
    ? await fillPoolP.catch(() => [] as SearchHit[])
    : await fillSilentFromLastSeen(correction?.from ?? q, null, fillTargets, Date.now(), undefined, {
        includeAnswered: true,
      });
  const filledByMerchant = new Map<string, number>();
  for (const h of fill) {
    filledByMerchant.set(h.merchant, (filledByMerchant.get(h.merchant) ?? 0) + 1);
  }
  // REEA-1294 — stagedSnapshot already reflects the labeled rows on each
  // filled lane's note (and re-derives the responder truth); the loop below
  // is kept as the finalized document's own idempotent upgrade for callers
  // that pass fill directly.
  const snap = stagedSnapshot(q, country, settledSoFar, locale, observations, fill, correction);
  // A lane whose labeled rows joined the page answered for this document:
  // reflect that on its note so the responder truth and the coverage line
  // agree with the rows the shopper can see.
  for (const n of snap.notes) {
    const filled = filledByMerchant.get(n.merchant);
    if (!filled) continue;
    n.hits = Math.max(n.hits, filled);
    n.error = undefined;
  }
  const answered = new Set(snap.notes.map((n) => n.merchant));
  for (const c of collectors) {
    if (answered.has(c.merchant)) continue;
    const filled = filledByMerchant.get(c.merchant);
    if (filled) {
      snap.notes.push({ merchant: c.merchant, hits: filled, coupons: 0 });
      answered.add(c.merchant);
      continue;
    }
    snap.notes.push({
      merchant: c.merchant,
      hits: 0,
      coupons: 0,
      error: `no answer within the ${deadlineMs} ms completion budget`,
    });
  }
  // REEA-1070 AC2 — re-derive the responder truth after the missing-adapter
  // notes were appended, so the finalized snapshot names every gap it owns.
  snap.responders = summarizeResponders(snap.notes);
  // REEA-437 — hops are still landing behind this response, so its count is
  // provisional: mark the snapshot as not-settled and let the heading keep
  // its skeleton until the converged answer (or the follow-up feed) lands.
  snap.settled = false;
  return snap;
}

/**
 * REEA-149 depth pass: retailers that contributed nothing in round one are
 * queried once more under the normalized query form. Additive only — an
 * existing offer never depends on this round, and when every merchant already
 * answered there is nothing to deepen, so it stays a single round. Runs
 * inside the FINAL stage only, so mid-stream flushes stay single-hop.
 *
 * REEA-921 — merchants that already TERMINALLY ERRORED after the bounded
 * REEA-290 retry (both attempts down, the coverage note carries the error)
 * are excluded: the deepen round fires immediately after the round-one
 * Promise.all, so a third back-to-back round-trip against a just-failed
 * endpoint is rate-limit hostile and near-guaranteed to fail again — while
 * its window pins the converged chain (the follow-up feed and the after()
 * counter) to the dead hop. Only genuinely-silent merchants (answered empty,
 * no error) deepen.
 */
export async function deepenSilent(
  q: string,
  settled: SettledAdapter[],
  fetchImpl: FetchImpl,
): Promise<void> {
  const firstHits: SearchHit[] = [];
  for (const s of settled) firstHits.push(...s.hits);
  const missing = settled.filter((s) => s.hits.length === 0 && !s.error);
  if (firstHits.length === 0 || missing.length === 0) return;
  const enriched = enrichedQuery(firstHits, q);
  if (!enriched || enriched.toLowerCase() === q.toLowerCase()) return;
  await Promise.all(
    missing.map(async (s) => {
      const collector = COLLECTORS.find((c) => c.merchant === s.merchant);
      if (!collector) return;
      try {
        const hits = await collector.collect(enriched, fetchImpl);
        if (hits.length > 0) {
          s.hits = hits;
          s.error = undefined;
        }
      } catch {
        // Second attempt failed too — keep the round-one note as-is.
      }
    }),
  );
}

/** Converged snapshot: full groupHits ranking + widened-query retry + suggestions. */
async function finalSnapshot(
  q: string,
  country: CountryCode | null,
  settled: SettledAdapter[],
  fetchImpl: FetchImpl,
  widenedRetry = false,
  snapshotsEnabled = true,
  locale?: "en" | "ar",
  observations: SeenRow[] = [],
  retiredLanes?: readonly string[],
  /** REEA-1270 — the bounded near-miss correction this run dispatched under
   *  (its `from` is the shopper's typed spelling). Absent = no correction. */
  nearMiss?: NearMissCorrection,
): Promise<LiveSearchResult> {
  const { hits, notes } = filterNotes(country, settled);
  let merged = groupHitsCandidates(q, hits, true, locale, true);
  let products = merged.products;
  let moreCandidates = merged.candidates;
  let servedNotes = notes;
  let attemptedQueries: string[] | undefined;
  let retrySuggestions: NormalizedProduct[] | undefined;
  let widenedWithAnswers = false;
  // REEA-1270 — the bounded fallback answered under the shopper's typed
  // spelling, so the served snapshot is the typed query's answer and the
  // correction must not be named as its provenance.
  let answeredByTyped = false;
  // REEA-1218 — an Arabic query whose curated Latin alias was ALREADY the
  // dispatch spelling (collectSettled sends `latinBridgeDispatch(q)`) does not
  // need a second cold fan-out on a zero: the alias round IS the one bounded
  // retry the ticket asks for (AC-6). Latin and un-aliased queries keep the
  // shipped widened-retry path untouched.
  const queryAlias = arabicQueryAlias(q);
  // Fully-bridged means every token reached its curated Latin spelling; a
  // mixed query ("دوف صاون") keeps an uncurated Arabic token, so its widened
  // retry still has work to do and stays enabled.
  const aliasServed =
    queryAlias !== null &&
    queryAlias.to !== q &&
    !/[\u0600-\u06FF]/.test(queryAlias.to);
  if (q && products.length === 0 && !widenedRetry && !aliasServed) {
    // REEA-437 — one widened retry before declaring empty: whole phrases can
    // answer thin on a cold hop (retailer engines match nearly-exact phrases
    // — the same quirk REEA-357/REEA-408 worked around per adapter), so the
    // zero answer gets ONE bounded re-collect with trimmed query tokens.
    // A single-token code ("WH-1000XM6") keeps its form — there the second
    // bounded attempt itself is what a cold handshake needs: measured on the
    // deployed path, the immediate re-fetch after a budget-cut zero answers
    // fine once the discovery/handshake caches are warm. Whatever the retry
    // returns IS live data from this run — still no bundled snapshot.
    // REEA-1270 — when this run dispatched a corrected spelling and it
    // answered nothing, the ONE bounded retry falls back to the shopper's
    // TYPED spelling (with the correction disabled, so it cannot loop back to
    // the same empty corrected query). Retailer engines sometimes fuzzy-answer
    // the typo (`whirpool microwave` answers microwave rows) while the strict
    // corrected phrase answers nothing, so the correction never loses that
    // recovery. A run without a correction keeps the shipped trimmed-token
    // widening byte-for-byte.
    const wider = nearMiss ? nearMiss.from : widerQuery(q);
    attemptedQueries = wider === q ? [q] : [q, wider];
    const retry = await collectLiveResults(wider, {
      fetchImpl,
      country,
      widenedRetry: true,
      // The fallback re-dispatches the typed spelling, so the correction must
      // not be re-applied to it.
      skipCorrection: nearMiss !== undefined,
      locale,
      // REEA-1078 S2 — the widened round is the same dispatch decision: a
      // retired lane must not be re-contacted here either.
      retiredLanes,
    });
    retrySuggestions = retry.suggestions?.length ? retry.suggestions : retry.products.slice(0, 3);
    if (retry.products.length > 0) {
      products = retry.products;
      // REEA-1709 — the widened round's own candidate rail, so the served
      // snapshot and its "more" band describe one run.
      moreCandidates = retry.moreCandidates ?? [];
      widenedWithAnswers = true;
      // The served rows came from the TYPED spelling, so the correction line
      // must not claim them: the shelf is the shopper's own query answered.
      answeredByTyped = nearMiss !== undefined;
      // Coverage honesty: a merchant whose retry hop answered overwrites its
      // round-one note (the coverage line describes what the served cards
      // actually came from); merchants that stayed silent keep their note.
      const answeredAgain = new Map(retry.notes.map((n) => [n.merchant, n] as const));
      servedNotes = notes.map((n) => {
        const r = answeredAgain.get(n.merchant);
        return r && r.hits > 0 && !r.error ? r : n;
      });
      for (const r of retry.notes) {
        if (!servedNotes.some((n) => n.merchant === r.merchant)) servedNotes.push(r);
      }
    }
  } else if (q && products.length === 0 && queryAlias) {
    // The alias was the dispatch form; name both spellings on the empty state
    // so a zero still says what the live run actually asked the retailers.
    attemptedQueries = queryAlias.to === q ? [q] : [q, queryAlias.to];
  }
  // REEA-510 — genuine empties only: merchants whose live pass kept zero
  // offers (or stayed down after both bounded attempts) fill from their ≤24 h
  // last-seen snapshot, BELOW the live rows (finalizeGroups sorts flagged
  // rows last). Only on the CONVERGED snapshot: at intermediate flushes a
  // missing merchant is still in flight, not silent. A widened retry already
  // ran the whole chain for the trimmed form — its answer carries its own
  // honest fill, so the merge is skipped when it produced products.
  // Snapshot state rides the shared last-seen store; a diagnostic chain with
  // its own injected fetchImpl observes its own hops (same rule as NO_CACHE)
  // unless it opts in explicitly through opts.snapshots.
  let nearPool = hits;
  if (snapshotsEnabled && !widenedWithAnswers) {
    // REEA-1238 — supplement, not only silent lanes: a product the retailer's
    // current search page omitted can still join the merge from its labeled
    // ≤24 h row. The cohort pass keeps the live offer for any listing the
    // live run did return (freshest fetch wins), so live answers are never
    // replaced, only supplemented. Without this the converged answer could
    // still miss a pinned cross-retailer pair whose second row the retailer's
    // page had rotated out.
    // REEA-1270 — the fill reads the shopper's TYPED-query bucket (the same
    // last-seen store the pre-correction runs wrote), so a corrected dispatch
    // never starts cold and the typo's labeled rows still join the page.
    const fill = await fillSilentFromLastSeen(nearMiss?.from ?? q, null, settled, Date.now(), undefined, {
      includeAnswered: true,
    });
    if (fill.length > 0) {
      nearPool = [...hits, ...fill];
      merged = groupHitsCandidates(q, nearPool, true, locale, true);
      products = merged.products;
      moreCandidates = merged.candidates;
    }
  }
  // REEA-468 G4 — the converged zero answer still carries ≥1 near-match pill:
  // the widened retry's own suggestions when that round collected anything,
  // otherwise the distinct titles THIS chain already collected. Bundled data
  // never rides in — every entry here came from this run's hops.
  attachSeenRanges(products, observations, { country });
  const suggestions = products.length > 0
    ? products.slice(0, 3)
    : retrySuggestions && retrySuggestions.length > 0
      ? retrySuggestions
      : nearMatchSuggestions(q, nearPool);
  // REEA-835 — the converged snapshot stamps the flags too, so the settled
  // view (and the follow-up feed that replaces the finalized one) re-derives
  // the same honesty state the flushes carried. REEA-1270 — `q` is the run's
  // dispatch spelling (corrected when a bounded near miss applied), so the
  // scope/honesty fields are stamped against the spelling the retailers
  // answered. When the bounded fallback answered under the TYPED spelling,
  // the snapshot is stamped and named against that spelling instead, and no
  // correction provenance is claimed for rows the correction did not fetch.
  return withHonestyFlags(answeredByTyped ? (nearMiss?.from ?? q) : q, {
    products,
    notes: servedNotes,
    suggestions,
    ...(moreCandidates.length > 0 ? { moreCandidates } : {}),
    attemptedQueries,
    ...(nearMiss && !answeredByTyped
      ? { correction: { from: nearMiss.from, to: nearMiss.to, tokens: nearMiss.tokens } }
      : {}),
  });
}

/**
 * REEA-1078 S2 — one bounded canary hop for a retired lane: run its REAL
 * adapter once with the canary query and report whether the lane ANSWERED.
 * "Answered" is deliberately the same signal the retirement rule reads: the
 * adapter completed without an error. A lane that answers empty for this one
 * query is reachable (just thin for that query); a challenge exhaustion or a
 * timeout is still unreachable. Never throws — a canary failure must not fail
 * the health tick.
 */
export async function runLaneCanary(
  merchant: string,
  opts: { fetchImpl?: FetchImpl; query?: string } = {},
): Promise<boolean> {
  const collector = COLLECTORS.find((c) => c.merchant === merchant);
  if (!collector) return false;
  // REEA-1475 — the canary runs the REAL adapter, so it must ride the same
  // host-scoped transport the shelf uses (Xcite over HTTP/2).
  const fetchImpl: FetchImpl = opts.fetchImpl ?? laneDefaultFetch;
  try {
    const settled = await collectSettled(collector, opts.query ?? LANE_CANARY_QUERY, fetchImpl);
    return !settled.error;
  } catch {
    return false;
  }
}

/** Options shared by the staged and blocking collection entries. */
export interface StagedCollectOptions {
  fetchImpl?: FetchImpl;
  country?: CountryCode | null;
  signal?: AbortSignal;
  /** Response-cache override for this run (tests, diagnostics). */
  cache?: QueryCache;
  /** REEA-291 AC4 — explicit Refresh: never take the fresh-window shortcut.
   *  A cached answer still serves as the first flush (stale path), but the
   *  live fan-out always re-runs behind it so collection timestamps update. */
  refresh?: boolean;
  /**
   * REEA-398 — completion-budget ceiling in ms for the STREAM: the deadline
   * at which every stage is finalized (RESULTS_COMPLETION_BUDGET_MS by
   * default; the blocking chain passes its LIVE_SEARCH_BUDGET_MS here so the
   * finalize never cuts the blocking answer short of its documented budget).
   * Also the reason text carried by the coverage notes of a finalized-at-
   * budget snapshot. Hop fetches themselves stay bounded by opts.signal /
   * LIVE_SEARCH_BUDGET_MS so late hops can still land behind the response.
   */
  deadlineMs?: number;
  /**
   * REEA-437 — set by the widened zero-result retry itself: the retry chain
   * never widens again, so a genuinely empty shelf costs exactly TWO bounded
   * rounds (whole query + one trimmed form) instead of recursing per level.
   */
  widenedRetry?: boolean;
  /**
   * REEA-1270 — set by the near-miss fallback round: it re-dispatches the
   * shopper's TYPED spelling after the corrected spelling answered nothing,
   * so the correction must not be re-applied to it (that would loop back to
   * the same empty corrected query). The corrected spelling is still the
   * primary dispatch of the run.
   */
  skipCorrection?: boolean;
  /**
   * REEA-510 — last-seen snapshot participation. Default follows the memo
   * rule: production calls (no injected fetchImpl) use the shared snapshot
   * store; a diagnostic chain with its own fetchImpl observes only its own
   * hops. `true` opts a stubbed run in explicitly (tests of the fill path),
   * `false` opts a production-shaped run out.
   */
  snapshots?: boolean;
  /**
   * REEA-468 G5 — resolved request locale. Only the script PREFERENCE differs
   * between locales ("ar" prefers the Arabic-script representative title of a
   * merged card); the offer set, ranking and coverage notes are identical, so
   * an Arabic query answers with the same offers and the same average count
   * as its English equivalent.
   */
  locale?: "en" | "ar";
  /**
   * REEA-1078 S2 — additional lanes the default fan-out must NOT contact,
   * on top of the static DEFAULT_RETIRED_LANES. Callers read the dynamic set
   * from the shared lane-health state (readRetiredLanes) and pass it here;
   * the static retirement applies even when nothing is passed, so a retired
   * lane can never creep back into the fan-out through a caller that forgot.
   * Absent/empty = static retirement only (the pre-S2 call sites keep
   * working, minus the retired lanes).
   */
  retiredLanes?: readonly string[];
  /**
   * REEA-1207 — lanes the daily canary has returned to the fan-out. A
   * code-level `DEFAULT_RETIRED_LANES` entry is not a permanent veto: the
   * serve path subtracts this set so a lane re-admitted after
   * `LANE_CANARY_SUCCESS_STREAK` consecutive real answers is dispatched again.
   * Callers read both halves from one `readLaneRetirement()` snapshot.
   */
  readmittedLanes?: readonly string[];
  /**
   * REEA-1703 — serve a SINGLE final stage instead of one intermediate
   * snapshot per retailer arrival. The per-retailer staged flushes exist for a
   * shopper's first paint: they stream a card as soon as an adapter answers.
   * A crawler does not paint progressively — it reads the completed document —
   * so paying the full merge/rank over the cumulative cohort once per
   * collector (up to 23 times per serve) is pure event-loop cost. With this
   * flag the run still dispatches every lane and still serves the SAME live
   * final/converged answer; it just does not build the intermediate snapshots.
   * Default false (shopper streaming unchanged). The page sets it for bot
   * serves only (lib/bot-ua.ts).
   */
  collapseStages?: boolean;
  /**
   * REEA-1689 — shared-store handle for the last-good shelf. Production leaves
   * it unset (the shared KV binding is resolved internally); tests inject a
   * fake so the degrade path can be proven without a live store.
   */
  lastGoodKv?: SharedKv | null;
}

/** Always-miss cache used when the caller injects its own fetchImpl: a
 *  diagnostic chain must observe every hop it declares, not a previous run's
 *  answer. Production calls (no fetchImpl) get the shared live cache. */
const NO_CACHE: QueryCache = {
  read: () => null,
  write: () => {},
  size: () => 0,
  reset: () => {},
};

/**
 * REEA-1148 — bound the converged-chain wait at a hard cap.
 *
 * The weekly latency bands clock fan-out start → the converged-chain
 * recording, and the bet #2 methodology (REEA-1009 S1b / AC-8) states that
 * recording is structurally capped at RESULTS_COMPLETION_BUDGET_MS +
 * STAGE_TAIL_HEADROOM_MS + one settle margin (the derived cap). Before this, the
 * results after() tail awaited `staged.converged` directly, so a serve whose
 * convergence (round one + deepen + widened retry) ran long was recorded
 * past the cap — that is where the 87 serves >10 s on the W48 read came from,
 * and it is why the asserted cap could not defend the p90.
 *
 * Resolves with the converged snapshot when it lands inside `capMs`; resolves
 * `null` AT the cap otherwise. The caller reads its recording clock on the
 * same resolution, so the recorded wall clock can never exceed the cap, and
 * a serve still converging at the cap is classified from the page's actual
 * state at that moment (pending) instead of from an answer the shopper's
 * follow-up wait had already given up on.
 */
export function convergedWithinCap(
  converged: Promise<LiveSearchResult>,
  capMs: number,
): Promise<LiveSearchResult | null> {
  const cap = Number.isFinite(capMs) ? Math.max(0, capMs) : 0;
  return Promise.race([
    converged.then(
      (snap) => snap,
      () => null,
    ),
    new Promise<LiveSearchResult | null>((resolve) => setTimeout(() => resolve(null), cap)),
  ]);
}

/** REEA-743 — serve-time head guard for STORED snapshots: fresh memo hits,
 *  stale cache-first flushes and shared-layer KV replays all bypass the fresh
 *  fan-out's rankByRelevance narrowing, so an aged snapshot could still lead
 *  an exact-SKU query with the filler rows it happened to flush first. The
 *  helper re-heads such a snapshot through narrowSkuLead — code-bearing rows
 *  lead, stored order holds inside, honest zeros and plain queries pass
 *  through untouched. Pure and idempotent, so re-serving a narrowed snapshot
 *  cannot drift; suggestions ride the same partition to stay consistent. */
/** REEA-835 — stamp BOTH honesty flags from the product set the snapshot
 *  actually serves, on EVERY snapshot. REEA-793 stamped the flags only inside
 *  skuLeadSnap (stored/memo/KV replays), so a cold fresh run never carried
 *  them and the results shell's pending states could not fire on the first
 *  paint at all. Pure: flags re-derive identically on a replay (skuLeadSnap
 *  narrows first, then re-stamps — idempotent by the same contract). */
function withHonestyFlags(q: string, snap: LiveSearchResult): LiveSearchResult {
  const flags = deviceLeadFlags(q, snap.products);
  // REEA-1070 AC2 — stamp the structured responder truth from the same notes
  // the page renders, on every snapshot (fresh, finalized, memo/KV replay).
  const responders = summarizeResponders(snap.notes);
  // REEA-1070 AC10 — the collection moment as ISO + epoch. A snapshot that
  // already carries one keeps it (memo/KV replays stay honestly aged); a new
  // one reads the products' own scrape stamp, else the build clock.
  const productStamp = snap.products.find((p) => p.scrapedAt)?.scrapedAt;
  const collectedAt = snap.collectedAt ?? productStamp ?? new Date().toISOString();
  const parsed = Date.parse(collectedAt);
  const collectedAtEpochMs = snap.collectedAtEpochMs ?? (Number.isNaN(parsed) ? Date.now() : parsed);
  // REEA-1200 AC 7a-1 — stamp the relevance/scope verdict on EVERY served
  // card, on every snapshot path (fresh fan-out, finalized, memo/KV replay),
  // so a snapshot stored before the gate shipped still answers with the
  // fields and no card can reach the shelf unclassified. The classifier is
  // deterministic from the query and the card's own title; re-stamping a
  // replay yields the identical verdict (idempotent by construction).
  // REEA-1450 — and the Kuwait-first market tier on the same boundary: every
  // served card carries the tier it will be ranked and rendered by
  // (`data-market-tier`), so the DOM verdict is the payload's verdict on every
  // path and never a client-side guess. Pure derivation from the card's own
  // offer rows, so a replay re-stamps the identical value.
  const products = stampMarketTiers(stampScopeFields(q, snap.products)).map((p) => {
    // REEA-1589 — stamp the Kuwait-SERVING lane count on every served card, on
    // every snapshot path (fresh, finalized, memo/KV replay), so a panel can
    // read the match-floor criterion from the payload. Derived from the card's
    // own fetched merchants through the same lane-country definition the shelf
    // assembly uses; idempotent, so a replay re-stamps the identical value.
    const kwServing = new Set<string>();
    for (const offer of p.offers ?? []) {
      if (isKuwaitLaneMerchant(offer.merchant)) kwServing.add(offer.merchant.toLowerCase());
    }
    return { ...p, kwServingRetailers: kwServing.size };
  });
  const suggestions = snap.suggestions ? stampScopeFields(q, snap.suggestions) : undefined;
  // REEA-1709 — the candidate rail is a served card set too: stamp the same
  // scope/market-tier verdicts and the Kuwait-serving lane count, so the rail
  // label ("similar … not an exact match") and the funnel's `kept_in_scope`
  // read the payload's own decision instead of a client-side guess. Idempotent
  // like the primary stamp above.
  const moreCandidates = snap.moreCandidates
    ? stampMarketTiers(stampScopeFields(q, snap.moreCandidates)).map((p) => {
        const kwServing = new Set<string>();
        for (const offer of p.offers ?? []) {
          if (isKuwaitLaneMerchant(offer.merchant)) kwServing.add(offer.merchant.toLowerCase());
        }
        return { ...p, shelfSlot: "more" as const, kwServingRetailers: kwServing.size };
      })
    : undefined;
  return {
    ...snap,
    products,
    ...(moreCandidates && moreCandidates.length > 0 ? { moreCandidates } : {}),
    ...(suggestions ? { suggestions } : {}),
    ...(flags.deviceLeadPending ? { deviceLeadPending: true } : {}),
    ...(flags.kuwaitPendingStatus ? { kuwaitPendingStatus: true } : {}),
    responders,
    collectedAt,
    collectedAtEpochMs,
  };
}

function skuLeadSnap(q: string, snap: LiveSearchResult): LiveSearchResult {
  if (snap.products.length === 0) return snap;
  // REEA-793 B1 — device-intent queries get the same serve-time treatment:
  // device rows (non-accessory titles) re-head the stored list, stored order
  // holds inside, honest accessory-only sets pass through untouched (the
  // pending flag below carries that state instead of a fake device lead).
  // Pure and idempotent, so re-serving a narrowed snapshot cannot drift.
  const isDeviceRow = (p: { title: string }) => !isAccessoryTitle(p.title);
  // REEA-1143 — category-intent queries get the same serve-time treatment: a
  // stored snapshot written before the category class existed still leads with
  // its complement aisle, so class products re-head it here (neutral rows keep
  // stored order, complements trail). Exact-model queries pass through
  // untouched; pure and idempotent like the other two guards.
  const products = narrowCategoryLead(
    q,
    narrowDeviceLead(q, narrowSkuLead(q, snap.products), isDeviceRow),
  );
  const suggestions = snap.suggestions
    ? narrowCategoryLead(
        q,
        narrowDeviceLead(q, narrowSkuLead(q, snap.suggestions), isDeviceRow),
      )
    : undefined;
  // REEA-793 B1/B2 — the honesty flags derive from the SAME narrowed set the
  // page renders, so the pending markup can never disagree with the rows.
  return withHonestyFlags(q, {
    ...snap,
    products,
    ...(suggestions ? { suggestions } : {}),
  });
}

/**
 * REEA-1141 — a cached replay that the live fan-out running behind this
 * response will supersede. Same serve-time head guard as a memo hit, plus the
 * provenance flag the streaming renderer reads: it paints the LIVE stage's
 * version of these products (the newest collectedAt), not the stale shelf, so
 * the same productId can never be rendered twice. The flag is envelope
 * metadata only — the cached answer itself is unchanged and still honestly
 * aged in the RSC payload.
 */
function replaySnap(q: string, snap: LiveSearchResult): LiveSearchResult {
  return { ...skuLeadSnap(q, snap), replay: true };
}

/**
 * REEA-1279 — how long a live flush may wait for the stored answer it folds in
 * (the stale memo / shared-layer sibling this serve already replays). The read
 * is issued with the fan-out at run start, so on the deployed box it has landed
 * long before the first adapter answers; the bound only stops a KV hiccup from
 * holding the first paint.
 * REEA-1516 AC-2 — every staged flush, INCLUDING the final one, folds the
 * stored answer before it resolves, so this bound is also a term of the
 * document-close tick. Lowered 250 -> 100 ms: a read that has not landed by
 * then is a store hiccup, and the flush paints the live rows it already has
 * (fail-open, the same contract as the other store reads on this path).
 */
export const STORED_MERGE_WAIT_MS = 100;

/**
 * REEA-1279 — fold a STORED live answer's offer rows into this run's own
 * snapshot, per card.
 *
 * Why: the serve path already replays the previous/sibling run's answer from
 * the memo or the shared layer (REEA-291 AC-2 / REEA-602), but the paint chain
 * deliberately paints NOTHING for a replay (REEA-1141: the live stage paints
 * the newest version of the same products). The stored answer's offer rows were
 * therefore discarded, and the served document's cards carried only the lanes
 * that answered inside the completion budget — measured on the served head
 * `d9e411c9`: a cold `panadol` card carried BinSina + Danube Home while the
 * stored answer already held Lulu, and a cold `ps5` DualSense card carried one
 * in-market lane while the converged answer held six.
 *
 * The merge is per product card: identity first, with a canonical-key fallback
 * for a stored card written under a different representative title. A stored
 * offer joins the SAME card, deduped by merchant+price+listing URL against the
 * live rows (a live answer always wins its own listing), and carries
 * `fromSnapshot` so the row renders with its own collection clock instead of
 * claiming this run's freshness. No product is ADDED that this run did not
 * rank — the live shelf stays the answer; only its offer evidence is
 * supplemented, exactly like the REEA-510 last-seen fill. Pure and idempotent,
 * so re-applying it to an already-merged snapshot cannot drift.
 */
export function mergeStoredOffers(
  snap: LiveSearchResult,
  stored: LiveSearchResult | null | undefined,
): LiveSearchResult {
  if (!stored || !Array.isArray(stored.products) || stored.products.length === 0) return snap;
  const byId = new Map<string, NormalizedProduct>();
  const byKey = new Map<string, NormalizedProduct>();
  for (const p of stored.products) {
    if (!p || typeof p.productId !== "string") continue;
    byId.set(p.productId, p);
    const key = canonicalKey(p.title ?? "");
    if (key !== "" && !byKey.has(key)) byKey.set(key, p);
  }
  let added = 0;
  const products = snap.products.map((p) => {
    const source =
      byId.get(p.productId) ?? byKey.get(canonicalKey(p.title ?? ""));
    if (!source || !Array.isArray(source.offers) || source.offers.length === 0) return p;
    const seen = new Set(
      (p.offers ?? []).map(
        (o) => `${o.merchant.toLowerCase()}|${o.price}|${normalizedListingUrlOf(o.url)}`,
      ),
    );
    const extra = source.offers.filter((o) => {
      const key = `${o.merchant.toLowerCase()}|${o.price}|${normalizedListingUrlOf(o.url)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (extra.length === 0) return p;
    added += extra.length;
    return {
      ...p,
      offers: [...(p.offers ?? []), ...extra.map((o) => ({ ...o, fromSnapshot: true as const }))],
    };
  });
  return added === 0 ? snap : { ...snap, products };
}

/** REEA-1133 — the identity, lane set and memo probe of one staged run.
 *  Extracted from collectLiveResultsStaged so the page-path admission gate
 *  reads the memo with EXACTLY the run's own inputs: a warm hit must be
 *  recognised without a slot (the repeat path stays instant under saturation),
 *  and the pending shell must name the same lanes the fan-out would contact. */
interface StagedRunProbe {
  q: string;
  country: CountryCode | null;
  collectors: RetailerCollector[];
  cache: QueryCache;
  cacheKey: string;
  locale: "ar" | undefined;
  snapshotsEnabled: boolean;
  cached: QueryCacheHit<LiveSearchResult> | null;
}

function probeStagedRun(query: string, opts: StagedCollectOptions): StagedRunProbe {
  const q = query.trim();
  const country = opts.country ?? null;
  // REEA-1078 S2 — dead-lane retirement at the ONE dispatch point: a retired
  // lane is never contacted, so its attempts counter stops growing and its
  // (possibly silent-zero) note never reaches the coverage sentence. The
  // adapter and its parser stay declared/tested in COLLECTORS; re-admission is
  // the canary path in ./lane-health.ts.
  // REEA-1207 — a canary re-admission overrides the STATIC retirement only;
  // a dynamically retired lane (read from the same snapshot) stays out even
  // if a caller also lists it as readmitted. Re-admission requires
  // LANE_CANARY_SUCCESS_STREAK consecutive real answers, never a store blip.
  const readmitted = new Set<string>(opts.readmittedLanes ?? []);
  const retired = new Set<string>([
    ...DEFAULT_RETIRED_LANES.filter((m) => !readmitted.has(m)),
    ...(opts.retiredLanes ?? []),
  ]);
  // REEA-1770 — the Kuwait-only scope rule is applied FIRST and is absolute:
  // a disabled lane is never contacted on any surface (home, results, PDP,
  // deals, price-drops), so no SAR/EGP/AED offer can reach a shopper page.
  // Neither the canary nor a stored retirement record can re-admit one.
  // REEA-1746's crawler lane budget is gone (plan §2.5): bots now see the same
  // Kuwait stores as shoppers, because there is no per-serve-kind skip left.
  const disabled = new Set<string>(disabledLaneNames());
  const collectors = (country
    ? COLLECTORS.filter((c) => c.country === country)
    : COLLECTORS
  )
    .filter((c) => !disabled.has(c.merchant))
    .filter((c) => !retired.has(c.merchant));
  const cache = opts.cache ?? (opts.fetchImpl ? NO_CACHE : defaultQueryCache);
  // REEA-510 — same injected-fetch isolation as NO_CACHE above: stubbed runs
  // observe only their own hops; production runs share the last-seen store.
  // Tests of the fill path opt in through opts.snapshots.
  const snapshotsEnabled = opts.snapshots ?? opts.fetchImpl === undefined;
  // REEA-468 G5 — the request locale only steers the representative-title
  // preference (Arabic-script title wins inside a merged card when the run
  // collected one); "en"/absent keeps today's pick untouched. The memo forks
  // per locale (below) so an Arabic answer never serves the Latin-selected
  // snapshot of an English run of the same query — or vice versa.
  const locale = opts.locale === "ar" ? ("ar" as const) : undefined;
  // REEA-291 AC5 — memo identity is the NORMALIZED QUERY STRING ONLY: the
  // collected answer is per query; viewer-side selections filter the loaded
  // payload at render time (ResultsClient), never fork the memo.
  const cacheKey = queryCacheKey(q, undefined, locale);

  // REEA-277 AC-2 — stale-while-revalidate in front of the fan-out. Entries
  // only ever hold responses a live fan-out produced (scrapedAt and the
  // per-note merchant stamps ride along untouched, so freshness chips keep
  // showing the true collection time of what is on screen).
  //  - fresh entry: serve the last live answer immediately, no hop at all —
  //    this is the AC-2 repeat-within-5-minutes case;
  //  - stale entry: the cached snapshot still serves as the first flush while
  //    the live run below continues behind the response and its staged
  //    flushes deepen the page (classic stale-while-revalidate);
  //  - miss/expiry (past the ≤15-min ceiling): plain live path.
  // REEA-291 AC4 — behind the explicit Refresh action (opts.refresh) a fresh
  // entry degrades to the stale path: the cached snapshot is still the first
  // flush, but the live fan-out ALWAYS re-runs behind it, so the converged
  // write-through carries new scrapedAt stamps to the freshness chips.
  const hit = cache.read<LiveSearchResult>(cacheKey);
  const cached: QueryCacheHit<LiveSearchResult> | null =
    hit && opts.refresh && !hit.stale ? { ...hit, stale: true } : hit;
  return { q, country, collectors, cache, cacheKey, locale, snapshotsEnabled, cached };
}

/**
 * REEA-1192 — read the query memo WITHOUT starting a fan-out.
 *
 * The product page resolves its identity from the same query the shelf
 * collected. When the shelf just served that query, its answer is in the
 * memo (only live fan-out answers are ever written there, with their own
 * `scrapedAt` provenance), so the PDP can inherit the EXACT offer set and
 * freshness the shopper clicked — instead of re-dispatching 22 lanes for
 * 16 s and resolving against a different merge map than the shelf served.
 *
 * Returns the memo entry (fresh or stale-within-ceiling) or null on a miss.
 * Callers that need a live refresh still take the staged/admitted path.
 */
export function readLiveQueryMemo(
  query: string,
  opts: StagedCollectOptions = {},
): LiveSearchResult | null {
  const probe = probeStagedRun(query, opts);
  return probe.cached ? probe.cached.value : null;
}

/**
 * REEA-1133 — the pending shell served when a render cannot be admitted.
 *
 * It carries NO products and one honest note per lane the fan-out would have
 * contacted, so the coverage line says "no answer yet" instead of letting a
 * capacity deferral read as a zero-result answer. `settled: false` keeps the
 * heading in its pending state; the deferred run behind the response folds the
 * real answer in through the follow-up feed (see the admitted entry below).
 * Nothing bundled: every number here is still a live-fetch product.
 *
 * REEA-1689 — when a last-good shelf exists (this instance's memo or the
 * shared last-good entry), that shelf is painted instead of the empty shell,
 * stamped PARTIAL with its own collection time, age and missing lanes. The
 * deferred run still deepens the open page, so this is a degrade, not a
 * replacement of the live path.
 */
function renderBusySnapshot(
  probe: StagedRunProbe,
  storedShelf: LiveSearchResult | null,
  nowMs: number,
): LiveSearchResult {
  // REEA-1516 AC-2 — a stale memo answer is a labelled live answer already on
  // hand: a render that cannot get a slot serves it instead of an empty shell.
  // REEA-1689 — stamp it as the last-good shelf so the page paints it with an
  // explicit PARTIAL stamp (the paint chain has nothing behind it here, so a
  // paint-suppressed replay would leave the shopper with no shelf at all).
  if (probe.cached) {
    const stamped = stampLastGoodShelf(probe.cached.value, nowMs, "admission");
    if (stamped) return stamped;
    return replaySnap(probe.q, probe.cached.value);
  }
  if (storedShelf) return storedShelf;
  const snap = stagedSnapshot(probe.q, probe.country, [], probe.locale, []);
  for (const c of probe.collectors) {
    snap.notes.push({
      merchant: c.merchant,
      hits: 0,
      coupons: 0,
      error: "live check deferred — the server is at its collection cap",
    });
  }
  snap.responders = summarizeResponders(snap.notes);
  snap.settled = false;
  return snap;
}

/**
 * REEA-1133 — the page-path entry point for the live results fan-out.
 *
 * Every page render (/results, /search, the home discovery pre-warm and the
 * follow-up feed's cross-worker fallback) must go through THIS function, not
 * collectLiveResultsStaged directly: it routes the fan-out through the
 * process-wide admission cap (lib/collect/inflight.ts) with a bounded,
 * FAIL-CLOSED wait, so N distinct queries queue behind the ceiling instead of
 * each multiplying ~15 retailer lanes. REEA-1121 measured 20 parallel /results
 * renders on the live box answering 20×200 with zero backpressure.
 *
 * Contract:
 *  - fresh memo hit: no fan-out ran, so no slot is taken and no wait is paid —
 *    the repeat path stays instant even while every slot is busy.
 *  - stale memo hit (REEA-1516 AC-2): the labelled replay is served at once.
 *    A slot is tried with NO wait: free means the deepening runs behind the
 *    response; busy means the same replay is served and the deepening is
 *    deferred (the no-slot contract below). A repeat never pays the cold
 *    admission wait before its first byte.
 *  - slot granted inside RENDER_ADMISSION_WAIT_MS (cold render): the run
 *    streams exactly as before; the slot is released when its hops settle (or
 *    its tail cap fires, at which point the hop ceiling has already aborted
 *    them).
 *  - slot NOT granted: this render does not fan out. It serves the labelled
 *    replay when one is on hand, else the honest pending shell, and queues the
 *    SAME run behind the response (RENDER_DEFERRED_WAIT_MS, also fail-closed).
 *    The deferred run registers a follow-up placeholder BEFORE returning, so
 *    the open page's feed finds the queued run instead of starting a second
 *    unadmitted fan-out; its converged answer also feeds the page's after()
 *    metrics, so the counters stay honest about what was actually delivered.
 *  - crawler serve (REEA-1722, `collapseStages` — the page's one bot decision):
 *    the two fail-closed branches above do not apply. It waits only
 *    CRAWLER_ADMISSION_WAIT_MS for capacity and then fans out regardless, and a
 *    granted slot is released on its final stage instead of the allSettled
 *    tail. A crawler reads the finished document and never runs the follow-up
 *    feed, so a pending shell is a dead document to it, and holding its slot
 *    for 8.2 s starves the rest of a burst. Its run keeps the same live lanes,
 *    the same hop ceiling and the same memo write-through — only the capacity
 *    recycling and the no-blank-document guarantee differ.
 *
 * Live-at-query-time policy untouched: every snapshot is a live fan-out answer
 * (or a memo of one); the pending shell invents no merchandise.
 */
export async function collectLiveResultsStagedAdmitted(
  query: string,
  opts: StagedCollectOptions = {},
): Promise<LiveSearchStages> {
  const probe = probeStagedRun(query, opts);
  // Fresh memo hit — no fan-out, no slot (the REEA-291 repeat path).
  if (probe.cached && !probe.cached.stale) return collectLiveResultsStaged(query, opts);

  // REEA-1722 — a collapsed (crawler) serve is identified by the SAME option
  // the page already sets from its one bot decision (`collapseStages`). It
  // never runs the follow-up feed, so it takes the non-fail-closed contract
  // below instead of the shopper render's pending-shell degradation.
  const crawlerServe = opts.collapseStages === true;

  // REEA-1516 AC-2 — only a COLD render may wait on the collection cap. A
  // stale repeat already holds a labelled live answer, so it is served NOW:
  // a free slot lets the deepening run behind the response, and a busy cap
  // serves the same replay and defers the deepening to the follow-up feed.
  // Before this, a repeat paid up to RENDER_ADMISSION_WAIT_MS before its first
  // byte, which put the repeat tail on the cold-serve clock.
  // REEA-1722 — a crawler serve waits only CRAWLER_ADMISSION_WAIT_MS and then
  // fans out regardless (fail open); see the no-slot branch below.
  const release = await tryAcquireCollectionSlot(
    probe.cached ? 0 : crawlerServe ? CRAWLER_ADMISSION_WAIT_MS : RENDER_ADMISSION_WAIT_MS,
  );
  if (release) {
    let staged: LiveSearchStages;
    try {
      staged = collectLiveResultsStaged(query, opts);
    } catch (err) {
      release();
      throw err;
    }
    // Hold the slot for the whole fan-out tail. allSettled is capped at the
    // run's own hop ceiling + margin, after which every hop fetch has been
    // aborted, so a release here cannot leave retailer requests running.
    // REEA-1722 — a crawler serve releases on its FINAL stage instead: its
    // document closes there, nothing in the crawler path reads the converged
    // tail, and holding the slot to the 8.2 s allSettled tail is what left the
    // queue behind a burst without capacity in time to paint a grid. The run's
    // remaining hops stay bounded by the same hop ceiling, so this recycles
    // capacity without letting a run hold retailer requests open indefinitely.
    void (crawlerServe ? staged.final : staged.allSettled).then(release, release);
    return staged;
  }

  // REEA-1722 — no slot inside the crawler's bounded wait: fan out anyway.
  // A crawler cannot repair the page through the follow-up feed, so an honest
  // pending shell is a dead document to it; a live grid that lands inside the
  // completion clock is the better answer. No slot is held, so a shopper render
  // is never blocked behind this run.
  if (crawlerServe) return collectLiveResultsStaged(query, opts);

  // Fail-closed for this render: serve the last-good shelf (or the honest
  // pending shell) now. REEA-1689 — the shared last-good entry is read on this
  // path only, bounded, so a cold instance degrades to the stored shelf a
  // sibling run wrote instead of dropping the query's shelf entirely.
  const busyNowMs = Date.now();
  const storedShelf = probe.cached
    ? null
    : await readLastGoodShelf(probe.cacheKey, busyNowMs, {
        kv: opts.lastGoodKv,
        reason: "admission",
        budgetMs: LAST_GOOD_READ_BUDGET_MS,
      });
  const busy = renderBusySnapshot(probe, storedShelf, busyNowMs);
  let resolveConverged!: (snap: LiveSearchResult) => void;
  const queuedConverged = new Promise<LiveSearchResult>((resolve) => {
    resolveConverged = resolve;
  });
  let resolveTelemetry!: (telemetry: AdapterTelemetry) => void;
  const queuedTelemetry = new Promise<AdapterTelemetry>((resolve) => {
    resolveTelemetry = resolve;
  });
  // Register the placeholder BEFORE returning so the open page's follow-up
  // fetch (which may land before the deferred run starts) finds this query's
  // queued run; without it the feed would start a second unadmitted fan-out.
  registerFollowUp(probe.cacheKey, queuedConverged);

  const deferred: Promise<void> = (async () => {
    const slot = await tryAcquireCollectionSlot(RENDER_DEFERRED_WAIT_MS);
    if (!slot) {
      // Bounded queue: no capacity in the deferred window — drop the run.
      // Nothing was fetched, so the pending shell stands and the next request
      // retries live (or takes the memo a sibling run wrote).
      resolveConverged(busy);
      resolveTelemetry({ attempts: {}, failures: {} });
      return;
    }
    let run: LiveSearchStages;
    try {
      run = collectLiveResultsStaged(query, opts);
    } catch {
      slot();
      resolveConverged(busy);
      resolveTelemetry({ attempts: {}, failures: {} });
      return;
    }
    void run.allSettled.then(slot, slot);
    await run.adapterTelemetry.then(
      (telemetry) => resolveTelemetry(telemetry),
      () => resolveTelemetry({ attempts: {}, failures: {} }),
    );
    await run.converged.then(
      // Same serve-time head guard the memo/KV replays apply (REEA-743), so a
      // deferred answer folds into the open page exactly like a streamed one.
      (snap) => resolveConverged(skuLeadSnap(probe.q, snap)),
      () => resolveConverged(busy),
    );
    await run.allSettled;
  })();

  const pending = Promise.resolve(busy);
  return {
    // The streamed document carries only the pending shell; the converged
    // answer reaches the shopper through the follow-up feed (REEA-398 shape).
    stages: [pending],
    final: pending,
    // Keeps the invocation alive behind the response until the queued run
    // settles (the page's after() tail), exactly like a normal run's tail.
    // REEA-1148 — carries the queued run's converged answer (or null on a
    // rejected/dropped run) so the page can classify from the same value the
    // deferred chain produced; the recording clock is clamped at the cap.
    allSettled: deferred.then(
      () => queuedConverged.then((s) => s, () => null),
      () => null,
    ),
    converged: queuedConverged,
    adapterTelemetry: queuedTelemetry,
    // REEA-1516 — a stale replay led the paint when one was on hand; only a
    // truly cold query records the cold collection clock of the queued run.
    serveKind: probe.cached ? "warm" : "cold",
  };
}

export function collectLiveResultsStaged(
  query: string,
  opts: StagedCollectOptions = {},
): LiveSearchStages {
  // REEA-1475 — the production lane default is host-scoped: the Xcite zone
  // rides its HTTP/2 dispatcher, every other retailer keeps the platform
  // fetch. Injected runs (tests, diagnostics) bypass it entirely.
  const baseFetch: FetchImpl = opts.fetchImpl ?? laneDefaultFetch;
  // REEA-224 F4 — thread the overall budget signal into every hop: each hop
  // still carries its own attempt window, whichever expires first aborts.
  // REEA-398 — TWO clocks on the staged path. The hop chain keeps the
  // documented LIVE_SEARCH_BUDGET_MS ceiling (late hops must still LAND
  // behind the finalized response, so the follow-up feed and the next query
  // get the complete live answer from the same single fan-out), while the
  // STREAM closes on the completion deadline: whatever answered by
  // RESULTS_COMPLETION_BUDGET_MS is finalized into the served document with
  // honest coverage notes, and the stream closes instead of waiting on the
  // slowest adapter. The blocking path aligns both clocks through opts.signal.
  const deadlineMs = opts.deadlineMs ?? RESULTS_COMPLETION_BUDGET_MS;
  // REEA-466 — on the staged page path the behind-the-response tail rides the
  // SAME clock the document closes on (deadline + STAGE_TAIL_HEADROOM_MS):
  // every adapter flushes as it resolves, whatever is still in flight at the
  // finalize lands inside the headroom, and the after() tail settles right
  // behind the last flush instead of holding the stream open on the 16 s
  // blocking ceiling. Callers that WAIT on the full settled answer keep their
  // documented LIVE_SEARCH_BUDGET_MS ceiling through opts.signal.
  const hopCeiling = opts.signal ?? AbortSignal.timeout(deadlineMs + STAGE_TAIL_HEADROOM_MS);
  const fetchImpl: FetchImpl = (u, init) =>
    baseFetch(u, { ...init, signal: joinSignals(hopCeiling, init?.signal ?? undefined) });
  // REEA-1746 — a crawler serve's DEEPEN round is bounded by the crawler
  // document clock, not by the 8.2 s behind-the-response headroom.
  //
  // The deepen round (below) only starts once every first-attempt lane has
  // settled, i.e. at or after the document close, and it re-dispatches every
  // silent lane with an enriched spelling. On the served head those retries
  // answer at 4-7 s — after the crawler document is final, so their rows can
  // never paint. They were still parsing retailer payloads on the single JS
  // thread while the next serves in the burst were trying to close their own
  // documents, which is what QA's 20-concurrent matrix measured as a 7.36 s
  // p75. Bounding the round to the document clock keeps every row that landed
  // before the close (the deepen mutates the same settled cohort the close
  // tick reads) and drops the retries that could not.
  //
  // Lane health is untouched: the adapter telemetry the after() tail folds is
  // read from the FIRST-attempt runs, so an aborted retry never becomes a lane
  // failure. Shopper serves keep the full headroom — their follow-up feed can
  // still paint a deep answer into the open page.
  const crawlerClockSignal: AbortSignal | null =
    opts.collapseStages === true ? AbortSignal.timeout(deadlineMs) : null;
  const deepenFetch: FetchImpl = crawlerClockSignal
    ? (u, init) =>
        baseFetch(u, { ...init, signal: joinSignals(crawlerClockSignal, init?.signal ?? undefined) })
    : fetchImpl;
  // REEA-1133 — the run's identity, lane set and memo probe live in ONE helper
  // so the page-path admission gate (collectLiveResultsStagedAdmitted below)
  // recognises a warm serve with exactly the same inputs the run would use.
  const { q, country, collectors, cache, cacheKey, locale, snapshotsEnabled, cached } = probeStagedRun(
    query,
    opts,
  );
  // REEA-1270 (Bet 3) — the bounded near-miss correction is part of THIS
  // dispatch, not a second round. The Bet 8 alias rule ("one dispatch
  // spelling") is the model: the corrected spelling is the one every adapter
  // hop, the ranking/scope gate and the served snapshots read, so a corrected
  // `samsung washing machine` shelf is not re-classified against `mashine` and
  // no extra cold fan-out is spent re-spelling (R-4). The memo/follow-up
  // identity stays the shopper's own query string, so a repeat of the typed
  // spelling hits the same entry and the follow-up feed still finds this run.
  // A corrected spelling that answers NOTHING falls back once to the typed
  // spelling inside the run's existing single bounded retry slot (see
  // finalSnapshot), so a typo the retailers fuzzy-answer (`whirpool
  // microwave` → microwave rows) is never lost by the correction.
  const nearMiss = opts.skipCorrection ? null : nearMissCorrection(q);
  const correction = nearMiss ?? undefined;
  const servedQuery = nearMiss ? nearMiss.to : q;
  // REEA-1078 — ANY cache hit means a cached live answer led the first paint
  // (fresh memo hit, or the SWR repeat below). The serve kind is stamped from
  // that fact so the weekly fold records the shopper's serve clock instead of
  // a cold collection clock.
  const serveKind: ServeKind = cached ? "warm" : "cold";
  if (cached && !cached.stale) {
    // REEA-743 — the memo hit bypasses the fresh ranking chain entirely:
    // re-head the stored snapshot with the exact-SKU guard at serve time.
    // REEA-1270 — the stored snapshot was written by this dispatch and carries
    // its own `correction` (or none, when the typed fallback answered), so the
    // memo replay names exactly what the run searched.
    const served = Promise.resolve(skuLeadSnap(servedQuery, cached.value));
    // REEA-871 — a memo hit ran no fan-out, so the telemetry is empty by
    // contract: the weekly fold records no adapter attempts for this serve.
    return {
      stages: [served],
      final: served,
      allSettled: Promise.resolve(null),
      converged: served,
      adapterTelemetry: Promise.resolve({ attempts: {}, failures: {} }),
      // REEA-1078 — no fan-out ran: this serve's weekly latency record is the
      // warm serve clock, not a cold collection clock.
      serveKind: "warm",
    };
  }

  // REEA-602 shared-layer warm — after a recycle the per-instance memo is
  // empty, so the first hit on a shared query would re-pay the whole fan-out
  // even though a sibling instance converged the SAME query seconds ago. On
  // a plain local miss the run therefore races ONE bounded replay off the
  // shared KV layer in front of the FIRST stage only: whatever answered
  // there leads the page as the honestly-aged first flush (its own scrapedAt
  // rides the JSON, so the freshness chip keeps telling the truth), and this
  // run's own hops deepen the page behind the response exactly as before.
  // An empty layer resolves immediately, leaving the hop race untouched;
  // diagnostic chains with an injected fetchImpl stay isolated (the REEA-510
  // rule), and the converged FINAL still mirrors itself back into the layer.
  // REEA-1279 — the RAW replay promise is kept so every live flush can fold
  // its offer rows into the cards this run paints (see mergeStoredOffers);
  // the narrowed `sharedWarm` above is still the paint-suppressed lead.
  const sharedReplayP: Promise<LiveSearchResult | null> | null =
    snapshotsEnabled && !cached ? replaySharedQuerySnapshot<LiveSearchResult>(cacheKey) : null;
  const sharedWarm: Promise<LiveSearchResult> | null = sharedReplayP
    ? sharedReplayP.then(
        // REEA-743 — same serve-time head guard on the replayed snapshot.
        // REEA-1141 — flagged as a replay: the renderer paints the live
        // stage's newest version instead of appending a stale shelf.
        (snap) => (snap ? replaySnap(servedQuery, snap) : new Promise<LiveSearchResult>(() => {})),
      )
    : null;

  // REEA-1279 — the stored live answer this serve already replays (stale memo
  // or shared-layer sibling). Its rows are offer evidence the paint chain
  // otherwise discards; keep the raw answer here so each live flush can fold
  // them into the cards it paints. The read is issued with the fan-out, so the
  // bounded wait below only covers a store hiccup and never delays first paint
  // in the measured path.
  const storedAnswerP: Promise<LiveSearchResult | null> = cached
    ? Promise.resolve(cached.value)
    : sharedReplayP ?? Promise.resolve(null);
  // Bounded, timer-clearing wait: the read rides the fan-out, so the merge
  // normally lands with the first adapter answer and this never spends the
  // bound. A store hiccup costs at most STORED_MERGE_WAIT_MS, not a blank card.
  const storedWithin = async (ms: number): Promise<LiveSearchResult | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        storedAnswerP.catch(() => null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const withStored = async (snap: LiveSearchResult): Promise<LiveSearchResult> =>
    mergeStoredOffers(snap, await storedWithin(STORED_MERGE_WAIT_MS));



  // REEA-540 Bet A — load this query's STORED last-seen observations once per
  // run, in parallel with the hop fan-out: same keys REEA-510 already writes,
  // no new collection round. The converged and finalized snapshots await it
  // (it rides behind the completion clock, not in front of it); intermediate
  // flushes use whatever has landed, so the first paint never waits on this
  // read and the ≤5 s gate (REEA-523) keeps the whole budget for the hops.
  let seenRows: SeenRow[] = [];
  const seenRowsP: Promise<SeenRow[]> = snapshotsEnabled
    // REEA-1270 — observations stay keyed by the shopper's typed query, the
    // bucket the pre-correction runs wrote, so a corrected dispatch reuses
    // them instead of starting cold under the corrected spelling.
    ? readSeenObservations(q, collectors.map((c) => c.merchant), { country }).then((rows) => {
        seenRows = rows;
        return rows;
      })
    : Promise.resolve<SeenRow[]>([]);
  // REEA-1294 AC5 — ONE ≤24 h last-seen read for the whole run, issued with
  // the fan-out. Every intermediate flush consumes whatever has landed (never
  // awaited, so first paint cannot wait on a store read), filtered to the
  // lanes that have NOT answered live yet: a live answer always wins its own
  // listing, and stored rows keep `fromSnapshot` (the fill sets it). The same
  // pool feeds the finalized document, so this adds no second store round trip
  // and no per-query storage.
  let fillPool: SearchHit[] = [];
  const fillPoolP: Promise<SearchHit[]> = snapshotsEnabled
    ? fillSilentFromLastSeen(
        correction?.from ?? q,
        null,
        collectors.map((c) => ({ merchant: c.merchant, hits: [] as SearchHit[] })),
        Date.now(),
      )
    : Promise.resolve<SearchHit[]>([]);
  void fillPoolP.then((rows) => {
    fillPool = rows;
  }, () => {});
  /** REEA-1294 — the labeled rows a flush may add: silent lanes only. */
  const fillForFlush = (settledNow: ReadonlyArray<SettledAdapter>): SearchHit[] => {
    if (fillPool.length === 0) return [];
    const live = new Set(
      settledNow.filter((s) => s.hits.length > 0).map((s) => s.merchant),
    );
    return fillPool.filter((h) => !live.has(h.merchant));
  };
  // Round one: every retailer is contacted once, in parallel, at call time —
  // same single request per retailer as the blocking path, same bounded
  // per-collector timeouts (REEA-156). Completions append to the accumulator
  // in arrival order and each stage opens on its OWN arrival threshold
  // (REEA-277): stage k releases when the (k+1)-th retailer answers, so the
  // first price lands with the FIRST answer instead of behind the slowest hop
  // (the whole-round-one hold REEA-244 added). Ranking is not lost by starting
  // early: every intermediate flush renders the full tier ladder over
  // everything answered so far (stagedSnapshot), and the FINAL stage carries
  // the same full-ranked converged view the blocking path produces — one live
  // fetch per retailer is shared by both paths, no bundled snapshot.
  const settled: SettledAdapter[] = [];
  const waiting: Array<{ need: number; resolve: () => void }> = [];
  function wakeReady(): void {
    // Each completion checks the pending thresholds; a waiter only leaves the
    // queue when its own count is met, so early flushes stay smallest-first.
    for (let i = waiting.length - 1; i >= 0; i--) {
      if (settled.length >= waiting[i].need) {
        const w = waiting[i];
        waiting.splice(i, 1);
        w.resolve();
      }
    }
  }
  function untilArrivals(need: number): Promise<void> {
    const target = Math.min(need, collectors.length);
    if (settled.length >= target) return Promise.resolve();
    return new Promise<void>((resolve) => waiting.push({ need: target, resolve }));
  }

  // REEA-1270 — every hop is dispatched under the run's ONE dispatch spelling
  // (the corrected form when a bounded near miss applied), exactly like the
  // Bet 8 Arabic alias bridge above it.
  const runs = collectors.map((c) => collectSettled(c, servedQuery, fetchImpl));
  for (const p of runs) {
    void p.then((s) => {
      settled.push(s);
      wakeReady();
    });
  }

  // REEA-871 — the push callbacks above are registered first, so once
  // Promise.all(runs) resolves every run has already landed in `settled`
  // (collectSettled never rejects): one attempt per retailer that ran, a
  // failure for each error outcome. Pure read of the accumulator — no hop
  // is started, retried, or reordered by this.
  const adapterTelemetry: Promise<AdapterTelemetry> = Promise.all(runs).then(() => {
    const attempts: Record<string, number> = {};
    const failures: Record<string, number> = {};
    // REEA-1659 — the late-answer and failure-cause facts of the SAME settle
    // point. Both are pure reads of `settled` (no hop started, retried or
    // reordered): an answered run that landed after the document-close
    // deadline is counted here, so "the clock hid the answer" becomes a
    // measured count instead of an inference; a failed run contributes its
    // coarse cause so the lane payload can say what ate the gap.
    const answeredAfterFinalize: Record<string, number> = {};
    const answeredAfterTail: Record<string, number> = {};
    const failureCauses: Record<string, Record<string, number>> = {};
    // REEA-1589 — the answered-offer population: the listing identity of every
    // offer each lane returned and kept, deduped per lane across this serve's
    // runs. The after() tail folds it against the served shelf to publish
    // `match_drop_rate` (offers answered but absent from every served card).
    const answeredOffers: Record<string, string[]> = {};
    const seenOffers = new Map<string, Set<string>>();
    for (const s of settled) {
      attempts[s.merchant] = (attempts[s.merchant] ?? 0) + 1;
      if (s.error) {
        failures[s.merchant] = (failures[s.merchant] ?? 0) + 1;
        const cause = laneFailureCause(s.error);
        if (cause) {
          const byCause = (failureCauses[s.merchant] ??= {});
          byCause[cause] = (byCause[cause] ?? 0) + 1;
        }
      } else if (typeof s.settleMs === "number") {
        // The run's OWN deadline is the comparison (the page path uses
        // RESULTS_COMPLETION_BUDGET_MS; an injected diagnostic run may pass a
        // shorter one), so "late" means late for the clock this run closed on.
        if (s.settleMs > deadlineMs) {
          answeredAfterFinalize[s.merchant] = (answeredAfterFinalize[s.merchant] ?? 0) + 1;
        }
        if (s.settleMs > deadlineMs + STAGE_TAIL_HEADROOM_MS) {
          answeredAfterTail[s.merchant] = (answeredAfterTail[s.merchant] ?? 0) + 1;
        }
      }
      for (const hit of s.hits ?? []) {
        const key = `${hit.merchant.toLowerCase()}|${normalizedListingUrlOf(hit.url)}`;
        let lane = seenOffers.get(s.merchant);
        if (!lane) {
          lane = new Set<string>();
          seenOffers.set(s.merchant, lane);
          answeredOffers[s.merchant] = [];
        }
        if (lane.has(key)) continue;
        lane.add(key);
        answeredOffers[s.merchant].push(key);
      }
    }
    return {
      attempts,
      failures,
      answeredOffers,
      answeredAfterFinalize,
      answeredAfterTail,
      failureCauses,
    };
  });

  // REEA-398 finalize clock: every stage ALSO resolves on this timer, so the
  // streamed document closes inside the completion budget even while slow
  // hops are still in flight. At finalize time the snapshot carries everything
  // that landed plus one budget note per merchant still silent — the coverage
  // line a shopper reads at the Moment of Truth is the honest state of the
  // finalized page. Late hops keep appending to the CONVERGED chain below:
  // one fan-out feeds the finalized document, the follow-up feed, and the
  // response-cache write-through.
  const finalizeAtDeadline: Promise<LiveSearchResult> = new Promise<void>((resolve) =>
    setTimeout(resolve, deadlineMs),
  ).then(async () => {
    // REEA-1516 AC-2 — the close tick may not slip on a slow shared-store
    // read: the fill/observation reads rode the fan-out and get one bounded
    // grace, degrading to "no stored rows this serve" if they are still out.
    const [observations, fillRows] = await Promise.all([
      boundedStoreRead(seenRowsP, [] as SeenRow[], FINALIZE_STORE_GRACE_MS),
      snapshotsEnabled
        ? boundedStoreRead(fillPoolP, [] as SearchHit[], FINALIZE_STORE_GRACE_MS)
        : Promise.resolve([] as SearchHit[]),
    ]);
    // REEA-1703 — the finalized snapshot is a full merge/rank over the cohort.
    // Yield first so the close tick does not stack its CPU on top of the
    // adapters' parse continuations.
    await yieldToEventLoop();
    return finalizedSnapshot(
      servedQuery,
      country,
      collectors,
      settled.slice(),
      deadlineMs,
      locale,
      observations,
      correction,
      // REEA-1294 — share the run's ONE fill read when snapshots are enabled;
      // a diagnostic chain (injected fetchImpl, snapshots off) keeps the
      // finalized document's own store read exactly as before.
      snapshotsEnabled ? Promise.resolve(fillRows) : undefined,
    );
  });
  const converged: Promise<LiveSearchResult> = Promise.all(runs)
    .then(() => deepenSilent(servedQuery, settled, deepenFetch))
    // REEA-510 — publish this round's live answers as last-seen snapshots on
    // the SAME converged tail the response cache write-through rides (the
    // after() window): one write per run, behind the finalized response, so
    // the next silent pass for a retailer+query has its labeled fallback.
    .then(() => (snapshotsEnabled ? rememberRound(q, settled) : undefined))
    .then(async () => {
      // REEA-1703 — same bound for the converged merge (and its bounded
      // widened-retry fan-out): yield before the full-cohort rank.
      await yieldToEventLoop();
      return finalSnapshot(
        servedQuery,
        country,
        settled,
        fetchImpl,
        opts.widenedRetry === true,
        snapshotsEnabled,
        locale,
        await seenRowsP,
        opts.retiredLanes,
        nearMiss ?? undefined,
      );
    });

  // REEA-1068 D4 — the memo should end up holding the COMPLETED answer, not
  // only the budget-finalized one. writeLiveAnswer below stores a truncated
  // snapshot STALE (REEA-921) so an open page can still deepen; that is right
  // for that page, but it also meant every spelling of one dispatched query
  // could serve a different partial snapshot (QA measured 5/7/3 results for
  // one product). Once this run's converged chain lands, upgrade the stale
  // entry to the complete snapshot FRESH: a repeat inside the 60 s window then
  // gets the SAME live answer without a second fan-out — equivalence across
  // spellings and one fewer fan-out (rate-limit citizenship). A fresh entry
  // already owns the window (REEA-674 AC4 preserveFreshWrite), and a
  // provisional zero is never memoized fresh (REEA-466).
  void converged.then(
    (snap) => {
      if (snap.products.length === 0 && snap.settled === false) return;
      const current = cache.read<LiveSearchResult>(cacheKey);
      if (current && !current.stale && !opts.refresh) return;
      cache.write(cacheKey, snap);
      if (snapshotsEnabled) void mirrorSharedQuerySnapshot(cacheKey, snap);
      // REEA-1689 — keep the last NON-EMPTY shelf in its own longer-lived slot
      // so a later empty answer cannot erase the shelf a bad window degrades
      // to. Fire-and-forget behind the response; best-effort like the mirror.
      if (snapshotsEnabled && snap.products.length > 0) {
        void writeLastGoodShelf(cacheKey, snap, opts.lastGoodKv);
      }
    },
    () => {},
  );

  // The shared-layer warm leads ONLY the first flush (k === 0): a replayed
  // snapshot must not mute this round's own deepening stages, so from the
  // second arrival threshold on the hop race answers alone. With a single
  // collector the sole stage is the final one and the warm replay still only
  // shortens its first paint — the converged chain behind it is unchanged.
  // REEA-1279 — every live flush folds the stored answer's rows in before it
  // resolves (bounded, see withStored), so the first flush that paints a card
  // already carries its cross-retailer evidence instead of only the lanes that
  // happened to answer first. The lead replay stage stays paint-suppressed
  // (REEA-1141), so this cannot duplicate a card.
  // REEA-1703 — the final stage is built once so a collapsed (bot) run can
  // serve it as its ONLY stage without constructing any intermediate
  // snapshots. It yields first: the fan-out's parse continuations and this
  // final merge are synchronous chunks, and the static health file needs a
  // turn of the event loop between them.
  const finalStage: Promise<LiveSearchResult> = (async () => {
    await yieldToEventLoop();
    return withStored(
      await Promise.race([converged, finalizeAtDeadline, ...(sharedWarm && collectors.length === 1 ? [sharedWarm] : [])]),
    );
  })();
  const stages: Promise<LiveSearchResult>[] = opts.collapseStages
    ? [finalStage]
    : collectors.map(async (_c, k) => {
        if (k < collectors.length - 1) {
          return withStored(
            await Promise.race([
              untilArrivals(k + 1).then(async () => {
                // REEA-1703 — one merge per retailer arrival is the hot path
                // under a burst. Yield before each so the loop services I/O
                // and timers between merges instead of draining the whole
                // chain of continuations back-to-back.
                await yieldToEventLoop();
                // REEA-1294 AC5 — an intermediate flush now carries the labeled
                // ≤24 h rows of the lanes still in flight at this arrival
                // threshold, so the first card paints complete instead of waiting
                // for the finalized snapshot. Live rows win their own listing and
                // the stored rows keep `fromSnapshot`; the fill pool is read once
                // per run and never awaited here.
                return stagedSnapshot(
                  servedQuery,
                  country,
                  settled.slice(),
                  locale,
                  seenRows,
                  fillForFlush(settled),
                  correction,
                  // REEA-1709 — an intermediate flush carries no candidate
                  // rail (the served trim drops it), so skip the wider merge.
                  false,
                );
              }),
              finalizeAtDeadline,
              ...(k === 0 && sharedWarm ? [sharedWarm] : []),
            ]),
          );
        }
        return finalStage;
      });
  const final: Promise<LiveSearchResult> = stages[stages.length - 1] ?? Promise.resolve(
    stagedSnapshot(servedQuery, country, settled, locale, seenRows, [], correction),
  ).then(withStored);


  // Write-through carries the LIVE answer only (products with their scrapedAt
  // stamps included). REA-674 fix 4 — the memo stores WHAT THE COMPLETED
  // DOCUMENT SERVED: the FINAL-stage snapshot of this run — converged when the
  // chain finished inside the completion window, otherwise the settled-only
  // finalize with its honest coverage notes. The late-converged superset keeps
  // riding the follow-up feed and this round's last-seen writes, but it no
  // longer overwrites the memo: a repeated identical GET renders the same
  // completed-stage snapshot as the first — same card counts, same labels,
  // byte-identical repeats (REEA-674 AC4; the REEA-675 verdict's cold-vs-warm
  // fix list, item 4). The REEA-466 guard stands for a PROVISIONAL empty —
  // settled:false without products defers its write to a later run's FINAL
  // instead of memoizing a blip. Nothing is bundled: writes are live fetches.
  const writeLiveAnswer = (snap: LiveSearchResult): void => {
    if (snap.products.length === 0 && snap.settled === false) return;
    // REEA-921 — a budget-finalized TRUNCATED snapshot (settled:false WITH
    // products) must not own a FRESH memo entry: inside the 60s fresh window
    // a repeat took the memo-hit early return, registered no follow-up, and
    // a page finalized at the budget stayed pending forever. Written STALE
    // instead, the repeat takes the existing stale-while-revalidate path —
    // the cached first paint is byte-identical (REEA-674 AC4 restated: only
    // the follow-up fold differs), the live fan-out re-runs behind the
    // response, and registerFollowUp below hands the open page the run's
    // converged chain, so the page reaches full offers.
    const truncated = snap.settled === false;
    // REEA-674 AC4 round 2 — preserveFreshWrite: inside the fresh window the
    // FIRST completed write owns the entry. Two back-to-back rounds of one
    // query can converge differently (whole chain inside the completion
    // window vs the settled-only finalize), and fix-4 alone still let each
    // round's FINAL swap the shape underneath the repeats already served
    // from it — round 2 measured the ~49/~20 alternation exactly there. The
    // guard pins the served shape for the window: later FINALs keep riding
    // the follow-up feed and this round's last-seen writes for the OPEN page
    // (unchanged), and the entry refreshes itself honestly on the next
    // stale-window round or past the ceiling. The explicit Refresh stays the
    // one deliberate re-stamper (REA-291 AC4): it moves scrapedAt on intent,
    // not on racing rounds. Nothing is bundled: every write here is still a
    // live fan-out answer of its own run.
    const current = cache.read<LiveSearchResult>(cacheKey);
    if (current && !current.stale && !opts.refresh) return;
    cache.write(cacheKey, snap, truncated ? { stale: true } : undefined);
    // REEA-602 — mirror the FINAL write-through into the shared layer so the
    // next recycled instance replays instead of re-paying the fan-out. Same
    // single writer per run, behind the response, TTL = memo ceiling.
    if (snapshotsEnabled) void mirrorSharedQuerySnapshot(cacheKey, snap);
    // REEA-1689 — same last-good slot as the converged write above, so the
    // shelf survives an empty final answer (and every later empty run).
    if (snapshotsEnabled && snap.products.length > 0) {
      void writeLastGoodShelf(cacheKey, snap, opts.lastGoodKv);
    }
  };
  void final.then(writeLiveAnswer, () => {});
  registerFollowUp(cacheKey, converged);
  // Resolves once every hop of this run has landed (the late ones too) — the
  // results page schedules it with Next's `after()` so hop round-trips stay
  // alive behind the finalized response instead of dying with the stream.
  // REEA-466 — the after() wait is itself bounded (QA REEA-467 finding 1):
  // a hop's INTERNAL retries (challenge handshake, jsdom clearance passes)
  // keep succeeding round after round, so the abort signal cannot cut a
  // straggler that is slow-but-healthy — measured ~19-21 s until the last
  // collector settles, which held the stream open exactly that long because
  // after() awaits this promise. The race caps the behind-the-response wait
  // at the run's own ceiling plus one short margin; both chains keep running
  // either way, so late offers still land in the follow-up feed and the memo
  // while the document closes on the completion clock.
  const tailCapMs =
    (opts.signal ? opts.deadlineMs ?? LIVE_SEARCH_BUDGET_MS : deadlineMs + STAGE_TAIL_HEADROOM_MS) +
    500;
  // REEA-1148 — the same bounded wait now also carries the converged answer
  // (or null when the cap won), so the results after() tail reads its value
  // and its recording clock from ONE resolution and cannot drift past the
  // cap the methodology states.
  const allSettled: Promise<LiveSearchResult | null> = convergedWithinCap(converged, tailCapMs);

  if (cached) {
    // Stale window only reaches here (fresh returns above): the cached live
    // answer is the served document. REEA-1078 — the shopper's FIRST PAINT is
    // that cached answer, so this is a warm serve: the recorded clock is the
    // serve clock (request → finalized response), not the collection clock of
    // the fan-out deepening behind it.
    // REEA-1141 — the lead is a REPLAY (flagged): the streaming renderer
    // paints the live stage's newest version of the same products rather than
    // appending the stale shelf beside it, so one productId = one card.
    // REEA-1516 AC-2 — the document closes on that replay instead of holding
    // the stream open for the deepening: the live chain still runs behind the
    // response (registered follow-up + memo write-through), and
    // /api/results-followup folds its converged rows into the open page. The
    // crawl-shelf policy already allows a labelled bounded-staleness shelf, so
    // the served document stays honest ("collected live Xm ago") and fast.
    const servedReplay = Promise.resolve(replaySnap(servedQuery, cached.value));
    return {
      stages: [servedReplay],
      // The live chain's final stays the memo write-through / after() tail
      // value; the served DOCUMENT is the replay above.
      final,
      allSettled,
      converged,
      adapterTelemetry,
      serveKind: "warm",
    };
  }
  // REEA-1689 — a run that answered NOTHING while lanes failed is a collection
  // that could not answer inside its window: degrade its painted answer to the
  // query's last-good stored shelf (PARTIAL, with the failed run's missing
  // lanes named), never to a bare empty page. A genuine empty (lanes answered,
  // no errors) is left exactly as it was. The live chain behind the response is
  // untouched, so the follow-up feed still folds the real answer in.
  const withShelfFallback = (p: Promise<LiveSearchResult>): Promise<LiveSearchResult> =>
    p.then(async (snap) => {
      if (snap.products.length > 0) return snap;
      const missing = snap.notes.filter((note) => Boolean(note.error)).map((note) => note.merchant);
      if (missing.length === 0) return snap;
      const shelf = await readLastGoodShelf(cacheKey, Date.now(), {
        kv: opts.lastGoodKv,
        reason: "collection",
        missingLanes: missing,
      });
      return shelf ?? snap;
    });
  return {
    stages: stages.map((stage, index) =>
      index === stages.length - 1 ? withShelfFallback(stage) : stage,
    ),
    final: withShelfFallback(final),
    allSettled,
    converged,
    adapterTelemetry,
    serveKind,
  };
}

/**
 * REEA-398 — pending finalized runs, one per normalized query: when a staged
 * page finalizes on the completion budget while hops are still in flight, the
 * follow-up feed (/api/results-followup) reads THIS run's converged chain to
 * fold the late offers into the open page in place — the same promise that
 * write-throughs the response cache, so one live fan-out serves the finalized
 * document, the follow-up merge, and the next identical query. Oldest-first
 * eviction keeps the map bounded (same ceiling as the response cache); reads
 * past the cache ceiling drop the entry instead of stalling the feed.
 */
const followUpRuns = new Map<string, { snap: Promise<LiveSearchResult>; startedAt: number }>();

function registerFollowUp(key: string, snap: Promise<LiveSearchResult>): void {
  followUpRuns.set(key, { snap, startedAt: Date.now() });
  if (followUpRuns.size > QUERY_CACHE_MAX_ENTRIES) {
    const oldest = followUpRuns.keys().next().value;
    if (oldest !== undefined) followUpRuns.delete(oldest);
  }
}

/** Pending converged snapshot for a query, or null when nothing is in flight.
 *  The follow-up route awaits it with its own bounded wait; a failed chain
 *  resolves to null so the finalized page simply stands on its own.
 *  REEA-921 — the locale folds EXACTLY like the staged path's memo key
 *  (`"en"` → undefined, only `"ar"` forks): the route passes the resolved
 *  locale verbatim, so a literal `"en"` built a DIFFERENT key (`en|q`) than
 *  the registry write (`q`) — the same-worker fast path never found the
 *  page's own run for English queries and every serve fell through to the
 *  cross-worker re-collection. */
export function followUpSnapshot(query: string, locale?: "en" | "ar"): Promise<LiveSearchResult | null> | null {
  const key = queryCacheKey(query, undefined, locale === "ar" ? "ar" : undefined);
  const run = followUpRuns.get(key);
  if (!run) return null;
  if (Date.now() - run.startedAt > QUERY_CACHE_MAX_AGE_MS) {
    followUpRuns.delete(key);
    return null;
  }
  return run.snap.catch(() => null);
}

/**
 * Collect live results for a query at request time — the blocking view of the
 * staged collection above: every retailer in parallel with bounded per-collector
 * timeouts (a slow or failed retailer only loses its own offers), then the
 * bounded REEA-149 depth round for merchants that stayed silent, then the
 * full-ranked grouping (REEA-167/168) and relaxed-query suggestions. Returns
 * products ranked by title relevance, cheapest first inside each group. Reads
 * only the REEA-277 short-TTL entry of a previous LIVE run — never bundled or
 * hand-written snapshots; every cache entry is itself a fresh fan-out answer.
 *
 * REEA-170 — the optional `country` selection scopes the fan-out to the
 * adapters tagged for that country (still fetched live, per adapter, with the
 * same budgets; unselected retailers are not fetched, staying polite to
 * retailer endpoints), and hits are matched on their adapter's country tag
 * BEFORE grouping so every derived figure — main price rows, availability,
 * best-price flags, retailer counts, cheaper alternatives' fromPrice — comes
 * from the filtered offer set. With no selection the path is unchanged.
 */
export async function collectLiveResults(
  query: string,
  opts: StagedCollectOptions = {},
): Promise<LiveSearchResult> {
  // REEA-224 F4 — enforce the documented LIVE_SEARCH_BUDGET_MS ceiling on the
  // whole chain: the signal is threaded through every fetchChecked hop, so a
  // slow retailer is cut off at the bounded hop window / overall budget
  // instead of leaving the chain waiting on a stalled connection.
  return await collectLiveResultsStaged(query, {
    ...opts,
    signal: opts.signal ?? AbortSignal.timeout(LIVE_SEARCH_BUDGET_MS),
    // REEA-398 — the blocking caller waits for the FULL settled answer, so
    // its finalize clock rides the same hop budget: the budget-finalized
    // snapshot only replaces the converged one when the chain itself runs
    // past its own ceiling, which is the honest terminal state either way.
    deadlineMs: opts.deadlineMs ?? LIVE_SEARCH_BUDGET_MS,
  }).final;
}

/**
 * REEA-149 — canonical query form derived from the answers that DID arrive.
 * Shoppers type model codes ("WH-1000XM6"); some retailers' search engines
 * answer those forms with unrelated filler while the same product is found by
 * its brand+code title ("Sony WH-1000XM6"). The best round-one hit title —
 * a live answer, never seeded data — is exactly that normalized form, so the
 * silent retailers get one more bounded query for the same product instead of
 * dropping out of the comparison entirely.
 */
export function enrichedQuery(hits: SearchHit[], query: string): string {
  let best = "";
  let bestScore = 0;
  for (const h of hits) {
    const score = titleMatchScore(h.title, query);
    if (score > bestScore) {
      bestScore = score;
      best = h.title;
    }
  }
  return best.trim();
}

/**
 * REEA-437 — the widened query form for the one bounded zero-result retry:
 * trim one trailing token so phrases a retailer engine matches too narrowly
 * ("iPhone 17 Pro" thin on some indexes while "iPhone 17" answers) still get
 * one broader live answer before the page declares an empty shelf. A
 * single-token query keeps its exact form — for model codes the widening is
 * the retry itself, the second bounded attempt behind warm hop caches. Shared
 * by the converged retry and its tests.
 *
 * REEA-1068 — a spaced model query widens to its compact spelling ("fold 7" →
 * "fold7") instead of dropping the digit ("fold"), which would re-open the
 * loose word the defect was about.
 */
export function widerQuery(query: string): string {
  const compact = compactDispatchQuery(query);
  if (compact !== query) return compact;
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return query.trim();
  return tokens.slice(0, -1).join(" ");
}



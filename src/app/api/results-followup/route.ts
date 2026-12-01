/**
 * REEA-398 — follow-up feed for the completion-budget results page.
 *
 * The streamed page finalizes on the completion budget (~2.8 s since REEA-693
 * item 1, ~1.8 s since REEA-756): whatever
 * answered by then is on screen with its honest coverage line, and the stream
 * closes. Hops still in flight keep running behind the finalized response (the
 * page schedules the run's `allSettled` through Next's `after()`); this route
 * hands the converged live snapshot to the open page so late offers fold in
 * in place — no reload, no bundled data:
 *  - same-worker fast path: the page registered its own run in the follow-up
 *    registry, so the feed awaits THAT run's converged chain directly — one
 *    live fan-out served the finalized document, the merge and the cache;
 *  - cross-worker path: `next start` hands requests to worker threads (43 of
 *    them measured locally), so a follow-up can land on a thread that never
 *    saw the page's registry. There the feed runs its own bounded live
 *    collection for the same query and waits for it to converge. Every hop is
 *    re-contacted live — never a bundled snapshot; the retailers that answer
 *    inside the wait window are exactly the ones the shopper is still
 *    missing, and past the REEA-291 fresh window the memo never serves stale
 *    instead of live.
 *
 * Contract: GET /api/results-followup?q=<query> answers
 *  - the converged LiveSearchResult JSON once every hop of the run has landed
 *    (bounded wait below), or
 *  - `null` when nothing useful converged in time — the page simply keeps
 *    what it rendered. Adapter status itself stays on the per-query coverage
 *    line (REEA-290); this feed only moves the late offers themselves.
 *
 * REEA-1063 — the cross-worker path runs its OWN bounded live collection
 * (up to LIVE_SEARCH_BUDGET_MS) for the same query, which made this the
 * second-most expensive unauthenticated route with no gate (OWASP API4:2023).
 * It now rides the shared per-caller limiter exactly like csp-report/health:
 * 120/min per caller (the existing shared budget; the page issues one
 * follow-up per view), denied calls answer 429 with the REEA-837 wire headers
 * and perform ZERO collection work.
 */
import type { LiveSearchResult } from "@/lib/collect/live-search";
// REEA-1261 — the fold-in answer carries the exact-model card (same seed the
// PDP and the page use).
import { exactModelShelfSeed } from "@/lib/collect/last-observation";
import { withExactModelCard } from "@/lib/exact-model-seed";
// REEA-1078 S2 — dead-lane retirement applies to this cross-worker fan-out too.
import { readLaneRetirement } from "@/lib/collect/lane-health";
import {
  collectLiveResultsStagedAdmitted,
  followUpSnapshot,
  FOLLOW_UP_WAIT_MS,
} from "@/lib/collect/live-search";
import { sanitizeSearchQuery } from "@/lib/search-params";
import { queryCacheKey } from "@/lib/query-cache";
// REEA-1154 D4 — the cross-worker fresh answer, read from the shared layer
// under the same memo identity and fresh window the page's memo uses.
import { replayFreshSharedQuerySnapshot } from "@/lib/collect/query-layer";
import { LOCALE_COOKIE, resolveUiLocale } from "@/lib/i18n";
import { isSupportedLocale } from "@/lib/locale-url";
import { checkRateLimitShared } from "@/lib/rate-limit-kv";
import { rateLimitHeaders } from "@/lib/rate-limit";
// REEA-1547 — every answer from this feed is a live read (the same-worker run
// or a bounded cross-worker collection), so the 200 and the 429 must both carry
// `cache-control: no-store`; a browser/future CDN must not replay them.
import { withNoStore } from "@/lib/public-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A converged run is bounded by LIVE_SEARCH_BUDGET_MS at the latest; the wait
// below is what this handler spends before answering, the segment ceiling
// keeps the whole request inside one short window.
export const maxDuration = 20;

/** REEA-1063 — per-caller budget for the follow-up feed (120/min). */
export const FOLLOWUP_RATE_LIMIT = { limit: 120, windowMs: 60_000 };

// Same caller key as the sibling gated routes (first X-Forwarded-For hop).
function clientKey(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0].trim() : "") || req.headers.get("x-real-ip") || "unknown";
}

/** Bounded wait for the pending run to converge.
 *
 * REEA-1001 — lives on LIVE_SEARCH_BUDGET_MS (exported from live-search) and
 * is pinned == it in live-search.test.ts: the previous standalone 8 s literal
 * predated the budget raise to 16 s, lost the race below on every serve
 * (measured convergence 13.2–16.2 s), and the feed answered `null` on every
 * request — the late Kuwait offers never folded into the open page. */

export async function GET(req: Request): Promise<Response> {
  // REEA-1063 — gate ahead of the cross-worker fan-out below: a spent caller
  // answers 429 without re-collecting the query.
  const gate = await checkRateLimitShared(
    `results-followup:${clientKey(req)}`,
    Date.now(),
    FOLLOWUP_RATE_LIMIT,
  );
  if (!gate.allowed) {
    return Response.json(
      { error: "rate limit exceeded" },
      { status: 429, headers: withNoStore(rateLimitHeaders(gate)) },
    );
  }
  const gateHeaders = withNoStore(rateLimitHeaders(gate));

  const url = new URL(req.url);
  const query = sanitizeSearchQuery(url.searchParams.get("q")) ?? "";
  // REEA-468 G5 — same resolution chain as the page (rc_locale cookie → coarse
  // Accept-Language → Arabic-script query), so the feed's snapshot selects the
  // representative titles for the SAME locale the shopper is looking at.
  const localeCookie = (req.headers.get("cookie") ?? "").match(
    new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]+)`),
  )?.[1];
  // REEA-1321 — the page states its locale on the request, because an /ar
  // document must fold in AR representative titles even when the rc_locale
  // cookie says EN (URL wins). Whitelisted only: anything else falls back to
  // the existing cookie/Accept-Language/query chain.
  const statedLocale = url.searchParams.get("locale");
  const locale = isSupportedLocale(statedLocale)
    ? statedLocale
    : resolveUiLocale(localeCookie, req.headers.get("accept-language"), query);

  // Same-worker fast path: the page's own run is still pending on this
  // thread — await its converged chain, no extra hop traffic at all.
  let pending = query ? followUpSnapshot(query, locale) : null;
  let fallbackFinal: Promise<LiveSearchResult> | null = null;
  if (!pending && query) {
    // REEA-1154 D4 — cross-worker FRESH answer first. The per-instance memo
    // and the follow-up registry are both thread-local, so a spelling that
    // lands on a worker which never ran this dispatch used to pay its OWN
    // fan-out and fold in its own, slightly different set (QA measured 5/13
    // vs 10/28 for one dispatched query). The shared layer holds the sibling
    // run's converged live answer under the same memo identity; while that
    // answer is inside the memo's fresh window it IS this dispatch's answer,
    // so serve it and skip the second fan-out. Past the window the replay is
    // honestly aged and the live path below runs — never stale-as-fresh, and
    // never bundled data.
    const shared = await replayFreshSharedQuerySnapshot<LiveSearchResult>(
      queryCacheKey(query, undefined, locale === "ar" ? "ar" : undefined),
    );
    if (shared) return Response.json(shared, { headers: gateHeaders });
    // Cross-worker path: re-collect live for this query on THIS thread.
    // Inside the REEA-291 fresh window the memo serves the last live answer
    // immediately; past it the fan-out runs again — always live-at-query-time.
    // REEA-1133 — this fallback is a page-path fan-out too, so it takes the
    // same bounded FAIL-CLOSED admission instead of bypassing the cap.
    // REEA-1207 — same retirement snapshot as the page: static retirement is
    // not permanent, so a canary-readmitted lane is dispatched here too.
    const { retired: retiredLanes, readmitted: readmittedLanes } = await readLaneRetirement();
    const staged = await collectLiveResultsStagedAdmitted(query, {
      locale,
      // REEA-1078 S2 — same dead-lane retirement set as the page's fan-out.
      retiredLanes,
      readmittedLanes,
    });
    fallbackFinal = staged.final;
    pending = followUpSnapshot(query, locale);
  }

  const waited = pending ?? fallbackFinal;
  if (!waited) return Response.json(null, { headers: gateHeaders });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    waited.catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), FOLLOW_UP_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!settled) return Response.json(null, { headers: gateHeaders });
  // REEA-1261 — the fold-in path carries the exact-model card too. The page
  // seeds its own snapshots, but this feed's converged answer can REPLACE the
  // open page's shelf when it arrives with more offer evidence
  // (preferRicherSnapshot); without the same seed the exact model the shopper
  // searched for would vanish again the moment a late lane answers. The helper
  // is idempotent, so an already-seeded snapshot is returned unchanged.
  const exactSeed = await exactModelShelfSeed(query).catch(() => null);
  const answer =
    exactSeed === null
      ? settled
      : { ...settled, products: withExactModelCard(settled.products, exactSeed, query) };
  return Response.json(answer, { headers: gateHeaders });
}

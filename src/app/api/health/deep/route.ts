/**
 * Loopback-only deep health check — the deploy verification funnel walk.
 *
 * The public `/api/health` is a cheap static liveness answer (build stamp only)
 * and never walks the site, so no outside caller can make it 503 or pay for a
 * home → results → product walk. This route keeps the original REEA-314 /
 * REEA-1266 funnel probe, and is reachable only from the host
 * (127.0.0.1 / ::1 / localhost, with no forwarded client IP). deploy.sh's
 * verify.sh gate and reemco-health.timer call it on the ACTIVE slot's loopback
 * port, where external traffic cannot reach it.
 *
 * REEA-377: the served body is the minimal shape — `{ok, build}` (verdict +
 * build stamp) — while the per-step internals (card/chip counts, fixture
 * name, checkedAt/failedAt) go to the function console instead, so the public
 * cheap route and this one leak nothing beyond the verdict.
 *
 * REEA-398 follow-up: the home and results hops read the streamed documents
 * shell-first — the hop resolves on the FIRST flush carrying the assertion
 * inputs (shell marker; card + freshness chip + click-out href) and cancels
 * the rest of the body, so a healthy deploy answers in ~1-2 s warm instead of
 * paying the ~21 s staged-collection finalize.
 *
 * REEA-1266 — the verdict is stable under concurrent page load. A results
 * render that the collection admission cap defers (REEA-1133 pending shell)
 * — or one whose completion budget closed while hops were still in flight —
 * serves a PROVISIONAL document, not a zero-result answer. That document
 * carries the `data-collection-pending` marker
 * (lib/collect/shell-markers.ts), so this probe treats it as "still working"
 * instead of answering 503 (cards=0): the app is alive and busy serving
 * shoppers. When a full walk PROVED the funnel recently, the verdict is
 * replayed from that proof inside REEMCO_HEALTH_VERDICT_REPLAY_MS (default
 * 5 min). "Still working" is bounded: a provisional streak longer than that
 * same window (no proven walk at all in it) is a real 503, so a funnel that
 * never proves itself again cannot read green forever. A SETTLED shell that
 * renders zero cards (or cards without a freshness chip) is a hard 503 too.
 *
 * REEA-1897 — the live `/api/results-followup` feed is retired (the results
 * page renders from the catalog), so this probe no longer asks it for a second
 * opinion. A zero-card document is judged on its own: a provisional shell is
 * "still working" inside the replay window, a settled zero-card document is a
 * hard 503, and the walk itself never triggers a retailer fan-out.
 */
import { after, type NextRequest } from "next/server";
import { invalidateTrendingChips } from "@/lib/trending-chips";
import { MAX_RESPONSE_BODY_BYTES, readBodyCapped } from "@/lib/collect/read-body";
import { hasCollectionPendingShell } from "@/lib/collect/shell-markers";
import { resolveBuildStamp } from "@/lib/build-stamp";
import { maybeRunDailyLinkSmoke } from "@/lib/metrics/link-smoke-runner";
// REEA-1078 S2 — the daily lane-health pass (7-day auto-retire + canary
// re-admission) rides this same timer, behind the response.
import { COLLECTORS, runLaneCanary } from "@/lib/collect/live-search";
import { maybeRunDailyLaneHealth } from "@/lib/collect/lane-health";
// REEA-1078 AC9 — the daily zone-reachability record the results page reads
// to name a blocked lane as unreachable (the daily pass that replaced the echo probe).
import { maybeRunDailyZoneStatus } from "@/lib/collect/zone-status";
import {
  FRESH_CHIP_ALT_RE as CHIP_ALT_RE,
  FRESH_CHIP_RE as CHIP_RE,
} from "@/lib/freshness-chip";
// REEA-1547 — this endpoint walks the live funnel, so it is a live read, not a
// static verdict: every answer (200, 403 or 503) must carry
// `cache-control: no-store` or a browser/future CDN could replay it.
import { withNoStore } from "@/lib/public-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// REEA-369: the funnel hops walk pages whose segment ceilings now sit at the
// measured-walk headroom tier (results and product pages; REEA-391), and a
// cold call runs home + results + product after a cold start — measured
// ~26 s end to end on the first request after a deploy. The function gets
// headroom above that sum.
export const maxDuration = 60;

const FIXTURE_QUERY = process.env.SMOKE_FIXTURE_QUERY || "sony";
// Results pages stream staged live collections (page ceilings on the 45 s
// measured-walk tier since REEA-391), so the funnel fetches get generous
// per-hop budgets under the cron window: they must cover the measured walk
// (warm ~21 s / cold ~26 s), not the ceiling itself. With the product hop at
// 12 s the first cold request spent its whole chain in connection setup +
// staged collection and aborted a page that answers inside its own budget
// right after (QA REEA-369 repro).
const HOME_TIMEOUT_MS = 12000;
const RESULTS_TIMEOUT_MS = 30000;
const PRODUCT_TIMEOUT_MS = 25000;

// REEA-283/REEA-254/REEA-1092 chip copy: the matcher lives in
// lib/freshness-chip.ts so the probe and scripts/smoke-check.mjs step 4 cannot
// drift. REEA-1069 AC10 introduced "Updated just now" / "Updated 1 minute
// ago"; the old "N minutes ago"-only matcher turned a healthy fresh deploy
// into a health 503 (run 45125867791 rolled the Shelf build back).

async function get(origin: string, path: string, timeoutMs: number) {
  return readHop(origin, path, timeoutMs);
}

/**
 * REEA-398 follow-up — shell-first hop reads with a streamed-results
 * follow-up. Results pages finalize their document in ~21 s (staged live
 * collection; REEA-391 ceilings); the funnel assertions only need the FIRST
 * flush: the shell marker on home, and real cards + a freshness chip + the
 * click-out href on results. This resolves as soon as `until` is satisfied on
 * the accumulated prefix (or the stream ends) and cancels the remaining
 * body, so a healthy deploy flips the tick in ~1-2 s warm instead of paying
 * the whole document walk. Without `until` the hop drains fully, exactly as
 * before. The bounded retry keeps its meaning: a stalled first attempt is
 * retried once against the warmed instance.
 */
async function readHop(
  origin: string,
  path: string,
  timeoutMs: number,
  until?: (html: string) => boolean,
): Promise<{ status: number; html: string }> {
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${origin}${path}`, {
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "user-agent": "reemco-health/1.0" },
      });
      // REEA-376: both hop shapes now ride the shared bounded read — the
      // shell-first short-circuit on `until`, or a fully drained body, always
      // capped at ~2 MB with an error note on overflow instead of buffering.
      const html = await readBodyCapped(res, MAX_RESPONSE_BODY_BYTES, until);
      if (res.status === 200 || attempt === 1) return { status: res.status, html };
    } catch (e) {
      lastError = (e as Error).message;
    }
  }
  throw new Error(lastError || "fetch failed");
}

// REEA-1897 — the live catalog shelf renders the design-system ProductCard
// (`data-card-title` on the title element); the retired Shelf UI used
// `.result-card`. Count both so the probe reads the live surface and a
// rollback target still passes. Skeletons never carry either marker.
function countCards(html: string): number {
  const designSystem = (html.match(/data-card-title(?:="true")?/g) || []).length;
  const legacy = (html.match(/class="[^"]*\bresult-card\b/g) || []).length;
  return designSystem + legacy;
}

// Freshness chip matchers as one pair so the until-chain and the assertion
// read the same shape (case-insensitive; legacy spellings allowed).
function countChips(html: string): number {
  return (
    (html.match(new RegExp(CHIP_RE, "gi")) || []).length +
    (html.match(new RegExp(CHIP_ALT_RE, "gi")) || []).length
  );
}

function hasChip(html: string): boolean {
  return countChips(html) >= 1;
}

// REEA-1897 — the `/api/results-followup` live feed is retired. The results
// page renders from the catalog, so a zero-card document is a verdict on its
// own: a provisional shell (render deferred at the admission cap) is "still
// working" inside the replay window, and a settled zero-card document is a
// hard 503. The probe no longer triggers a retailer fan-out to ask a second
// opinion.

// REEA-377 build stamp: on the self-hosted image the runtime falls back to
// the shipped public/__commit.txt — see lib/build-stamp.ts.
const BUILD_SHA = resolveBuildStamp();

// REEA-1266 — when the last FULL walk proved the results hop (real cards + a
// freshness chip), and when. A capacity-deferred shell replays that proof
// inside this window instead of re-walking into the same cap. The window also
// bounds "still working": once a provisional streak has run this long with no
// proven walk in it, the probe stops claiming green (see the streak state
// below). Memory-only: a fresh instance has no proof yet and says "still
// working" instead of inventing one. Kept short on purpose — a SETTLED zero
// still fails hard, so the window can never hide a genuinely broken funnel.
const HEALTH_VERDICT_REPLAY_MS = readReplayMs();

function readReplayMs(): number {
  const raw = Number(process.env.REEMCO_HEALTH_VERDICT_REPLAY_MS);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 300_000;
}

let lastGoodVerdictAtMs = 0;

// REEA-1266 — bounded "still working": a provisional shell is never an outage
// on its own, but a box that cannot PROVE its funnel for a whole replay window
// is worth a 503, so a permanently stuck funnel cannot read green forever. The
// streak starts on the first provisional answer and clears the moment a walk
// proves the results hop.
let provisionalStreakStartMs = 0;

/**
 * The deep walk is reachable only from the host. A direct loopback request
 * carries a loopback Host and a loopback forwarded address; a request that came
 * through Caddy carries the public Host and the real client IP in
 * `x-forwarded-for`. So a caller outside the box can neither pay for the walk
 * nor make its verdict fail a deploy. (A forged loopback Host alone is not
 * enough: the forwarded client address still marks the request as proxied.)
 */
function isLoopbackAddress(value: string): boolean {
  const address = value.trim().replace(/^::ffff:/i, "");
  return address === "127.0.0.1" || address === "::1" || address === "localhost" || address.startsWith("127.");
}

export function isLoopbackRequest(req: NextRequest): boolean {
  const host = req.headers.get("host") ?? "";
  const hostname = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  const loopbackHost = hostname === "127.0.0.1" || hostname === "::1" || hostname === "localhost";
  if (!loopbackHost) return false;
  const forwarded = req.headers.get("x-forwarded-for");
  if (!forwarded) return true;
  const hops = forwarded.split(",").map((hop) => hop.trim()).filter(Boolean);
  return hops.length > 0 && hops.every(isLoopbackAddress);
}

function verdictResponse(ok: boolean, reason?: string | null): Response {
  // REEA-1547 — the 200 and the 503 are both live-read answers. The body stays
  // the REEA-377 minimum; only the no-store contract is added here.
  // REEA-1689 AC4 — a 503 must NAME the reason instead of being a bare
  // verdict, so a verifier can tell a broken funnel from a proxy window. The
  // reason is the failed step's own safe summary (status codes/paths/counts,
  // never query text or identifiers).
  return Response.json(
    ok ? { ok, build: BUILD_SHA } : { ok, build: BUILD_SHA, reason: reason ?? "funnel check failed" },
    { status: ok ? 200 : 503, headers: withNoStore() },
  );
}

// REEA-1591 — the attestation contract: every answer from this route is JSON,
// including the failure path. An unexpected throw inside the walk must not
// escape to Next's error handling (which can answer an HTML boundary). The
// failure body uses the same `reason` field the funnel 503 publishes, so a
// verifier parses one shape whichever failure answered.
function failureResponse(reason: string): Response {
  return Response.json(
    { ok: false, build: BUILD_SHA, reason },
    { status: 503, headers: withNoStore() },
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  if (!isLoopbackRequest(req)) {
    return Response.json(
      { ok: false, build: BUILD_SHA, reason: "loopback-only" },
      { status: 403, headers: withNoStore() },
    );
  }
  try {
    return await walk(req);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`health ERROR build=${BUILD_SHA} reason=${message}`);
    return failureResponse(message);
  }
}

async function walk(req: NextRequest): Promise<Response> {
  // REEA-542 AC2 — this tick is the trending-chip invalidation hook: drop the
  // baked homepage chip row so the next render re-reads the event feed.
  invalidateTrendingChips();
  // REEA-1044: the scheduled probe runs on the self-hosted box behind Caddy.
  // Deriving the origin from req.url makes the probe depend on the public
  // hostname resolving and on NAT hairpin (container -> public IP -> Caddy),
  // which is exactly the hop a probe should NOT need in order to prove the
  // app is alive. REEMCO_HEALTH_ORIGIN pins it to the container's own
  // loopback; unset (Vercel) keeps the previous behaviour.
  const origin = process.env.REEMCO_HEALTH_ORIGIN || new URL(req.url).origin;
  // REEA-1078 — daily dead-link smoke, scheduled BEHIND this response. The
  // health timer (reemco-health.timer, REEA-1044) is the only scheduler the
  // deploy path installs, so it is the daily smoke's clock too: the runner's
  // shared-KV day guard makes this a no-op after the day's run. `after()` keeps
  // the (network-heavy) smoke off the health response, and the runner never
  // throws into the verdict.
  after(() => maybeRunDailyLinkSmoke({ origin }));
  // REEA-1078 S2 — dead-lane retirement, once per UTC day, behind the same
  // response: evaluate the 7-day all-failure rule over the persisted per-lane
  // evidence, then canary every retired lane once through its REAL adapter.
  // N consecutive canary answers re-admit the lane; a failure resets the
  // streak. Best-effort — the runner never throws into the verdict.
  // REEA-1078 AC9 — refresh the zone-reachability record once per UTC day so
  // the "unreachable" label never depends on a separate probe. Same
  // probe shape as the echo zone cells; behind the response, never in it.
  after(() => maybeRunDailyZoneStatus());
  after(() =>
    maybeRunDailyLaneHealth({
      // Every declared lane: the runner derives the active set from the
      // persisted retirement state, so a canary-readmitted lane is evaluated
      // by the 7-day rule again.
      allLanes: COLLECTORS.map((c) => c.merchant),
      canaryTargets: COLLECTORS.map((c) => ({
        merchant: c.merchant,
        canary: (merchant: string) => runLaneCanary(merchant),
      })),
    }),
  );
  const failed: string[] = [];
  // REEA-1665 recurrence — the zero-card branch records shape flags (was the
  // shell provisional, did the feed answer) beside the counts, so a 503's log
  // line names which evidence was missing.
  const checks: Record<string, string | number | boolean> = {};

  // step 1 — home renders the app shell (header nav is part of the shell).
  // Chrome v2 ships the shell as `sc-header`; the v1 `site-header` spelling is
  // still accepted so a rollback target passes the same probe.
  const hasShell = (html: string) => html.includes("sc-header") || html.includes("site-header");
  try {
    const home = await readHop(origin, "/", HOME_TIMEOUT_MS, hasShell);
    if (home.status !== 200 || !hasShell(home.html)) {
      failed.push(`home status=${home.status} shell=${hasShell(home.html)}`);
    } else {
      checks.home = "pass";
    }
  } catch (e) {
    failed.push(`home fetch failed: ${(e as Error).message}`);
  }

  // steps 2+4 — fixture query returns real cards wearing freshness chips.
  // The until-chain stops at the first flush that already answers all three
  // assertion inputs (card + chip + click-out href); the late streamed
  // offers are not needed to flip the tick green (REA-398 follow-up).
  let productHref = "";
  try {
    const res = await readHop(
      origin,
      `/results?q=${encodeURIComponent(FIXTURE_QUERY)}`,
      RESULTS_TIMEOUT_MS,
      (h) => countCards(h) >= 1 && hasChip(h) && h.includes('href="/product/'),
    );
    const cards = countCards(res.html);
    const chips = countChips(res.html);
    if (res.status !== 200) {
      failed.push(`results status=${res.status} cards=${cards}`);
    } else if (cards >= 1 && chips >= 1) {
      checks.results = "pass";
      checks.cards = cards;
      checks.freshnessChips = chips;
      const link = res.html.match(/href="(\/product\/[^"]+)"/);
      productHref = link ? link[1] : "";
    } else if (cards < 1) {
      // REEA-1897 — a zero-card document is the verdict. The live follow-up
      // feed is retired, so the probe no longer asks a second opinion: a
      // PROVISIONAL shell (render deferred at the admission cap) is "still
      // working" inside the replay window, and a settled zero-card document is
      // a hard 503. The replay window still requires a recently PROVEN walk
      // (real cards + a freshness chip), so a funnel that never proves itself
      // cannot read green forever.
      const now = Date.now();
      const provisional = hasCollectionPendingShell(res.html);
      // Internals (card counts, which verdict) stay on the console; the served
      // body keeps the minimal `{ok, build}` shape (REEA-377).
      checks.shellCards = cards;
      checks.shellFreshnessChips = chips;
      checks.shellProvisional = provisional;
      if (provisional) {
        const proofAgeMs =
          lastGoodVerdictAtMs > 0 ? now - lastGoodVerdictAtMs : Number.POSITIVE_INFINITY;
        if (provisionalStreakStartMs === 0) provisionalStreakStartMs = now;
        const streakMs = now - provisionalStreakStartMs;
        if (proofAgeMs <= HEALTH_VERDICT_REPLAY_MS) {
          checks.results = "replay";
          checks.replayedVerdictAgeS = Math.round(proofAgeMs / 1000);
        } else if (streakMs > HEALTH_VERDICT_REPLAY_MS) {
          // No proven walk inside a full replay window: "still working" has run
          // out of credit, so this is a real failure, not probe noise.
          checks.results = "unproven";
          checks.provisionalForS = Math.round(streakMs / 1000);
          failed.push(
            `results provisional for ${Math.round(streakMs / 1000)}s with no proven walk`,
          );
        } else {
          checks.results = "still-working";
        }
      } else {
        // A settled document at zero cards ran and produced nothing, so 503
        // stays honest.
        checks.results = "settled-zero";
        failed.push(`results status=${res.status} cards=0`);
      }
      console.warn(
        `health ${provisional ? "provisional shell" : "settled zero"} origin=${origin} cards=${cards} chips=${chips} provisional=${provisional} verdict=${checks.results} replayedVerdictAgeS=${checks.replayedVerdictAgeS ?? "none"} provisionalForS=${checks.provisionalForS ?? "none"}`,
      );
    } else {
      failed.push(`results has ${cards} cards but no freshness chip`);
    }
  } catch (e) {
    failed.push(`results fetch failed: ${(e as Error).message}`);
  }

  // step 3 — the click-out product page resolves (skip when the first card
  // carries only an external offer link; its liveness is not ours to assert).
  if (failed.length === 0 && productHref) {
    try {
      const prod = await get(origin, productHref, PRODUCT_TIMEOUT_MS);
      if (prod.status !== 200) failed.push(`product ${productHref} status=${prod.status}`);
      else checks.product = "pass";
    } catch (e) {
      failed.push(`product fetch failed: ${(e as Error).message}`);
    }
  }

  const ok = failed.length === 0;
  // REEA-1266 — only a walk that PROVED the results hop (real cards + a
  // freshness chip) refreshes the replay clock and clears the provisional
  // streak. A "still working" answer is green but is not evidence, so it must
  // not extend the window it replays.
  if (ok && checks.results === "pass") {
    lastGoodVerdictAtMs = Date.now();
    provisionalStreakStartMs = 0;
  }
  const checkedAt = new Date().toISOString();
  // Internals to console logs only (REEA-377): the served body stays the
  // minimal {ok, build} shape.
  // REEA-1044: the origin is logged so a failed hop names the URL it tried —
  // on a self-hosted box the difference between loopback and the public
  // hostname is the whole diagnosis.
  const detail = `origin=${origin} fixture=${FIXTURE_QUERY} checks=${JSON.stringify(checks)} failedAt=${JSON.stringify(failed)} checkedAt=${checkedAt}`;
  if (ok) console.log(`health pass ${detail}`);
  else console.error(`health FAIL ${detail}`);
  return verdictResponse(ok, failed[0]);
}

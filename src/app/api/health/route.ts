/**
 * REEA-314 — scheduled smoke endpoint for Vercel Cron.
 *
 * Vercel Cron (`crons` in vercel.json, hourly at :17) GETs this route. It runs
 * the same funnel assertions as scripts/smoke-check.mjs steps 1-4 but with
 * plain server-side fetches against the app's own rendered pages, so it fits
 * the cron's short response budget (no headless browser here — that stays in
 * scripts/smoke-check.mjs for Actions/dispatch runs).
 *
 * Deterministic by design: the fixture query matches the seeded catalog the
 * smoke script uses too ("sony"), so a pass means the real shopper funnel —
 * live offers included — renders on the deployed artifact.
 *
 * Assertions mirror the smoke script: step 1 home renders the app shell;
 * step 2 the fixture query yields at least one real result card with a
 * freshness chip; step 3 a card's product page resolves. Failure => HTTP 503
 * naming the failed step, visible in Vercel cron/deployment logs. Skeletons
 * render class skeleton-card (never result-card), so any result-card match is
 * a real card.
 *
 * REEA-377: the served body is the minimal shape — `{ok, build}` (verdict +
 * build stamp) — while the per-step internals (card/chip counts, fixture
 * name, checkedAt/failedAt) go to the function console instead, so a public
 * GET leaks nothing beyond the verdict. GET shares the REEA-37 limiter
 * (REEA-826: per serverless instance — memory-only buckets; REEA-827: the
 * fixed-window counter rides the shared KV when bound, making the budget
 * deployment-wide): while inside
 * the limit the funnel runs and its verdict is
 * cached in memory; past the limit the cached verdict is replayed without a
 * re-walk, so hammering one anonymous endpoint cannot re-run the whole site
 * walk on every hit. Step 3 stays a hard assertion; its hop budget (25 s,
 * REEA-391 tier) covers the measured cold walk so a healthy funnel flips the
 * scheduled tick green rather than sitting at 503.
 *
 * REEA-398 follow-up: the home and results hops read the streamed documents
 * shell-first — the hop resolves on the FIRST flush carrying the assertion
 * inputs (shell marker; card + freshness chip + click-out href) and cancels
 * the rest of the body, so the tick answers in ~1-2 s warm instead of paying
 * the ~21 s staged-collection finalize. The served body keeps the minimal
 * `{ok, build}` shape either way.
 *
 * REEA-1266 — the verdict is stable under concurrent page load. A results
 * render that the collection admission cap defers (REEA-1133 pending shell)
 * — or one whose completion budget closed while hops were still in flight —
 * serves a PROVISIONAL document, not a zero-result answer. That document
 * carries the `data-collection-pending` marker
 * (lib/collect/shell-markers.ts), so this probe treats it as "still working"
 * instead of answering 503 (cards=0): the app is alive and busy serving
 * shoppers, and the follow-up feed folds the real answer in behind the
 * response. When a full walk PROVED the funnel recently, the verdict is
 * replayed from that proof inside REEMCO_HEALTH_VERDICT_REPLAY_MS (default
 * 5 min) — the same "replay a recent good verdict" idea the REEA-37 limiter
 * already applies, scoped to the capacity-deferral case only. "Still working"
 * is bounded: a provisional streak longer than that same window (no proven
 * walk at all in it) is a real 503, so a funnel that never proves itself
 * again cannot read green forever. A SETTLED shell that renders zero cards
 * (or cards without a freshness chip) is a hard 503 too: only evidence of a
 * broken funnel fails the probe.
 *
 * REEA-1665 — the live box showed the converse failure: a provisional shell
 * served zero cards while the same stamp's follow-up feed served live cards,
 * and the probe answered 503. Two fixes: the pending-marker matcher now also
 * recognises the CollectionStrip loading fallback / first-flush ghost (the
 * StageCoverage marker can sit behind a Suspense boundary and never reach the
 * served bytes), and a provisional shell is PROVEN by asking the follow-up
 * feed for live cards — the exact route the open page calls. A card there is
 * evidence the shelf serves, so the probe answers 200 and refreshes the replay
 * clock; a null/empty feed proves nothing and the existing replay and bounded
 * "still working" rules apply.
 *
 * REEA-1665 recurrence — the same symptom came back on a head that contains
 * the first fix, so the fix was incomplete in two ways, both now closed:
 *  (1) the proof path only ran for shells carrying a pending marker; a SETTLED
 *      zero-card document still hard-503'd without ever asking the feed, even
 *      though the feed is what folds live offers into the open page. Every
 *      zero-card document now asks the feed first; a settled zero whose feed is
 *      also empty stays a hard 503 (the guard is preserved).
 *  (2) the probe's follow-up client timeout (15 s) was SHORTER than the feed's
 *      own wait budget (FOLLOW_UP_WAIT_MS, 16 s), so a late-converging
 *      collection — exactly the slow moment the probe exists to judge — was
 *      aborted before the feed could answer and read as "no evidence". The
 *      budget now outlasts the feed's wait plus its post-convergence seed read,
 *      and a non-answer is recorded as UNKNOWN rather than as an empty shelf.
 */
import { after, type NextRequest } from "next/server";
import { checkRateLimitShared } from "@/lib/rate-limit-kv";
import { invalidateTrendingChips } from "@/lib/trending-chips";
import { MAX_RESPONSE_BODY_BYTES, readBodyCapped } from "@/lib/collect/read-body";
import { hasCollectionPendingShell } from "@/lib/collect/shell-markers";
import { resolveBuildStamp } from "@/lib/build-stamp";
import { maybeRunDailyLinkSmoke } from "@/lib/metrics/link-smoke-runner";
// REEA-1078 S2 — the daily lane-health pass (7-day auto-retire + canary
// re-admission) rides this same timer, behind the response.
import { COLLECTORS, FOLLOW_UP_WAIT_MS, runLaneCanary } from "@/lib/collect/live-search";
import { maybeRunDailyLaneHealth } from "@/lib/collect/lane-health";
// REEA-1078 AC9 — the daily zone-reachability record the results page reads
// to name a blocked lane as unreachable (same probes /api/echo reports).
import { maybeRunDailyZoneStatus } from "@/lib/collect/zone-status";
import {
  FRESH_CHIP_ALT_RE as CHIP_ALT_RE,
  FRESH_CHIP_RE as CHIP_RE,
} from "@/lib/freshness-chip";
// REEA-1547 — this endpoint walks the live funnel on every cache miss, so it
// is a live read, not a static verdict: every answer (200 or 503) must carry
// `cache-control: no-store` or a browser/future CDN could replay it.
import { withNoStore } from "@/lib/public-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// REEA-369: the funnel hops walk pages whose segment ceilings now sit at the
// measured-walk headroom tier (results and product pages; REEA-391), and a
// cold cron call runs home + results + product after a cold start — measured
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

// Offer/product cards render as <article class="result-card ..."> (see
// OfferCard/ProductResultCard); skeletons use skeleton-card and never match.
function countCards(html: string): number {
  return (html.match(/class="[^"]*\bresult-card\b/g) || []).length;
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

// REEA-1665 — a zero-card document is not a verdict on its own: the open page's
// follow-up feed (the SAME route the shopper's page calls, /api/results-
// followup) is where the shelf's real answer lands. Asking it is how the probe
// tells "still collecting but serving live cards" apart from "the funnel is
// producing nothing".
//
// REEA-1665 recurrence — the probe's own budget must OUTLAST the feed's wait.
// The feed answers by FOLLOW_UP_WAIT_MS (16 s) at the latest, plus its
// post-convergence exact-model seed read. The first fix used a flat 15 s
// client timeout, so the probe aborted the one call that could have proved the
// shelf exactly when the collection converged late — the slowest, most
// interesting moment — and then answered 503 on "no evidence". A 15 s abort is
// strictly worse than the feed's own honest `null`: it turns a late-but-live
// shelf into an outage. Budget = the feed's wait + 8 s for the seed read and
// loopback transport; still far inside this route's 60 s ceiling.
export const FOLLOWUP_TIMEOUT_MS = FOLLOW_UP_WAIT_MS + 8_000;

function countFollowupCards(json: unknown): number {
  if (!json || typeof json !== "object") return 0;
  const products = (json as { products?: unknown }).products;
  if (!Array.isArray(products)) return 0;
  return products.filter((p) => {
    if (!p || typeof p !== "object") return false;
    const offers = (p as { offers?: unknown }).offers;
    return Array.isArray(offers) && offers.length > 0;
  }).length;
}

/**
 * One follow-up read, with its outcome distinguished on purpose:
 *  - `answered: true`  — the feed answered (cards>0 is proof the shelf serves;
 *    cards=0 is the feed's own honest "nothing converged").
 *  - `answered: false` — the feed did not answer inside the budget (timeout,
 *    transport error, non-200). That is UNKNOWN, not proof of an empty shelf:
 *    the caller must not read it as "the funnel produced nothing".
 */
type FollowupRead = { cards: number; answered: boolean };

async function readFollowup(origin: string, query: string): Promise<FollowupRead> {
  try {
    const res = await fetch(`${origin}/api/results-followup?q=${encodeURIComponent(query)}`, {
      redirect: "follow",
      signal: AbortSignal.timeout(FOLLOWUP_TIMEOUT_MS),
      headers: { "user-agent": "reemco-health/1.0", accept: "application/json" },
    });
    if (res.status !== 200) return { cards: 0, answered: false };
    const text = await readBodyCapped(res, MAX_RESPONSE_BODY_BYTES);
    return { cards: countFollowupCards(JSON.parse(text)), answered: true };
  } catch {
    return { cards: 0, answered: false };
  }
}

// REEA-377 build stamp: Vercel injects VERCEL_GIT_COMMIT_SHA at build time
// (same value the build command writes to public/__commit.txt). Not a secret;
// a short SHA is what rollback instructions reference. REEA-1051: on the
// self-hosted image that variable exists only at BUILD time, so the runtime
// falls back to the shipped public/__commit.txt — see lib/build-stamp.ts.
const BUILD_SHA = resolveBuildStamp();

// Last funnel verdict, memory-only — same lifecycle as the rate-limit buckets
// in lib/rate-limit.ts; a new instance simply re-runs the funnel once.
let lastVerdict: { ok: boolean; reason?: string } | null = null;

// REEA-1266 — when the last FULL walk proved the results hop (real cards + a
// freshness chip), and when. A capacity-deferred shell replays that proof
// inside this window instead of re-walking into the same cap. The window also
// bounds "still working": once a provisional streak has run this long with no
// proven walk in it, the probe stops claiming green (see the streak state
// below). Memory-only, like lastVerdict above: a fresh instance has no proof
// yet and says "still working" instead of inventing one. Kept short on
// purpose — a SETTLED zero still fails hard, so the window can never hide a
// genuinely broken funnel.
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

// Same caller key as the /api/events limiter (client IP from the proxy chain).
function clientKey(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0].trim() : "") || req.headers.get("x-real-ip") || "unknown";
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
// escape to Next's error handling (which can answer an HTML boundary), and a
// deterministic fault-injection switch lets a served stamp prove that contract
// on demand (`?fault=1` = honest 503 JSON; `?fault=throw` = a real throw that
// the guard below converts to the same JSON shape). The failure body uses the
// same `reason` field the REEA-1689 funnel 503 publishes, so a verifier parses
// one shape whichever failure answered.
function failureResponse(reason: string): Response {
  return Response.json(
    { ok: false, build: BUILD_SHA, reason },
    { status: 503, headers: withNoStore() },
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  try {
    // REEA-1591 — fault injection, read before any funnel work so a probe can
    // force the failure path on a healthy box and measure the exact body it
    // serves. Both switches answer the same JSON contract; `throw` exercises
    // the catch block instead of returning directly.
    const fault = new URL(req.url).searchParams.get("fault");
    if (fault === "throw") throw new Error("REEA-1591 fault injection (throw)");
    if (fault !== null) return failureResponse("fault-injection");
    return await walk(req);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`health ERROR build=${BUILD_SHA} reason=${message}`);
    return failureResponse(message);
  }
}

async function walk(req: NextRequest): Promise<Response> {
  // REEA-542 AC2 — this hourly tick is the trending-chip invalidation hook:
  // drop the baked homepage chip row so the next render re-reads the event
  // feed. Before the limiter gate on purpose — the bump is a memory-only
  // assignment, so even a replayed-verdict hit still advances the chip hour.
  invalidateTrendingChips();
  // REEA-377: reuse the REEA-37 limiter on the GET path. Inside the window
  // the funnel runs (and caches its verdict); past it the cached verdict is
  // replayed so repeated hits do not each re-walk home → results → product.
  const gate = await checkRateLimitShared(clientKey(req), Date.now());
  if (!gate.allowed && lastVerdict) return verdictResponse(lastVerdict.ok, lastVerdict.reason);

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
  // the "unreachable" label never depends on someone hitting /api/echo. Same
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
      // REEA-1665 recurrence — a ZERO-CARD document is never a verdict on its
      // own, settled or provisional. The served shell can carry no cards while
      // the open page's own follow-up feed folds live offers in behind the
      // response (the same route the shopper's page calls), and a settled
      // document is a snapshot of ONE collection attempt: a later feed read can
      // legitimately serve the offers that attempt missed. So the probe asks
      // the feed BEFORE it can call the funnel broken. Live cards there are
      // proof the shelf serves for this fixture (200, replay clock refreshed).
      //
      // The settled-zero guard is preserved: a settled document whose feed also
      // answers EMPTY is still a hard 503, so a genuinely broken funnel cannot
      // hide behind the feed. A feed that does not answer is UNKNOWN, not proof
      // of an empty shelf — for a provisional shell that falls through to the
      // existing replay / bounded "still working" rules, and for a settled
      // document the document's own zero stands.
      const now = Date.now();
      const provisional = hasCollectionPendingShell(res.html);
      const followup = await readFollowup(origin, FIXTURE_QUERY);
      // Internals (card counts, which verdict) stay on the console; the served
      // body keeps the minimal `{ok, build}` shape (REEA-377).
      checks.shellCards = cards;
      checks.shellFreshnessChips = chips;
      checks.shellProvisional = provisional;
      checks.followupCards = followup.cards;
      checks.followupAnswered = followup.answered;
      if (followup.cards >= 1) {
        checks.results = "followup";
        lastGoodVerdictAtMs = now;
        provisionalStreakStartMs = 0;
      } else if (provisional) {
        // REEA-1266 — a PROVISIONAL shell (render deferred at the collection
        // cap, or finalized while hops were still in flight) is "still
        // working", not a zero-result verdict. Replay the last PROVEN walk
        // inside the window; with no recent proof, say so instead of inventing
        // one. The streak cap keeps this from masking a funnel that never
        // proves itself again.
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
        // A SETTLED document at zero cards whose feed answered nothing (or did
        // not answer at all) is still a real failure: the funnel ran and
        // produced nothing, so 503 stays honest.
        checks.results = "settled-zero";
        failed.push(
          `results status=${res.status} cards=0 followupCards=${followup.cards} followupAnswered=${followup.answered}`,
        );
      }
      console.warn(
        `health ${provisional ? "provisional shell" : "settled zero"} origin=${origin} cards=${cards} chips=${chips} provisional=${provisional} followupCards=${followup.cards} followupAnswered=${followup.answered} verdict=${checks.results} replayedVerdictAgeS=${checks.replayedVerdictAgeS ?? "none"} provisionalForS=${checks.provisionalForS ?? "none"}`,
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
  // Internals to console logs only (REEA-377): Vercel function logs keep the
  // full step detail, the served body stays the minimal {ok, build} shape.
  // REEA-1044: the origin is logged so a failed hop names the URL it tried —
  // on a self-hosted box the difference between loopback and the public
  // hostname is the whole diagnosis.
  const detail = `origin=${origin} fixture=${FIXTURE_QUERY} checks=${JSON.stringify(checks)} failedAt=${JSON.stringify(failed)} checkedAt=${checkedAt}`;
  if (ok) console.log(`health pass ${detail}`);
  else console.error(`health FAIL ${detail}`);
  lastVerdict = { ok, reason: ok ? undefined : failed[0] };
  return verdictResponse(ok, failed[0]);
}

/**
 * REEA-1407 — the Xcite lane: real-cause diagnosis, bounded transient retry,
 * and the raised must-carry floor.
 *
 * The board's escalation: 133 Xcite washing machines, none on Reemco's shelf.
 * `/api/lane-health` measured 38,249 attempts / 12,938 failures (66.2%) and the
 * 50% floor called the lane healthy; the live note was the opaque `fetch failed`.
 *
 * Pins in this fixture:
 *  1. DIAGNOSIS — the note names the walked cause (ECONNRESET / DNS / TLS /
 *     AggregateError member), not undici's top-level `fetch failed`, and the
 *     classifier separates network failures from HTTP rejections.
 *  2. RETRY (AC-2) — a forced transient failure is retried with backoff before
 *     the lane can be labelled no-response; the ladder is bounded and stops
 *     when the per-query budget cannot fit another attempt. Non-must-carry
 *     lanes keep the shipped single retry.
 *  3. POLICY (AC-3) — Xcite is judged against a 95% must-carry floor: 66.2% is
 *     quarantined and named as a breach, 96% is healthy, and the served
 *     `/api/lane-health` publishes the number, the reasoning and today's
 *     partial bucket so the fix is observable before the week rolls over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BlockedLaneError,
  COLLECTORS,
  XCITE_ALGOLIA_URL,
  XCITE_MAX_REDIRECTS,
  classifyLaneError,
  collectSettled,
  fetchFollowingCookies,
} from "@/lib/collect/live-search";
import {
  DEFAULT_RETRY_BACKOFF_MS,
  MUST_CARRY_RETRY_BACKOFF_MS,
  MUST_CARRY_WINDOW_ABORT_BACKOFF_MS,
  causeChainOf,
  describeLaneError,
  firstCauseCode,
  isTransientCauseCode,
  laneRetryDelaysMs,
} from "@/lib/collect/lane-retry";
import {
  LANE_REQUIRED_FLOORS,
  computeLaneQuarantine,
  isMustCarryLane,
  laneHealthTable,
  laneQuarantineWindow,
  laneSuccessFloor,
  requiredLaneBreaches,
} from "@/lib/collect/lane-quarantine";
import type { LaneHealthState } from "@/lib/collect/lane-health";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");

/** The real undici shape: a top-level TypeError whose cause carries the code. */
function fetchFailed(code = "ECONNRESET", message = "read ECONNRESET"): TypeError {
  const cause = Object.assign(new Error(message), { code });
  return new TypeError("fetch failed", { cause });
}

/** autoSelectFamily's all-addresses-failed shape. */
function aggregateFetchFailed(): TypeError {
  const member = Object.assign(new Error("connect ECONNREFUSED 45.60.33.202:443"), {
    code: "ECONNREFUSED",
  });
  const cause = Object.assign(new AggregateError([member], "all addresses failed"), {
    code: "ECONNREFUSED",
  });
  return new TypeError("fetch failed", { cause });
}

type Collector = Parameters<typeof collectSettled>[0];

function collector(merchant: string, collect: Collector["collect"]): Collector {
  return { merchant, country: "KW", collect };
}

const noFetch = (async () => {
  throw new Error("the injected collectors never fetch");
}) as unknown as typeof fetch;

const HIT = {
  title: "Samsung Front Load Washing Machine 9 kg",
  merchant: "Xcite",
  country: "KW" as const,
  price: 179,
  currency: "KWD",
  url: "https://www.xcite.com/samsung-washing-machine/p",
  inStock: true,
};

describe("REEA-1407 diagnosis — the note names the real cause", () => {
  it("appends the walked cause code to undici's opaque fetch failure", () => {
    expect(describeLaneError(fetchFailed())).toBe("fetch failed (ECONNRESET)");
    expect(firstCauseCode(fetchFailed("EAI_AGAIN", "getaddrinfo EAI_AGAIN www.xcite.com"))).toBe("EAI_AGAIN");
  });

  it("walks AggregateError members (autoSelectFamily per-address failures)", () => {
    const err = aggregateFetchFailed();
    const chain = causeChainOf(err);
    expect(chain[0]?.code).toBe("ECONNREFUSED");
    expect(chain[0]?.members?.[0]?.code).toBe("ECONNREFUSED");
    expect(firstCauseCode(err)).toBe("ECONNREFUSED");
    expect(describeLaneError(err)).toBe("fetch failed (ECONNREFUSED)");
  });

  it("keeps HTTP-level rejections verbatim (no invented cause)", () => {
    expect(describeLaneError(new Error("HTTP 403"))).toBe("HTTP 403");
    expect(describeLaneError(new Error("HTTP 503"))).toBe("HTTP 503");
  });

  it("classifies network failures apart from HTTP rejections", () => {
    expect(classifyLaneError(fetchFailed())).toBe("transient_network");
    expect(classifyLaneError(aggregateFetchFailed())).toBe("transient_network");
    expect(classifyLaneError(new TypeError("fetch failed"))).toBe("transient_network");
    expect(classifyLaneError(new Error("HTTP 429"))).toBe("http_rate_limit");
    expect(classifyLaneError(new Error("HTTP 503"))).toBe("http_server");
    expect(classifyLaneError(new Error("HTTP 403"))).toBe("http_rejection");
    expect(classifyLaneError(new BlockedLaneError())).toBe("blocked");
    const abort = Object.assign(new Error("The operation was aborted due to timeout"), {
      name: "TimeoutError",
    });
    expect(classifyLaneError(abort)).toBe("window_abort");
    expect(isTransientCauseCode("ECONNRESET")).toBe(true);
    expect(isTransientCauseCode("HTTP 404")).toBe(false);
  });

  it("gives the must-carry lane a deeper ladder, everyone else the shipped one", () => {
    expect(laneRetryDelaysMs("Xcite", "transient_network")).toEqual(MUST_CARRY_RETRY_BACKOFF_MS);
    expect(laneRetryDelaysMs("Xcite", "http_server")).toEqual(MUST_CARRY_RETRY_BACKOFF_MS);
    expect(laneRetryDelaysMs("Xcite", "http_rejection")).toEqual(DEFAULT_RETRY_BACKOFF_MS);
    expect(laneRetryDelaysMs("Xcite", "unknown")).toEqual(DEFAULT_RETRY_BACKOFF_MS);
    expect(laneRetryDelaysMs("Blink", "transient_network")).toEqual(DEFAULT_RETRY_BACKOFF_MS);
    expect(laneRetryDelaysMs("Xcite", "blocked")).toEqual([]);
    // REEA-1633 — a must-carry lane's OWN window abort is retried once even
    // when the bet2 fail-fast flag is on; the collector opens a fresh window
    // per attempt, so this is not the doomed retry S1a forbids.
    // REEA-1686 — the retry stays and is exactly one attempt: the Xcite window
    // is sized (7.8 s) so that this retry still fits the 16 s budget
    // (7.8 + 0.4 + 7.8 = 16.0 s), which is why the window did not grow further.
    expect(MUST_CARRY_WINDOW_ABORT_BACKOFF_MS).toEqual([400]);
    expect(laneRetryDelaysMs("Xcite", "window_abort")).toEqual(
      MUST_CARRY_WINDOW_ABORT_BACKOFF_MS,
    );
    expect(laneRetryDelaysMs("Xcite", "window_abort", { failFast: false })).toEqual(
      MUST_CARRY_WINDOW_ABORT_BACKOFF_MS,
    );
    // Every other lane keeps the shipped posture: terminal with the flag on,
    // one REEA-290 retry with it off (REEA-1009 §9).
    expect(laneRetryDelaysMs("Blink", "window_abort")).toEqual([]);
    expect(laneRetryDelaysMs("Blink", "window_abort", { failFast: false })).toEqual(
      DEFAULT_RETRY_BACKOFF_MS,
    );
  });
});

describe("REEA-1407 — the Xcite edge hop (redirect loop from the deployed egress)", () => {
  const HITS = {
    results: [
      {
        hits: [
          {
            name: "Samsung Front Load Washing Machine 9 kg",
            price: 179,
            slug: "samsung-front-load-washing-machine-9kg",
            currency: "KWD",
            inStock: true,
          },
        ],
      },
    ],
  };

  it("carries the edge's Set-Cookie across a redirect instead of looping", async () => {
    const calls: Array<{ url: string; cookie: string | null }> = [];
    const impl = (async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(url), cookie: headers.get("cookie") });
      if (calls.length === 1) {
        return new Response("", {
          status: 302,
          headers: { location: "/api/algolia/proxy?incap=1", "set-cookie": "incap_ses_1=abc123; Path=/" },
        });
      }
      return new Response(JSON.stringify(HITS), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const { res, hops } = await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(4_000),
    );
    expect(hops.map((h) => h.status)).toEqual([302, 200]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.cookie).toBeNull();
    // The seeded cookie is replayed on the next hop — without this undici
    // loops until the 20-redirect ceiling (`redirect count exceeded`).
    expect(calls[1]?.cookie).toContain("incap_ses_1=abc123");
    const parsed = (await res.json()) as typeof HITS;
    expect(parsed.results[0]?.hits).toHaveLength(1);
  });

  it("rotates identities when the edge rejects one (403 → next identity)", async () => {
    const seen: string[] = [];
    const impl = (async (_url: string, init?: RequestInit) => {
      const ua = new Headers(init?.headers).get("user-agent") ?? "plain";
      seen.push(ua);
      if (ua === "bot-A") {
        return new Response("blocked", {
          status: 403,
          headers: { "set-cookie": "visid_incap_9=seeded; Path=/" },
        });
      }
      return new Response(JSON.stringify(HITS), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const { res, hops } = await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(4_000),
      { identities: [{ "user-agent": "bot-A" }, { "user-agent": "chrome-B" }] },
    );
    expect(seen).toEqual(["bot-A", "chrome-B"]);
    expect(hops.map((h) => h.status)).toEqual([403, 200]);
    expect(res.status).toBe(200);
  });

  it("attaches the hop trace to a rejected ladder (403 readable as a chain)", async () => {
    const impl = (async () =>
      new Response("blocked", { status: 403 })) as unknown as typeof fetch;
    const err = await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST" },
      AbortSignal.timeout(4_000),
      { identities: [{ "user-agent": "bot-A" }, { "user-agent": "chrome-B" }] },
    ).then(
      () => {
        throw new Error("expected the ladder to be rejected");
      },
      (e: unknown) => e as Error & { hops?: Array<{ status: number }> },
    );
    expect(err.message).toBe("HTTP 403");
    expect(err.hops?.map((h) => h.status)).toEqual([403, 403]);
    expect(classifyLaneError(err)).toBe("http_rejection");
  });

  it("gives up honestly after the bounded redirect budget", async () => {
    const impl = (async () =>
      new Response("", {
        status: 302,
        headers: { location: "/api/algolia/proxy?again=1", "set-cookie": "incap_ses_1=abc123; Path=/" },
      })) as unknown as typeof fetch;
    await expect(
      fetchFollowingCookies(impl as never, XCITE_ALGOLIA_URL, { method: "POST" }, AbortSignal.timeout(4_000)),
    ).rejects.toThrow(new RegExp(`redirect loop after ${XCITE_MAX_REDIRECTS} hops`));
    expect(classifyLaneError(new Error(`redirect loop after ${XCITE_MAX_REDIRECTS} hops (HTTP 302)`))).toBe(
      "transient_network",
    );
  });

  it("the Xcite collector parses a cookie-cleared answer into live hits", async () => {
    const calls: string[] = [];
    const impl = (async (url: string) => {
      calls.push(url);
      const searchHops = calls.filter((u) => u.includes("/api/algolia/proxy")).length;
      if (searchHops === 1) {
        return new Response("", {
          status: 302,
          headers: { location: "/api/algolia/proxy?incap=1", "set-cookie": "visid_incap_9=xyz; Path=/" },
        });
      }
      return new Response(JSON.stringify(HITS), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const xcite = COLLECTORS.find((c) => c.merchant === "Xcite")!;
    const hits = await xcite.collect("washing machine", impl as never);
    // REEA-1407 pins the cookie-cleared SEARCH hop: request + cookie replay.
    // REEA-1466 adds one live coupon hop (the PDP), which is not a search
    // re-fetch; it answers the non-PDP body above, so no coupon is invented.
    expect(calls.filter((u) => u.includes("/api/algolia/proxy"))).toHaveLength(2);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.merchant).toBe("Xcite");
    expect(hits[0]?.url).toBe("https://www.xcite.com/samsung-front-load-washing-machine-9kg/p");
    expect(hits[0]?.price).toBe(179);
    expect(hits[0]?.coupon).toBeUndefined();
  });
});

describe("REEA-1407 AC-2 — a transient failure is retried before no-response", () => {
  it("recovers a dropped connection on the retry (forced-failure control)", async () => {
    let calls = 0;
    const lane = collector("Xcite", async () => {
      calls += 1;
      // Two dropped connections, then the real payload: the exact shape a
      // flaky retailer edge produces. One attempt would have deleted Xcite.
      if (calls <= 2) throw fetchFailed();
      return [HIT];
    });
    const settled = await collectSettled(lane, "washing machine", noFetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(calls).toBe(3);
    expect(settled.error).toBeUndefined();
    expect(settled.hits).toHaveLength(1);
    expect(settled.hits[0]?.merchant).toBe("Xcite");
    expect(settled.hits[0]?.collectedAt).toBeTruthy();
  });

  it("settles no-response only after the bounded ladder, with the real cause", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const lane = collector("Xcite", async () => {
      calls += 1;
      throw fetchFailed();
    });
    const pending = collectSettled(lane, "washing machine", noFetch, {
      deadlineAt: Date.now() + 16_000,
    });
    await vi.runAllTimersAsync();
    const settled = await pending;
    vi.useRealTimers();
    // 1 first attempt + the three must-carry pauses (400/1200/3000 ms).
    expect(calls).toBe(1 + MUST_CARRY_RETRY_BACKOFF_MS.length);
    expect(settled.hits).toEqual([]);
    expect(settled.error).toBe("fetch failed (ECONNRESET)");
    expect(settled.errorClass).toBe("transient_network");
  });

  it("never starts a retry the per-query budget cannot fit", async () => {
    let calls = 0;
    const lane = collector("Xcite", async () => {
      calls += 1;
      throw fetchFailed();
    });
    const settled = await collectSettled(lane, "washing machine", noFetch, {
      deadlineAt: Date.now() + 500,
    });
    expect(calls).toBe(1);
    expect(settled.error).toBe("fetch failed (ECONNRESET)");
  });

  it("keeps the shipped single retry for a non-must-carry lane", async () => {
    let calls = 0;
    const lane = collector("Blink", async () => {
      calls += 1;
      throw fetchFailed();
    });
    const settled = await collectSettled(lane, "washing machine", noFetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(calls).toBe(2);
    expect(settled.errorClass).toBe("transient_network");
  });

  it("does not retry a blocked lane or an exhausted window", async () => {
    let blockedCalls = 0;
    const blocked = await collectSettled(
      collector("Xcite", async () => {
        blockedCalls += 1;
        throw new BlockedLaneError();
      }),
      "washing machine",
      noFetch,
      { deadlineAt: Date.now() + 16_000 },
    );
    expect(blockedCalls).toBe(1);
    expect(blocked.error).toMatch(/blocked/i);
  });

  it("retries a must-carry lane's own window abort once before no-response", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const lane = collector("Xcite", async () => {
      calls += 1;
      throw Object.assign(new Error("The operation was aborted due to timeout"), {
        name: "TimeoutError",
      });
    });
    const pending = collectSettled(lane, "washing machine", noFetch, {
      deadlineAt: Date.now() + 16_000,
    });
    await vi.runAllTimersAsync();
    const settled = await pending;
    vi.useRealTimers();
    // REEA-1633 — 1 first attempt + ONE fresh-window retry. The retry is
    // bounded (12.4 s with the 6 s Xcite window) and the lane settles honest.
    expect(calls).toBe(1 + MUST_CARRY_WINDOW_ABORT_BACKOFF_MS.length);
    expect(settled.hits).toEqual([]);
    expect(settled.errorClass).toBe("window_abort");
  });
});

/* ------------------------------------------------------- policy (AC-3) ---- */

function lane(days: Array<[string, number, number]>) {
  return {
    days: days.map(([day, attempts, failures]) => ({ day, attempts, failures })),
    canaryStreak: 0,
  };
}

function windowLane(attempts: number, failures: number) {
  const window = laneQuarantineWindow(NOW);
  return lane(window.days.map((day) => [day, attempts, failures] as [string, number, number]));
}

function state(lanes: Record<string, ReturnType<typeof lane>>): LaneHealthState {
  return { version: 1, lanes };
}

describe("REEA-1407 AC-3 — the raised must-carry floor is the policy", () => {
  it("records the number and the reasoning", () => {
    const xcite = LANE_REQUIRED_FLOORS.find((f) => f.merchant === "Xcite");
    expect(xcite?.successFloor).toBe(0.95);
    expect(xcite?.reason).toMatch(/must-carry/i);
    expect(xcite?.reason).toMatch(/66\.2%/);
    expect(laneSuccessFloor("Xcite")).toBe(0.95);
    expect(laneSuccessFloor("Blink")).toBe(0.5);
    expect(isMustCarryLane("Xcite")).toBe(true);
    expect(isMustCarryLane("Blink")).toBe(false);
  });

  it("quarantines Xcite at the board's measured 66.2% (the 50% floor missed it)", () => {
    const attempts = 38_249;
    const failures = 12_938; // the ticket's window
    const q = computeLaneQuarantine(state({ Xcite: windowLane(attempts, failures) }), NOW);
    expect(q.lanes.map((l) => l.merchant)).toEqual(["Xcite"]);
    expect(q.lanes[0]?.successFloor).toBe(0.95);
    expect(q.lanes[0]?.requiredCoverage).toBe(true);
    expect(q.lanes[0]?.floorReason).toMatch(/must-carry/i);
  });

  it("keeps a 96% Xcite healthy and a 60% Blink healthy (default floor unchanged)", () => {
    const q = computeLaneQuarantine(
      state({ Xcite: windowLane(1000, 40), Blink: windowLane(1000, 400) }),
      NOW,
    );
    expect(q.lanes).toEqual([]);
  });

  it("exposes the floor, today's partial bucket and the breach on /api/lane-health", async () => {
    const window = laneQuarantineWindow(NOW);
    const today = new Date(NOW).toISOString().slice(0, 10);
    const fixture = state({
      Xcite: lane([
        ...window.days.map((d) => [d, 1000, 400] as [string, number, number]),
        [today, 120, 6] as [string, number, number],
      ]),
    });
    const rows = laneHealthTable(fixture, NOW);
    const xcite = rows.find((r) => r.merchant === "Xcite")!;
    expect(xcite.successFloor).toBe(0.95);
    expect(xcite.requiredCoverage).toBe(true);
    expect(xcite.meetsFloor).toBe(false);
    expect(xcite.today).toMatchObject({ day: today, attempts: 120, failures: 6, successRate: 0.95 });
    // REEA-1554 — today carries the labelled bases too; the fixture records no
    // query/shelf counters, so those answer null with the ship-date reason.
    expect(xcite.today.basis.query.successRate).toBeNull();
    expect(xcite.today.basis.query.null_reason).toMatch(/2026-12-01/);
    expect(xcite.today.basis.attempt.successRate).toBe(0.95);

    const breaches = requiredLaneBreaches(fixture, NOW);
    expect(breaches.map((b) => b.merchant)).toEqual(["Xcite"]);
    expect(breaches[0]?.successFloor).toBe(0.95);
    expect(breaches[0]?.reason).toMatch(/must-carry/i);
  });
});

describe("REEA-1407 — /api/lane-health publishes the raised policy", () => {
  beforeEach(() => {
    // REEA-1754 — the route derives its rolling window from the wall clock, so
    // this fixture (anchored at NOW) stopped falling inside that window once the
    // real date moved past it: the same test went red with `breaches: []` on
    // 2026-12-06. Pin the clock to the fixture's NOW instead of letting the
    // calendar decide whether the test is meaningful.
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("@/lib/collect/lane-health");
    vi.restoreAllMocks();
  });

  it("answers policy.required_lanes, breaches and per-lane floors", async () => {
    // The fixture's window is pinned to NOW; the route reads Date.now() for its
    // own window, so freeze the clock to the fixture's day. Without this the
    // test silently passes only while the wall clock is inside NOW's window and
    // goes red once it moves past it.
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const window = laneQuarantineWindow(NOW);
    const fixture: LaneHealthState = state({
      Xcite: windowLane(38_249, 12_938),
      Blink: windowLane(1000, 440),
    });
    vi.doMock("@/lib/collect/lane-health", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/collect/lane-health")>();
      return { ...actual, readLaneHealth: async () => ({ reachable: true, state: fixture }) };
    });
    const { GET } = await import("@/app/api/lane-health/route");
    const res = await GET();
    const body = (await res.json()) as {
      policy: { success_floor: number; required_lanes: Array<{ merchant: string; success_floor: number; reason: string }> };
      breaches: Array<{ merchant: string; successFloor: number }>;
      lanes: Array<{ merchant: string; successFloor: number; meetsFloor: boolean; requiredCoverage: boolean }>;
    };
    expect(body.policy.success_floor).toBe(0.5);
    expect(body.policy.required_lanes).toEqual([
      expect.objectContaining({ merchant: "Xcite", success_floor: 0.95 }),
    ]);
    expect(body.policy.required_lanes[0]?.reason).toMatch(/must-carry/i);
    expect(body.breaches.map((b) => b.merchant)).toEqual(["Xcite"]);
    expect(body.breaches[0]?.successFloor).toBe(0.95);
    const xcite = body.lanes.find((l) => l.merchant === "Xcite")!;
    expect(xcite.requiredCoverage).toBe(true);
    expect(xcite.meetsFloor).toBe(false);
  });
});

// The `window` const above is only used to build the fixture; keep the lint
// rule honest about it.

/**
 * REEA-1679 — the must-carry Xcite lane's edge clearance.
 *
 * The breach: `/api/lane-health` measures 69.3% weekly success against the
 * 95% must-carry floor, and the live settle for the lane is
 * `The operation was aborted due to timeout` (`window_abort`). The deployed
 * `/api/echo.xcite` cell answers 200/24 hits — but only after the measured
 * `302 → 403 → 200` chain, because the challenge-following hop kept its cookie
 * jar per call. Three edge requests + h2 setup per run is what blows the 6 s
 * window under panel load, and the bounded retry re-pays the same chain.
 *
 * Pins in this fixture:
 *  1. WARM START — a fresh per-origin clearance makes the next run answer in
 *     ONE request, at the identity that cleared the edge, carrying the seeded
 *     cookie. The cold chain stays available when the cookie is rotated.
 *  2. BOUNDS — the store is bounded by origin count, cookie count and TTL; an
 *     expired record is never replayed.
 *  3. SCOPE — a hop that does not opt in keeps the shipped per-call jar, so no
 *     other lane's behaviour changes.
 *  4. THE LANE — the real Xcite collector rides the shared clearance (its
 *     second run is one request, not three).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLLECTORS,
  XCITE_ALGOLIA_URL,
  XCITE_EDGE_IDENTITIES,
  fetchFollowingCookies,
} from "@/lib/collect/live-search";
import {
  acquireEdgeOriginSlot,
  EDGE_CLEARANCE_MAX_COOKIES,
  EDGE_CLEARANCE_MAX_ORIGINS,
  EDGE_CLEARANCE_TTL_MS,
  clearEdgeClearanceForTests,
  edgeOriginOf,
  readEdgeClearance,
  writeEdgeClearance,
} from "@/lib/collect/edge-clearance";

const ORIGIN = "https://www.xcite.com";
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

type Call = { url: string; cookie: string | null; ua: string | null };

/** An edge that seeds a cookie on the first request and answers once it is
 *  replayed — the measured Imperva shape, with a per-identity rejection. */
function challengedEdge(rejectIdentities: readonly string[] = []) {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const cookie = headers.get("cookie");
    const ua = headers.get("user-agent");
    calls.push({ url: String(url), cookie, ua });
    // The measured shape: the edge seeds a cookie first, then rejects the
    // identity it does not trust once the cookie is replayed.
    if (cookie && ua && rejectIdentities.includes(ua)) {
      return new Response("blocked", { status: 403 });
    }
    if (!cookie || !cookie.includes("incap_ses_1=")) {
      return new Response("", {
        status: 302,
        headers: { location: "/api/algolia/proxy?incap=1", "set-cookie": "incap_ses_1=abc123; Path=/" },
      });
    }
    return new Response(JSON.stringify(HITS), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

const IDENTITIES = [{ "user-agent": "bot-A" }, { "user-agent": "chrome-B" }, { "user-agent": "plain-C" }];

beforeEach(() => {
  clearEdgeClearanceForTests();
});

afterEach(() => {
  clearEdgeClearanceForTests();
  vi.useRealTimers();
});

describe("REEA-1679 — per-origin edge clearance", () => {
  it("answers a warm run in ONE request at the identity that cleared the edge", async () => {
    const { calls, impl } = challengedEdge(["bot-A"]);
    const first = await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(6_000),
      { identities: IDENTITIES, shareClearance: true },
    );
    // Cold: identity bot-A is rejected, chrome-B answers after the cookie
    // replay. The winning ladder step and the seeded jar are recorded.
    expect(first.hops.map((h) => h.status)).toEqual([302, 403, 200]);
    expect(first.hops.map((h) => h.identity)).toEqual([0, 0, 1]);
    const recorded = readEdgeClearance(ORIGIN);
    expect(recorded?.identityIndex).toBe(1);
    expect(recorded?.cookies.some(([name]) => name === "incap_ses_1")).toBe(true);

    const before = calls.length;
    const second = await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(6_000),
      { identities: IDENTITIES, shareClearance: true },
    );
    // Warm: ONE request, the recorded identity, the seeded cookie — no 302,
    // no rejected identity. This is the 3 → 1 request reduction the lane
    // needs to stay inside its own window.
    expect(second.hops.map((h) => h.status)).toEqual([200]);
    expect(second.hops[0]?.identity).toBe(1);
    expect(calls.length - before).toBe(1);
    const warm = calls[calls.length - 1];
    expect(warm?.cookie).toContain("incap_ses_1=abc123");
    expect(warm?.ua).toBe("chrome-B");
    const parsed = (await second.res.json()) as typeof HITS;
    expect(parsed.results[0]?.hits).toHaveLength(1);
  });

  it("falls through the rest of the ladder when the warm cookie is rotated, and re-records the winner", async () => {
    // A clearance recorded against identity 0 whose cookie the edge no longer
    // honours: identity 0 403s, identity 1 answers.
    writeEdgeClearance(ORIGIN, [["incap_ses_1", "stale"]], 0);
    const { impl } = challengedEdge(["bot-A"]);
    const { hops } = await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(6_000),
      { identities: IDENTITIES, shareClearance: true },
    );
    expect(hops.map((h) => h.status)).toEqual([403, 200]);
    expect(hops.map((h) => h.identity)).toEqual([0, 1]);
    expect(readEdgeClearance(ORIGIN)?.identityIndex).toBe(1);
  });

  it("never replays an expired clearance", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T06:00:00.000Z"));
    writeEdgeClearance(ORIGIN, [["incap_ses_1", "abc123"]], 1);
    expect(readEdgeClearance(ORIGIN)).toBeDefined();
    vi.setSystemTime(new Date(Date.now() + EDGE_CLEARANCE_TTL_MS + 1));
    expect(readEdgeClearance(ORIGIN)).toBeUndefined();

    const { calls, impl } = challengedEdge();
    await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(6_000),
      { identities: IDENTITIES, shareClearance: true },
    );
    // The dead session is not replayed: the first request is cold again.
    expect(calls[0]?.cookie).toBeNull();
  });

  it("bounds the store by origin count and cookie count", () => {
    for (let i = 0; i < EDGE_CLEARANCE_MAX_ORIGINS + 3; i += 1) {
      writeEdgeClearance(`https://edge-${i}.test`, [["incap_ses", `v${i}`]], 0);
    }
    // Oldest origins are evicted first; the newest is retained.
    expect(readEdgeClearance("https://edge-0.test")).toBeUndefined();
    expect(readEdgeClearance(`https://edge-${EDGE_CLEARANCE_MAX_ORIGINS + 2}.test`)).toBeDefined();

    const many = Array.from({ length: EDGE_CLEARANCE_MAX_COOKIES + 10 }, (_, i) => [`c${i}`, `v${i}`] as const);
    writeEdgeClearance(ORIGIN, many, 2);
    const stored = readEdgeClearance(ORIGIN);
    expect(stored?.cookies.length).toBe(EDGE_CLEARANCE_MAX_COOKIES);
    // The tail (most recently set cookies) is what survives.
    expect(stored?.cookies.at(-1)?.[0]).toBe(`c${EDGE_CLEARANCE_MAX_COOKIES + 9}`);
  });

  it("keeps the shipped per-call jar for a hop that does not opt in", async () => {
    const { calls, impl } = challengedEdge();
    await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(6_000),
      { identities: IDENTITIES },
    );
    const firstRunCalls = calls.length;
    await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(6_000),
      { identities: IDENTITIES },
    );
    // No clearance was written, so the second run starts cold again.
    expect(readEdgeClearance(ORIGIN)).toBeUndefined();
    expect(calls[firstRunCalls]?.cookie).toBeNull();
    expect(calls.length).toBe(firstRunCalls * 2);
  });

  it("the Xcite collector rides the shared clearance: second run is one request", async () => {
    const { calls, impl } = challengedEdge();
    const xcite = COLLECTORS.find((c) => c.merchant === "Xcite")!;
    const algoliaCalls = () => calls.filter((c) => c.url.includes("/api/algolia/proxy"));

    const hits = await xcite.collect("washing machine", impl as never);
    expect(hits).toHaveLength(1);
    // Cold: seed (302) + replay (200) — the shipped cookie-carry chain.
    expect(algoliaCalls().length).toBe(2);

    const before = algoliaCalls().length;
    const warmHits = await xcite.collect("washing machine", impl as never);
    expect(warmHits).toHaveLength(1);
    // REEA-1679 — the collector's second run answers in ONE search hop.
    expect(algoliaCalls().length - before).toBe(1);
    expect(algoliaCalls().at(-1)?.cookie).toContain("incap_ses_1=");
  });


  it("leads the shipped ladder with the identity the served trace proves wins", async () => {
    // REEA-1679 — the served /api/echo.xcite trace on 8a4ac4d recorded step 1
    // (the scripted-Chrome set) as the clearance winner while step 0 (Googlebot)
    // was answered 302 then 403. Leading with the proven identity is what makes
    // a cold start two requests instead of three.
    expect(String(XCITE_EDGE_IDENTITIES[0]?.["user-agent"])).toContain("Chrome");
    expect(String(XCITE_EDGE_IDENTITIES[1]?.["user-agent"])).toContain("Googlebot");

    const calls: Array<{ cookie: string | null; ua: string | null }> = [];
    const impl = (async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const cookie = headers.get("cookie");
      calls.push({ cookie, ua: headers.get("user-agent") });
      if (!cookie || !cookie.includes("incap_ses_1=")) {
        return new Response("", {
          status: 302,
          headers: { location: "/api/algolia/proxy?incap=1", "set-cookie": "incap_ses_1=abc123; Path=/" },
        });
      }
      return new Response(JSON.stringify(HITS), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const { hops } = await fetchFollowingCookies(
      impl as never,
      XCITE_ALGOLIA_URL,
      { method: "POST", body: "{}" },
      AbortSignal.timeout(6_000),
      { identities: XCITE_EDGE_IDENTITIES, shareClearance: true },
    );
    // Cold: seed (302) then answer (200) at the SAME leading identity — two
    // requests, not the previous three (302 → 403 → 200).
    expect(hops.map((h) => h.status)).toEqual([302, 200]);
    expect(hops.map((h) => h.identity)).toEqual([0, 0]);
    expect(calls.map((c) => c.ua)).toEqual([calls[0]?.ua, calls[0]?.ua]);
    expect(readEdgeClearance(ORIGIN)?.identityIndex).toBe(0);
  });

  it("keeps the clearance for the 30-minute sticky-jar convention", () => {
    expect(EDGE_CLEARANCE_TTL_MS).toBe(30 * 60_000);
  });

  it("keys the clearance by origin, so a sibling host never replays it", () => {
    expect(edgeOriginOf("https://www.xcite.com/api/algolia/proxy")).toBe("https://www.xcite.com");
    expect(edgeOriginOf("not a url")).toBeNull();
    writeEdgeClearance(ORIGIN, [["incap_ses_1", "abc123"]], 1);
    expect(readEdgeClearance("https://www.jarir.com")).toBeUndefined();
  });
});

describe("REEA-1686 — the must-carry hop's per-origin admission slot", () => {
  it("serialises concurrent runs: the second starts only after the first releases", async () => {
    clearEdgeClearanceForTests();
    const events: string[] = [];
    const first = await acquireEdgeOriginSlot(ORIGIN);
    events.push("first-acquired");
    let secondAcquired = false;
    const second = acquireEdgeOriginSlot(ORIGIN).then((release) => {
      secondAcquired = true;
      events.push("second-acquired");
      return release;
    });
    // Give the queued run a tick: it must NOT have started.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(secondAcquired).toBe(false);
    first();
    const releaseSecond = await second;
    expect(events).toEqual(["first-acquired", "second-acquired"]);
    releaseSecond();
  });

  it("bounds the wait: a run that cannot get the slot proceeds degraded instead of queueing forever", async () => {
    clearEdgeClearanceForTests();
    const held = await acquireEdgeOriginSlot(ORIGIN);
    const started = Date.now();
    const release = await acquireEdgeOriginSlot(ORIGIN, undefined, 60);
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    // Degraded but admitted: it must be able to run and release.
    release();
    held();
  });

  it("releases the slot when the caller's own window aborts while queued", async () => {
    clearEdgeClearanceForTests();
    const held = await acquireEdgeOriginSlot(ORIGIN);
    const controller = new AbortController();
    const queued = acquireEdgeOriginSlot(ORIGIN, controller.signal, 10_000);
    controller.abort();
    const release = await queued;
    release();
    held();
    // The FIFO is empty again: the next run is admitted immediately.
    const again = await acquireEdgeOriginSlot(ORIGIN, undefined, 60);
    again();
  });

  it("the real Xcite collector takes the slot, so two concurrent collects never interleave their edge calls", async () => {
    clearEdgeClearanceForTests();
    let inFlight = 0;
    let peak = 0;
    const impl = (async (_url: string, init?: RequestInit) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      const headers = new Headers(init?.headers);
      if (!headers.get("cookie")?.includes("incap_ses_1=")) {
        return new Response("", {
          status: 302,
          headers: { location: "/api/algolia/proxy?incap=1", "set-cookie": "incap_ses_1=abc123; Path=/" },
        });
      }
      return Response.json(HITS);
    }) as unknown as typeof fetch;

    const xcite = COLLECTORS.find((c) => c.merchant === "Xcite");
    if (!xcite) throw new Error("Xcite collector missing");
    await Promise.all([xcite.collect("washing machine", impl as never), xcite.collect("tv", impl as never)]);
    // Serialised: at most one edge request in flight at a time.
    expect(peak).toBe(1);
  });
});

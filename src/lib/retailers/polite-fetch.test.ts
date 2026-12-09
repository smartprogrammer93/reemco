import { describe, expect, it } from "vitest";
import {
  createPoliteFetcher,
  parseRobots,
  robotsAllows,
  type PoliteFetchError,
} from "@/lib/retailers/polite-fetch";
import { resolvePoliteness, SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";

function response(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

describe("parseRobots / robotsAllows", () => {
  it("reads disallow and crawl-delay for our agent", () => {
    const rules = parseRobots(
      ["User-agent: *", "Disallow: /cart", "Crawl-delay: 2", "", "User-agent: ReemcoBot", "Disallow: /search"].join("\n"),
    );
    expect(robotsAllows(rules, "/products.json")).toBe(true);
    expect(robotsAllows(rules, "/cart")).toBe(false);
    expect(robotsAllows(rules, "/search?q=x")).toBe(false);
    expect(rules.crawlDelayMs).toBe(2000);
  });

  it("lets an allow rule win on the same path", () => {
    const rules = parseRobots(["User-agent: *", "Disallow: /private", "Allow: /private/public"].join("\n"));
    expect(robotsAllows(rules, "/private/x")).toBe(false);
    expect(robotsAllows(rules, "/private/public/x")).toBe(true);
  });

  it("handles wildcard rules", () => {
    const rules = parseRobots(["User-agent: *", "Disallow: /*.json$"].join("\n"));
    expect(robotsAllows(rules, "/products.json")).toBe(false);
    expect(robotsAllows(rules, "/products")).toBe(true);
  });
});

describe("createPoliteFetcher", () => {
  it("retries a 429 after the Retry-After delay and records it", async () => {
    const sleeps: number[] = [];
    const calls: string[] = [];
    let clock = 0;
    let attempt = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ ...SHOPIFY_POLITENESS, maxAttempts: 3 }),
      fetchImpl: async (url) => {
        if (url.endsWith("/robots.txt")) return response("");
        calls.push(url);
        attempt += 1;
        if (attempt === 1) return response("local_rate_limited", 429, { "retry-after": "60" });
        return response("{\"products\":[]}");
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
      random: () => 0,
    });

    const res = await fetcher.fetch("https://blink.com.kw/products.json");
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(sleeps).toContain(60_000);
    expect(fetcher.stats.http429).toBe(1);
    expect(fetcher.stats.requests).toBe(2);
  });

  it("returns a 403 without retrying and counts it", async () => {
    const calls: string[] = [];
    let clock = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ ...SHOPIFY_POLITENESS, maxAttempts: 4 }),
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.endsWith("/robots.txt")) return response("");
        return response("Forbidden", 403);
      },
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
    const res = await fetcher.fetch("https://example.kw/products.json");
    expect(res.status).toBe(403);
    // No robots.txt read: it is not binding since 2026-12-09.
    expect(calls).toEqual(["https://example.kw/products.json"]);
    expect(fetcher.stats.http403).toBe(1);
    expect(fetcher.stats.retries).toBe(0);
  });

  it("treats a bot-protection HTML page as a 403 stop", async () => {
    let clock = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ ...SHOPIFY_POLITENESS, maxAttempts: 4 }),
      fetchImpl: async (url) => {
        if (url.endsWith("/robots.txt")) return response("");
        return response(
          "<html><head><title>Just a moment...</title></head></html>",
          200,
          { "content-type": "text/html; charset=utf-8" },
        );
      },
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
    await expect(fetcher.fetch("https://example.kw/category")).rejects.toMatchObject({ status: 403 });
    expect(fetcher.stats.http403).toBe(1);
  });

  it("gives up after maxAttempts with the HTTP status", async () => {
    let clock = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ ...SHOPIFY_POLITENESS, maxAttempts: 2 }),
      fetchImpl: async () => response("boom", 503),
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      random: () => 0,
    });
    await expect(fetcher.fetch("https://example.kw/x")).rejects.toMatchObject({ status: 503, attempts: 2 });
    expect(fetcher.stats.http5xx).toBe(2);
  });

  it("sends the honest User-Agent", async () => {
    let seen: HeadersInit | undefined;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ respectRobotsTxt: false }),
      fetchImpl: async (_url, init) => {
        seen = init?.headers;
        return response("ok");
      },
      sleep: async () => {},
      now: () => 0,
    });
    await fetcher.fetch("https://example.kw/x");
    expect((seen as Record<string, string>)["user-agent"]).toContain("ReemcoBot");
  });

  it("refuses a path robots.txt disallows, without requesting it", async () => {
    const requested: string[] = [];
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ respectRobotsTxt: true }),
      fetchImpl: async (url) => {
        requested.push(url);
        if (url.endsWith("/robots.txt")) {
          return response("User-agent: *\nDisallow: /products.json");
        }
        return response("{}");
      },
      sleep: async () => {},
      now: () => 0,
    });
    await expect(fetcher.fetch("https://blink.com.kw/products.json?page=1")).rejects.toMatchObject({
      url: "https://blink.com.kw/products.json?page=1",
    });
    expect(requested).toEqual(["https://blink.com.kw/robots.txt"]);
    expect(fetcher.stats.robotsBlocked).toBe(1);
  });

  it("waits the minimum gap between two requests", async () => {
    const sleeps: number[] = [];
    let clock = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ minGapMs: 2500, requestsPerMinute: 20, respectRobotsTxt: false }),
      fetchImpl: async () => response("ok"),
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
    });
    await fetcher.fetch("https://example.kw/a");
    await fetcher.fetch("https://example.kw/b");
    expect(sleeps).toEqual([2500]);
  });

  it("stays inside the requests-per-minute budget", async () => {
    const sleeps: number[] = [];
    let clock = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ minGapMs: 0, requestsPerMinute: 2, respectRobotsTxt: false }),
      fetchImpl: async () => response("ok"),
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
    });
    await fetcher.fetch("https://example.kw/1");
    await fetcher.fetch("https://example.kw/2");
    await fetcher.fetch("https://example.kw/3");
    expect(sleeps.length).toBeGreaterThan(0);
    expect(sleeps[0]).toBeGreaterThan(0);
  });

  it("marks the error as a PoliteFetchError", async () => {
    let clock = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ maxAttempts: 1 }),
      fetchImpl: async () => response("nope", 429),
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
    const error = (await fetcher.fetch("https://example.kw/x").catch((e) => e)) as PoliteFetchError;
    expect(error.url).toBe("https://example.kw/x");
    expect(error.status).toBe(429);
  });

  it("bounds a request that the caller did not bound itself", async () => {
    let seen: AbortSignal | null | undefined;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ respectRobotsTxt: false }),
      fetchImpl: async (_url, init) => {
        seen = init?.signal;
        return response("ok");
      },
      sleep: async () => {},
      now: () => 0,
    });
    await fetcher.fetch("https://example.kw/x");
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
  });

  it("paces the robots.txt read before the first catalog page", async () => {
    const sleeps: number[] = [];
    const requests: Array<{ url: string; at: number }> = [];
    let clock = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ minGapMs: 5000, requestsPerMinute: 10, respectRobotsTxt: true }),
      fetchImpl: async (url) => {
        requests.push({ url, at: clock });
        if (url.endsWith("/robots.txt")) return response("User-agent: *\nAllow: /\n");
        return response("{\"products\":[]}");
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
    });
    await fetcher.fetch("https://astorekw.com/products.json?limit=250&page=1");
    // robots.txt and page 1 are two requests to the same host; the second must
    // wait the declared gap instead of firing back-to-back.
    expect(requests.map((entry) => entry.url)).toEqual([
      "https://astorekw.com/robots.txt",
      "https://astorekw.com/products.json?limit=250&page=1",
    ]);
    expect(requests[1].at - requests[0].at).toBeGreaterThanOrEqual(5000);
    expect(sleeps).toContain(5000);
  });

  it("does not spin when the clock ignores the injected sleep", async () => {
    let sleeps = 0;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ minGapMs: 5000, requestsPerMinute: 10, respectRobotsTxt: true }),
      fetchImpl: async (url) => (url.endsWith("/robots.txt") ? response("") : response("{}")),
      sleep: async () => {
        sleeps += 1;
      },
      now: () => 0,
    });
    const res = await fetcher.fetch("https://example.kw/products.json");
    // One computed wait, then proceed: a frozen clock must not turn the
    // pacing loop into an endless microtask loop.
    expect(res.status).toBe(200);
    expect(sleeps).toBe(1);
  });

  it("keeps a caller-supplied abort while adding the request bound", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | null | undefined;
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ respectRobotsTxt: false }),
      fetchImpl: async (_url, init) => {
        seen = init?.signal;
        return response("ok");
      },
      sleep: async () => {},
      now: () => 0,
    });
    await fetcher.fetch("https://example.kw/x", { signal: controller.signal });
    // The caller's abort still reaches the request, and the request keeps its
    // own timeout bound even when a caller supplies a signal.
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
    controller.abort();
    expect(seen?.aborted).toBe(true);
  });
});

/**
 * A deterministic virtual clock for the pacing test: sleeps park until the
 * driver advances time. Real timers make concurrent waiters wake at the same
 * instant anyway; the virtual clock just makes that instant exact and the test
 * fast, so a burst cannot hide behind scheduler jitter.
 */
function virtualClock() {
  let t = 0;
  const timers: Array<{ at: number; resolve: () => void }> = [];
  return {
    now: () => t,
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        timers.push({ at: t + ms, resolve });
      }),
    async drive(work: Promise<unknown>): Promise<void> {
      let done = false;
      work.then(
        () => (done = true),
        () => (done = true),
      );
      while (!done) {
        await new Promise((resolve) => setImmediate(resolve));
        if (done) break;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        if (!next) break;
        t = Math.max(t, next.at);
        next.resolve();
      }
      await work;
    },
  };
}

describe("createPoliteFetcher — concurrent requests stay inside the budget", () => {
  it("fires 20 requests at concurrency 3 / 30 rpm without a burst", async () => {
    const clock = virtualClock();
    const starts: number[] = [];
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({
        concurrency: 3,
        requestsPerMinute: 30,
        minGapMs: 2000,
        respectRobotsTxt: false,
        maxAttempts: 1,
      }),
      fetchImpl: async () => {
        starts.push(clock.now());
        // An immediate answer is the case that stacks waiters: every one of
        // the three in-flight slots asks for the next start at once.
        return response("ok");
      },
      sleep: clock.sleep,
      now: clock.now,
    });

    await clock.drive(
      Promise.all(Array.from({ length: 20 }, (_, index) => fetcher.fetch(`https://example.kw/${index}`))),
    );

    starts.sort((a, b) => a - b);
    const gaps = starts.slice(1).map((at, index) => at - starts[index]);
    expect(gaps.every((gap) => gap >= 2000)).toBe(true);
    const busiestMinute = starts.reduce(
      (max, at) => Math.max(max, starts.filter((other) => other >= at && other < at + 60_000).length),
      0,
    );
    expect(busiestMinute).toBeLessThanOrEqual(30);
  });
});

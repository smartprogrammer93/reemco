/**
 * REEA-1694 — lane Blink's demand on the Shopify suggest edge.
 *
 * The shelf-integrity monitor measured Blink at 21.6% weekly success
 * (444/566 attempts) in the 2026-11-27..2026-12-03 window — the same breach
 * as its five Shopify siblings. The shared repair (REEA-1691/1693/1695) gave
 * every one of those lanes the same contract, but Blink carries a hop shape
 * none of the siblings have: on an EMPTY whole-query answer it runs a bounded
 * Latin-bridge ladder. Because `latinQueryForms` answers [] for a purely-Latin
 * query, a single-word Latin probe made that ladder re-request the IDENTICAL
 * suggest URL — same store, same filter, milliseconds later — which cannot
 * answer anything the first request did not.
 *
 * That duplicate is not free on blink.com.kw: the storefront 429s a burst
 * (measured 2026-12-04 from an independent egress: 30 simultaneous suggest
 * hops → 30/30 HTTP 429, recovering in ~0.4 s), and this lane's served-day
 * failure mix carries 608 classified `relay_429` failures against ~100 on each
 * sibling — i.e. Blink asks its edge harder than the lanes that share it.
 *
 * These cases pin the repair:
 *  - a single-word Latin empty answer costs ONE edge request, not two,
 *  - a genuine bridge (curated Latin forms) still runs and still merges rows,
 *  - the trusted no-match stays cacheable, so a repeat costs zero requests.
 *
 * The shared store is faked in-process, so nothing touches the public internet.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const KV_ORIGIN = "https://kv.example.test";
const table = new Map<string, string>();
let writes = 0;

function setBodyValue(body: string): { value: string; ttl: number } {
  const marker = body.lastIndexOf("\nEX\n");
  if (marker < 0) return { value: body, ttl: 0 };
  return { value: body.slice(0, marker), ttl: Number(body.slice(marker + 4)) };
}

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin !== KV_ORIGIN) throw new Error(`unexpected global fetch ${url.href}`);
    const [, command, rawKey] = url.pathname.split("/");
    const key = decodeURIComponent(rawKey ?? "");
    if (command === "get") {
      return new Response(JSON.stringify({ result: table.get(key) ?? null, ok: true }));
    }
    if (command === "set") {
      const { value, ttl } = setBodyValue(String(init?.body ?? ""));
      table.set(key, `${value}\nEX\n${ttl}`);
      writes += 1;
      return new Response(JSON.stringify({ result: "OK", ok: true }));
    }
    return new Response(JSON.stringify({ result: null, ok: true }));
  }),
);

import { COLLECTORS } from "@/lib/collect/live-search";

beforeEach(() => {
  table.clear();
  writes = 0;
  // `getSharedKv()` resolves once and caches, so every case re-asserts the fake
  // store before the first lane call of that case.
  process.env.REDIS_URL = "";
  process.env.KV_REST_API_URL = "https://kv.example.test/";
  process.env.KV_REST_API_TOKEN = "test-token";
});

function lane(merchant: string) {
  const collector = COLLECTORS.find((c) => c.merchant === merchant);
  if (!collector) throw new Error(`no collector ${merchant}`);
  return collector;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SUGGEST = (title: string, handle: string, price = "89.900") => ({
  resources: {
    results: {
      products: [{ title, handle, available: true, price, vendor: "Sony" }],
    },
  },
});

const EMPTY = { resources: { results: { products: [] } } };

/** Decode the `q` a recorded edge call asked for. */
function askedQuery(url: string): string {
  return new URL(url).searchParams.get("q") ?? "";
}

interface Edge {
  calls: string[];
}

function edge(answer: (url: string) => Response): { fetchImpl: (url: string) => Promise<Response>; state: Edge } {
  const state: Edge = { calls: [] };
  return {
    state,
    fetchImpl: async (url: string) => {
      state.calls.push(url);
      return answer(url);
    },
  };
}

describe("REEA-1694 Blink does not re-ask the query it already asked", () => {
  it("a single-word Latin empty answer costs ONE edge request, not two", async () => {
    // `latinQueryForms("nike")` is [] (no Arabic token), so the old ladder's
    // only candidate was "nike" — the identical suggest URL the whole-query
    // hop had just answered empty.
    const probe = edge(() => json(EMPTY));
    const hits = await lane("Blink").collect("nike", probe.fetchImpl);
    expect(hits).toEqual([]);
    expect(probe.state.calls).toHaveLength(1);
    expect(askedQuery(probe.state.calls[0])).toBe("nike");
  });

  it("a repeated empty answer is cached, so the next serve asks nothing", async () => {
    // The single-word no-match is a TRUSTED answer (the filter-aware suggest
    // hop answered it, and no other spelling could differ), so it must stay
    // cacheable — the demand cut must not turn a real empty into a re-ask.
    const first = edge(() => json(EMPTY));
    await lane("Blink").collect("nike", first.fetchImpl);
    expect(writes).toBeGreaterThan(0);

    const replay = edge(() => {
      throw new Error("a cached no-match must not re-ask the edge");
    });
    const again = await lane("Blink").collect("nike", replay.fetchImpl);
    expect(again).toEqual([]);
    expect(replay.state.calls).toHaveLength(0);
  });

  it("a genuine bridge still runs and still merges the curated Latin rows", async () => {
    // Measured contract (REEA-416): `دوف صابون` answers [] on the Arabic
    // phrase while the curated Latin forms answer priced rows. The bridge is
    // the source-side half of that lane and must survive the demand cut.
    const probe = edge((url) => {
      const q = askedQuery(url);
      if (q === "دوف صابون") return json(EMPTY);
      if (q === "dove") return json(SUGGEST("Dove Beauty Soap 100g", "dove-soap-100g", "1.500"));
      return json(EMPTY);
    });
    const hits = await lane("Blink").collect("دوف صابون", probe.fetchImpl);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].title).toBe("Dove Beauty Soap 100g");
    // The whole-query hop plus the two curated forms — and the Arabic phrase
    // is asked exactly once.
    const asked = probe.state.calls.map(askedQuery);
    expect(asked.filter((q) => q === "دوف صابون")).toHaveLength(1);
    expect(asked).toContain("dove");
    expect(asked).toContain("soap");
  });

  it("a bridged phrase does not re-ask the whole phrase as a bridge form", async () => {
    // The dispatch point already hands Blink the Latin spelling of an Arabic
    // probe ("دوف صابون" → "dove soap"), so the ladder's candidates are the
    // per-token forms. None of them may repeat the phrase itself.
    const probe = edge(() => json(EMPTY));
    await lane("Blink").collect("dove soap", probe.fetchImpl);
    const asked = probe.state.calls.map(askedQuery);
    expect(asked[0]).toBe("dove soap");
    expect(asked.slice(1)).not.toContain("dove soap");
    expect(asked.length).toBeLessThanOrEqual(3);
  });
});

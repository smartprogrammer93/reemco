/**
 * REEA-1465 — sub-floor lane recovery for Next Store and LuLu Hypermarket.
 *
 * The ticket's measured baseline (production, 2026-11-30T21:05Z) was Next
 * Store 27.7% and LuLu 41.6% against a 0.50 policy floor. Re-measured on the
 * served head 2026-12-01 the shapes were:
 *
 *  - LuLu's list page no longer always ships the `app-product-card` blocks the
 *    lane was written against: `laptop` answered an 866 KB page with a real
 *    8-product grid and ZERO `app-product-card` occurrences, so the old scanner
 *    read 0 cards and the lane settled `blocked` on a good answer.
 *  - Next Store's local browser tier is refused by Cloudflare's IP reputation
 *    block (`/api/echo` browserProbe `gotoOk: false`), leaving the reader relay
 *    as its only working hop — but the lane spent ~1.7 s of the 1.8 s
 *    completion budget on the dead hops first, and the relay's html render
 *    raced the origin's paint (a bare render answered the 5.9 KB shell where
 *    `x-wait-for-selector` answered the 290-400 KB Magento grid).
 *  - The reader relay's 20/60 s budget was enforced per PROCESS, and the box
 *    runs many worker threads, so the deployment overran the provider's quota
 *    and cascaded 429 cooldowns across the lanes.
 *
 * These cases pin each repair, plus the parsed-row cache that keeps a repeat
 * query inside the completion budget. The relay hosts and the shared store are
 * faked in-process, so nothing touches the public internet.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PREV_ENV = {
  REDIS_URL: process.env.REDIS_URL,
  KV_REST_API_URL: process.env.KV_REST_API_URL,
  KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
  CLEARANCE_RELAY: process.env.CLEARANCE_RELAY,
  BROWSER_CLEARANCE: process.env.BROWSER_CLEARANCE,
};

process.env.REDIS_URL = "";
process.env.KV_REST_API_URL = "https://kv.example.test/";
process.env.KV_REST_API_TOKEN = "test-token";
process.env.CLEARANCE_RELAY = "on";
process.env.BROWSER_CLEARANCE = "off";

import {
  COLLECTORS,
  collectSettled,
  luluListHits,
  nextStoreHits,
} from "@/lib/collect/live-search";
import {
  jinaClearedHtml,
  relayMarkdown,
  jinaHeaders,
  jinaRetryHeaders,
  laneHitsKey,
  readLaneHits,
  relayBudgetKey,
  resetRelayState,
  writeLaneHits,
} from "@/lib/collect/browser-clearance";
import { scanLuluListCards } from "@/lib/collect/search-fallback";

const KV_ORIGIN = "https://kv.example.test";
const JINA_ORIGIN = "https://r.jina.ai";

type Write = { key: string; value: string; ttl: number };
const table = new Map<string, { value: string; ttl: number }>();
const writes: Write[] = [];
let relayCalls = 0;
let relayHtml = "";
let relayText = "";
/** When set, the relay answers this status instead of the body. */
let relayStatus = 200;
/** REEA-1636 — the provider's `x-ratelimit-remaining` header, when present. */
let relayRemaining: string | null = null;
/** REEA-1465 — a per-call markdown script, so the three-attempt hop can be pinned. */
let markdownQueue: string[] = [];

function reset(): void {
  table.clear();
  writes.length = 0;
  relayCalls = 0;
  relayHtml = "";
  relayText = "";
  relayStatus = 200;
  relayRemaining = null;
  markdownQueue = [];
  resetRelayState();
  // REEA-1465 — re-assert this file's env before EVERY case. `getSharedKv()`
  // resolves once and caches, so the very first call must already see the fake
  // store; restoring the ambient env per case would let the first case resolve
  // to "no store" and silently degrade every later case.
  process.env.REDIS_URL = "";
  process.env.KV_REST_API_URL = "https://kv.example.test/";
  process.env.KV_REST_API_TOKEN = "test-token";
  process.env.CLEARANCE_RELAY = "on";
  process.env.BROWSER_CLEARANCE = "off";
}

function setBodyValue(body: string): { value: string; ttl: number } {
  const marker = body.lastIndexOf("\nEX\n");
  if (marker < 0) return { value: body, ttl: 0 };
  return { value: body.slice(0, marker), ttl: Number(body.slice(marker + 4)) };
}

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin === KV_ORIGIN) {
      const [, command, rawKey] = url.pathname.split("/");
      const key = decodeURIComponent(rawKey ?? "");
      if (command === "get") {
        return new Response(JSON.stringify({ result: table.get(key)?.value ?? null, ok: true }));
      }
      if (command === "set") {
        const { value, ttl } = setBodyValue(String(init?.body ?? ""));
        table.set(key, { value, ttl });
        writes.push({ key, value, ttl });
        return new Response(JSON.stringify({ result: "OK", ok: true }));
      }
      if (command === "incr") {
        // REEA-1465 — the shared relay budget rides this atomic op.
        const ttl = Number(String(init?.body ?? "0"));
        const next = Number(table.get(key)?.value ?? "0") + 1;
        table.set(key, { value: String(next), ttl });
        return new Response(JSON.stringify({ result: next, ok: true }));
      }
      if (command === "incrby") {
        // REEA-1636 — the provider-remaining spend rides a SIGNED INCRBY; a
        // fake that only knows get/set/incr/del swallowed the request and left
        // the stored value frozen at the published number.
        const [, , rawKey2, rawDelta] = url.pathname.split("/");
        const key2 = decodeURIComponent(rawKey2 ?? "");
        const delta = Number(rawDelta);
        const next = Number(table.get(key2)?.value ?? "0") + delta;
        table.set(key2, { value: String(next), ttl: table.get(key2)?.ttl ?? 0 });
        return new Response(JSON.stringify({ result: next, ok: true }));
      }
      if (command === "expire") {
        const ttl = Number(url.pathname.split("/")[3] ?? 0);
        const existing = table.get(key);
        if (existing) existing.ttl = ttl;
        return new Response(JSON.stringify({ result: existing ? 1 : 0, ok: true }));
      }
      if (command === "del") {
        const existed = table.delete(key);
        return new Response(JSON.stringify({ result: existed ? 1 : 0, ok: true }));
      }
      throw new Error(`unexpected KV command ${command}`);
    }
    if (url.origin === JINA_ORIGIN) {
      relayCalls += 1;
      if (relayStatus !== 200) {
        return new Response("rate limited", { status: relayStatus });
      }
      // The html hop reads relayHtml; the markdown hop reads relayText.
      const mode = (init?.headers as Record<string, string> | undefined)?.["x-respond-with"];
      const body = mode === "markdown" && markdownQueue.length > 0 ? markdownQueue.shift()! : mode === "markdown" ? relayText : relayHtml;
      const headers: Record<string, string> = { "content-type": "text/html" };
      if (relayRemaining !== null) headers["x-ratelimit-remaining"] = relayRemaining;
      return new Response(body, { headers });
    }
    // Every plain hop from this egress answers Cloudflare's block page.
    if (url.hostname.endsWith("nextstore.com.kw") || url.hostname.endsWith("luluhypermarket.com")) {
      return new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403 });
    }
    throw new Error(`unexpected fetch ${url}`);
  }),
);

beforeEach(reset);
afterAll(() => {
  // REEA-1465 — restore the ambient env and the real fetch for every later file
  // in this worker. Leaving CLEARANCE_RELAY=on behind would enable real relay
  // calls in hermetic cases (the live-product metadata case blew its 5 s budget
  // that way in the first full-suite run).
  for (const [key, value] of Object.entries(PREV_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

/** The CURRENT LuLu render measured live 2026-12-01 (`laptop`). */
function luluAnchorRender(): string {
  return (
    "<html><head><title>laptop | LuLu Kuwait</title></head><body>" +
    '<a href="/en-kw/wagon-r-vibes-laptop-bag-5001-15-6-inches/p/1641941/">Wagon R Vibes Laptop Bag 5001 15.6 inches</a>' +
    '<span data-testid="product-price">2.900 KWD</span>' +
    '<span class="line-through" data-testid="product-price">4.900</span>' +
    '<a href="/en-kw/lenovo-ideapad-1-15iau7-laptop/p/1641942/">Lenovo IdeaPad 1 15IAU7 Laptop, 15.6 inches FHD</a>' +
    '<span data-testid="product-price">239.900 KWD</span>' +
    // A nav link to a product page with no price box: must not become a card.
    '<a href="/en-kw/some-banner/p/999/">Promo banner</a>' +
    "</body></html>"
  );
}

/** The REEA-1221 render: `app-product-card` blocks. */
function luluAppCardRender(): string {
  return (
    '<div class="app-product-card"><a href="/en-kw/philips-air-fryer/p/555/">' +
    '<img alt="Philips 1000 Series Air Fryer, 3.2L hover image"></a>' +
    '<span data-testid="product-price">14.900 KWD</span></div>'
  );
}

function nextStoreGrid(): string {
  return (
    "<html><head><title>Search results for: 'laptop'</title></head><body>" +
    '<li class="item product product-item">' +
    '<a class="product-item-link" href="https://www.nextstore.com.kw/razer-laptop-sleeve.html">' +
    "Razer Laptop Sleeve 16</a>" +
    '<span data-price-amount="34.000" data-price-type="finalPrice"></span>' +
    "</li>" +
    '<li class="item product product-item">' +
    '<a class="product-item-link" href="https://www.nextstore.com.kw/ugreen-laptop-stand.html">' +
    "UGreen Desktop Laptop Stand</a>" +
    '<span data-price-amount="5.000" data-price-type="finalPrice"></span>' +
    "</li>" +
    "</body></html>"
  );
}

/** The markdown render the ladder now leads with (measured shape). */
function nextStoreMarkdown(): string {
  return (
    "Title: Search results for: 'laptop'\n\n" +
    "**[Razer Laptop Sleeve 16](https://www.nextstore.com.kw/razer-laptop-sleeve.html \"Razer Laptop Sleeve 16\")**" +
    "[Razer](https://www.nextstore.com.kw/brand/razer) KD 34.000\n\n" +
    "**[UGreen Desktop Laptop Stand](https://www.nextstore.com.kw/ugreen-laptop-stand.html \"UGreen Desktop Laptop Stand\")**" +
    "[UGreen](https://www.nextstore.com.kw/brand/ugreen) KD 5.000\n"
  );
}

function nextStoreNoMatch(): string {
  return "<html><head><title>Search results for: 'panadol'</title></head><body>Your search did not match any products.</body></html>";
}

function laneOf(name: string) {
  const c = COLLECTORS.find((x) => x.merchant === name);
  if (!c) throw new Error(`lane ${name} missing`);
  return c;
}

describe("REEA-1465 LuLu card render", () => {
  it("reads the CURRENT anchor render (no app-product-card) with real prices", () => {
    const cards = scanLuluListCards(luluAnchorRender());
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({
      title: "Wagon R Vibes Laptop Bag 5001 15.6 inches",
      url: "https://gcc.luluhypermarket.com/en-kw/wagon-r-vibes-laptop-bag-5001-15-6-inches/p/1641941/",
      price: 2.9,
      currency: "KWD",
      wasPrice: 4.9,
    });
    expect(cards[1].price).toBe(239.9);
    // The banner link carries no price box and is skipped, not invented.
    expect(cards.some((c) => c.url.endsWith("/p/999/"))).toBe(false);
  });

  it("keeps reading the app-product-card render (no regression)", () => {
    const cards = scanLuluListCards(luluAppCardRender());
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      title: "Philips 1000 Series Air Fryer, 3.2L",
      price: 14.9,
      currency: "KWD",
    });
  });

  it("the lane's hit contract scores the anchor render against the query", () => {
    const hits = luluListHits(luluAnchorRender(), "laptop");
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]).toMatchObject({ merchant: "Lulu Hypermarket", country: "KW", price: 2.9 });
  });
});

describe("REEA-1465 Next Store grid", () => {
  it("reads the Magento grid the waited relay render returns", () => {
    const hits = nextStoreHits(nextStoreGrid(), "laptop");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      merchant: "Next Store",
      price: 34,
      currency: "KWD",
      url: "https://www.nextstore.com.kw/razer-laptop-sleeve.html",
    });
  });
});

describe("REEA-1465 relay-first lane ladder", () => {
  it("Next Store answers from the markdown relay in ONE call while every plain hop is blocked", async () => {
    // REEA-1465 — the html render answers the shell on nearly every query on
    // this zone, so leading with it spent a relay slot on an unusable answer
    // and put the deployment on the provider's ceiling. Markdown leads now.
    relayText = nextStoreMarkdown();
    const settled = await collectSettled(laneOf("Next Store"), "laptop", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(settled.error).toBeUndefined();
    expect(settled.hits.length).toBe(2);
    expect(relayCalls).toBe(1);
  });

  it("Next Store settles an explicit no-match instead of blocked on a real empty page", async () => {
    // The markdown render leads now; a real page with no matching rows is the
    // store saying "no match", not a blocked zero.
    relayText = "Title: Search results for: 'panadol'\n\nMarkdown Content:\n\nYour search request 'panadol' did not match any products.\n";
    const settled = await collectSettled(laneOf("Next Store"), "panadol", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(settled.error).toBeUndefined();
    expect(settled.hits).toHaveLength(0);
  });

  it("LuLu answers from the relay on the current anchor render", async () => {
    relayHtml = luluAnchorRender();
    const settled = await collectSettled(laneOf("Lulu Hypermarket"), "laptop", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(settled.error).toBeUndefined();
    expect(settled.hits.length).toBeGreaterThanOrEqual(1);
    expect(relayCalls).toBe(1);
  });
});

describe("REEA-1465 parsed-row cache", () => {
  it("replays a cached lane answer without spending a relay call", async () => {
    const url = "https://gcc.luluhypermarket.com/en-kw/list/?search_text=laptop";
    await writeLaneHits("Lulu Hypermarket", url, [
      { title: "Wagon R Vibes Laptop Bag", merchant: "Lulu Hypermarket", price: 2.9, currency: "KWD", url: `${url}#p1641941` },
    ]);
    expect(table.has(laneHitsKey("Lulu Hypermarket", url))).toBe(true);
    const read = await readLaneHits<{ title: string }>("Lulu Hypermarket", url);
    expect(read).toHaveLength(1);

    relayHtml = luluAnchorRender();
    const settled = await collectSettled(laneOf("Lulu Hypermarket"), "laptop", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(settled.hits.length).toBeGreaterThanOrEqual(1);
    expect(relayCalls).toBe(0);
  });

  it("caches a no-match answer as an empty array, not as a miss", async () => {
    const url = "https://www.nextstore.com.kw/catalogsearch/result/index/?q=panadol";
    await writeLaneHits("Next Store", url, []);
    expect(await readLaneHits("Next Store", url)).toEqual([]);
  });
});

describe("REEA-1465 three-attempt markdown hop", () => {
  it("keeps rendering until one attempt is not the Cloudflare interstitial", async () => {
    // Measured on 5347a050f87e: the honest echo cell reported nextStore
    // "challenge-shell" with headroom 20 of 20 — the provider rendered the
    // interstitial, not the page. Two attempts at a ~50% shell rate leave ~25%
    // success, which was the lane's day rate; a third independent render takes
    // the failure probability to ~12.5%; three lifted the post-deploy slice to
    // 46.8% but stopped under the floor, which implies a per-attempt answer
    // rate near 19% — a fourth render takes that to ~57%.
    const shell = "Title: Just a moment...\n\nWarning: Target URL returned error 403\n\nMarkdown Content:\n";
    markdownQueue = [shell, shell, nextStoreMarkdown()];
    const url = "https://www.nextstore.com.kw/catalogsearch/result/index/?q=three-attempt";
    const out = await relayMarkdown(url, "Search results for");
    expect(out).toContain("Search results for: 'laptop'");
    expect(relayCalls).toBe(3);
  });
});

describe("REEA-1465 jina retry headers", () => {
  it("the retry opts out of the relay's cache and asks for a longer render", () => {
    // Measured live 2026-12-01: jina's free tier answers this zone's Cloudflare
    // interstitial from a CACHED snapshot on some queries (keyboard 270 bytes,
    // monitor 870, headphones 873, all without the storefront title), so an
    // immediate retry with the same headers re-read the same 403. Opting the
    // cache out and allowing 60 s answered the real page for monitor /
    // headphones / mouse / ps5 / webcam.
    const retry = jinaRetryHeaders("markdown");
    expect(retry["x-no-cache"]).toBe("true");
    expect(retry["x-timeout"]).toBe("60");
    expect(retry["x-respond-with"]).toBe("markdown");
    // The first attempt keeps the cache so a warm URL still answers fast.
    expect(jinaHeaders("markdown")["x-no-cache"]).toBeUndefined();
    expect(jinaHeaders("markdown")["x-timeout"]).toBe("45");
  });
});

describe("REEA-1465 relay body cache at the measured page sizes", () => {
  it("caches an 883 KB LuLu list page and replays it without spending a relay call", async () => {
    // Measured live: the LuLu list page is 883-921 KB and Next Store's Magento
    // grid 290-402 KB — both ABOVE the pre-1465 256 KB value cap, so neither
    // was ever cached and every attempt re-spent a relay call against the
    // provider's 20/60 s ceiling. At 1 MiB they cache; a repeat must not call.
    relayHtml = "x".repeat(883 * 1024) + '<div class="app-product-card"><span data-testid="product-price">14.900 KWD</span></div>';
    const url = "https://gcc.luluhypermarket.com/en-kw/list/?search_text=air+fryer";
    const first = await jinaClearedHtml(url, ["app-product-card", "product-price"]);
    expect(first.length).toBeGreaterThan(883 * 1024);
    const callsAfterFirst = relayCalls;
    expect(callsAfterFirst).toBe(1);
    expect(writes.some((w) => w.key === `jina-cleared:${url}`)).toBe(true);

    const replayed = await jinaClearedHtml(url, ["app-product-card", "product-price"]);
    expect(replayed.length).toBe(first.length);
    expect(relayCalls).toBe(callsAfterFirst);
  });
});

describe("REEA-1465 deployment-wide relay budget", () => {
  it("spends one shared fixed-window counter key per relay call", async () => {
    relayText = nextStoreMarkdown();
    await collectSettled(laneOf("Next Store"), "laptop", fetch, { deadlineAt: Date.now() + 16_000 });
    const windowId = Math.floor(Date.now() / 60_000);
    const key = relayBudgetKey("jina", windowId);
    expect(table.get(key)?.value).toBe("1");
  });

  it("replays the shared body cache when the window is spent mid-burst", async () => {
    // A burst of workers serving one query all miss the same URL and all ask
    // for a slot; the one that wins is already writing the body. The blocked
    // hop waits one beat and replays that write instead of failing the lane.
    relayText = nextStoreMarkdown();
    for (let i = 0; i < 20; i++) {
      await collectSettled(laneOf("Next Store"), `burst-${i}`, fetch, { deadlineAt: Date.now() + 16_000 });
    }
    const url = "https://www.nextstore.com.kw/catalogsearch/result/index/?q=burst-late";
    const body = "<html><title>Search results for</title></html>";
    // The cache is empty at the first read; a concurrent worker writes it while
    // this hop is waiting out the spent window.
    setTimeout(() => table.set(`jina-cleared:${url}`, { value: body, ttl: 1800 }), 150);
    const out = await jinaClearedHtml(url, ["Search results for"]);
    expect(out).toBe(body);
    expect(relayCalls).toBe(20);
  });

  it("degrades instead of overrunning the provider quota once the shared window is spent", async () => {
    // 20/60 s is the published free ceiling; the 21st call in the same window
    // must degrade rather than earn a 429 and a 20 s cooldown.
    relayText = nextStoreMarkdown();
    for (let i = 0; i < 20; i++) {
      await collectSettled(laneOf("Next Store"), `query-${i}`, fetch, { deadlineAt: Date.now() + 16_000 });
    }
    const spent = relayCalls;
    expect(spent).toBe(20);
    const settled = await collectSettled(laneOf("Next Store"), "query-over", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(relayCalls).toBe(spent);
    // Nothing else can answer (every plain hop 403s), so this call is blocked —
    // which is the honest read of "the relay budget was spent", not a silent 0.
    expect(settled.error).toBeTruthy();
    expect(settled.hits).toHaveLength(0);
  });
});

describe("REEA-1636 shared relay remaining", () => {
  it("publishes the provider remaining, then two spends lower it 5 -> 4 -> 3", async () => {
    relayText = nextStoreMarkdown();
    // The provider's first answer publishes its remaining to the shared store.
    relayRemaining = "5";
    await collectSettled(laneOf("Next Store"), "spend-prime", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    // noteRelayRateLimit publishes fire-and-forget; let the write land.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(table.get("relay-rl:jina")?.value).toBe("5");

    // Subsequent answers carry no header, so nothing republishes: the shared
    // spend path is the only authority, and each spend must DECREMENT it.
    relayRemaining = null;
    await collectSettled(laneOf("Next Store"), "spend-one", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(table.get("relay-rl:jina")?.value).toBe("4");
    await collectSettled(laneOf("Next Store"), "spend-two", fetch, {
      deadlineAt: Date.now() + 16_000,
    });
    expect(table.get("relay-rl:jina")?.value).toBe("3");
    expect(relayCalls).toBe(3);
  });
});

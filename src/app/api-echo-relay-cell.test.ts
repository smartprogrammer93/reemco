/**
 * REEA-1519 — `/api/echo` relay cell regression pins.
 *
 * The REEA-1465 relay cell reported two dishonest shapes on the served head
 * (2c459e1, live 2026-12-01T11:57Z):
 *
 *  1. A hop that hit the probe's own cap resolved the literal string
 *     `"timedOut"`, and the cell measured that sentinel as if it were a body:
 *     `bytes: 8`, product rows counted over the word "timedOut". A capped hop
 *     must report zero bytes and never count the sentinel.
 *  2. The same cap was shorter than the Next Store markdown render, so the
 *     cell said `nextStore.timedOut=true` while `/results?q=microwave` rendered
 *     Next Store offers — a working lane labelled red. A capped hop is now
 *     `inconclusive` (not a lane failure) and is a DIFFERENT cell from a
 *     challenge shell, which is a real body carrying none of the lane's own
 *     markers.
 *
 * The relay hosts are faked in-process (no public internet) and the cap is
 * injectable, so the timeout path is pinned in milliseconds instead of 20 s.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PREV_ENV = {
  REDIS_URL: process.env.REDIS_URL,
  KV_REST_API_URL: process.env.KV_REST_API_URL,
  KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
  CLEARANCE_RELAY: process.env.CLEARANCE_RELAY,
  BROWSER_CLEARANCE: process.env.BROWSER_CLEARANCE,
};

// The probe must run its relay tier in this file, and the shared store is left
// unbound so a cache read cannot answer for the fake relay.
process.env.CLEARANCE_RELAY = "on";
process.env.BROWSER_CLEARANCE = "off";
process.env.REDIS_URL = "";
process.env.KV_REST_API_URL = "";
process.env.KV_REST_API_TOKEN = "";

const { RELAY_TIMEOUT_SENTINEL, emptyRelayVerdict, measureRelayAnswer, probeRelay } = await import(
  "@/app/api/echo/route"
);
const { resetRelayState } = await import("@/lib/collect/browser-clearance");

const JINA_ORIGIN = "https://r.jina.ai";
/** How long the fake reader relay takes to answer. */
let relayDelayMs = 0;
/** What the fake reader relay answers (both html and markdown modes). */
let relayBody = "";
let relayCalls = 0;

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin !== JINA_ORIGIN) throw new Error(`unexpected fetch ${url}`);
    relayCalls += 1;
    if (relayDelayMs > 0) await new Promise((r) => setTimeout(r, relayDelayMs));
    return new Response(relayBody, { headers: { "content-type": "text/html" } });
  }),
);

beforeEach(() => {
  relayDelayMs = 0;
  relayBody = "";
  relayCalls = 0;
  resetRelayState();
});

afterAll(() => {
  for (const [key, value] of Object.entries(PREV_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

const NEXTSTORE_MARKERS = ["Search results for"];

describe("REEA-1519 relay cell — the cap sentinel is never a body", () => {
  it("a capped hop measures zero bytes and zero rows, not the sentinel's 8", () => {
    const cell = measureRelayAnswer(RELAY_TIMEOUT_SENTINEL, NEXTSTORE_MARKERS);
    expect(cell.timedOut).toBe(true);
    expect(cell.ok).toBe(false);
    expect(cell.bytes).toBe(0);
    // The measured defect: the sentinel's own length (8) leaked into `bytes`.
    expect(cell.bytes).not.toBe(RELAY_TIMEOUT_SENTINEL.length);
    // And it is never counted as product rows (`**\[` matches nothing there).
    expect((cell.body.match(/\*\*\[/g) ?? []).length).toBe(0);
    expect(cell.verdict).toBe("inconclusive");
  });

  it("a real body still measures its own bytes", () => {
    const cell = measureRelayAnswer("Search results for microwave\n**[Row](/p/1)", NEXTSTORE_MARKERS);
    expect(cell.timedOut).toBe(false);
    expect(cell.ok).toBe(true);
    expect(cell.bytes).toBeGreaterThan(0);
    expect(cell.verdict).toBe("ok");
  });
});

describe("REEA-1519 relay cell — timeout is not a challenge shell", () => {
  it("a body without the lane's markers is a challenge shell, not a timeout", () => {
    const shell = measureRelayAnswer("<html><title>Just a moment...</title></html>", NEXTSTORE_MARKERS);
    expect(shell.timedOut).toBe(false);
    expect(shell.ok).toBe(false);
    expect(shell.bytes).toBeGreaterThan(0);
    expect(shell.verdict).toBe("challenge-shell");
    expect(shell.verdict).not.toBe("inconclusive");
  });

  it("names a shell the tier discarded from its own last-failure note", () => {
    expect(emptyRelayVerdict("reader relay answered without the lane's content selector")).toBe(
      "challenge-shell",
    );
    expect(emptyRelayVerdict("reader relay markdown carried no product rows")).toBe("challenge-shell");
    // A degraded hop made no call: an empty answer is not a shell.
    expect(emptyRelayVerdict("jina relay cooling down after a rate-limit answer")).toBe("empty");
    expect(emptyRelayVerdict("jina relay budget spent deployment-wide (20/60s)")).toBe("empty");
    expect(emptyRelayVerdict(null)).toBe("empty");
  });
});

describe("REEA-1519 probeRelay — capped and shell cells at the probe level", () => {
  it("a hop slower than the cap lands as inconclusive with zero bytes", async () => {
    relayDelayMs = 200;
    relayBody = "Search results for microwave\n**[Row](/p/1)";
    const cell = await probeRelay(20);
    expect(cell.capMs).toBe(20);
    const next = cell.nextStore as Record<string, unknown>;
    expect(next.timedOut).toBe(true);
    expect(next.ok).toBe(false);
    expect(next.bytes).toBe(0);
    expect(next.productRows).toBe(0);
    expect(next.verdict).toBe("inconclusive");
    // The capped hop names the probe, not a lane failure.
    expect(String(next.reason)).toContain("probe cap hit");
    expect(relayCalls).toBeGreaterThan(0);
  });

  it("a relay that only answered the challenge shell is a different cell", async () => {
    relayBody = "<html><title>Just a moment...</title></html>";
    const cell = await probeRelay(5_000);
    const next = cell.nextStore as Record<string, unknown>;
    expect(next.timedOut).toBe(false);
    expect(next.ok).toBe(false);
    expect(next.verdict).toBe("challenge-shell");
    // The tier discarded the shell body, so the cell reports no bytes but names
    // the shape instead of leaving an ambiguous empty cell.
    expect(next.bytes).toBe(0);
    expect(String(next.reason)).toMatch(/content selector|product rows/);
  });
});

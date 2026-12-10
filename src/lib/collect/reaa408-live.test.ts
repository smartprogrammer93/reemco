import { describe, expect, it } from "vitest";
import { collectLiveResults, resetDiscoveryCache } from "@/lib/collect/live-search";

/**
 * REAA-408 — the fixed query set through the real merchant hops.
 *
 * REEA-1906 — a network probe, not a deterministic gate: the merge gate skips
 * it, the nightly suite sets REEMCO_LIVE_PROBES=1 and runs it. Each query
 * carries a 12 s completion budget instead of waiting out the blocking 16 s
 * ceiling, and the notes still name every merchant and its hit count or error.
 */
const LIVE = process.env.REEMCO_LIVE_PROBES === "1";

describe("REAA-408 live merchant hops", () => {
  it.skipIf(!LIVE)("answers the fixed query set cells through the real hops", async () => {
    resetDiscoveryCache();
    const out: Record<string, unknown> = {};
    for (const q of ["أرز بسمتي", "iPhone 17 Pro"]) {
      const { notes } = await collectLiveResults(q, {
        deadlineMs: 12_000,
        signal: AbortSignal.timeout(12_000),
      });
      out[q] = notes.map((n) => `${n.merchant}:${n.hits}${n.error ? `(${n.error})` : ""}`);
    }
    console.log(JSON.stringify(out, null, 1));
    expect(Object.keys(out)).toHaveLength(2);
  }, 40_000);
});

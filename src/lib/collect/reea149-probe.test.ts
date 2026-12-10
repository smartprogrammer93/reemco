/**
 * REEA-149 — the REEA-134 per-query table method against the live code path.
 * One row per query: the query string, the distinct merchants whose offers
 * actually rendered, whether >=1 offer appeared, and the products' scrapedAt
 * age (AC4: within 24 h confirms query-time fetch). Hits the real retailer
 * endpoints, so run it with network access and REEMCO_LIVE_PROBES=1:
 *
 *   REEMCO_LIVE_PROBES=1 npx vitest run src/lib/collect/reea149-probe.test.ts
 *
 * REEA-1906 — this is a network probe, not a deterministic gate. The merge
 * gate skips it (no runner-egress dependency, no 80 s file); the nightly suite
 * sets REEMCO_LIVE_PROBES=1 and runs the seven queries concurrently, so the
 * probe costs one budget window instead of seven sequential ones.
 */
import { describe, expect, it } from "vitest";
import { collectLiveResults } from "@/lib/collect/live-search";

const LIVE = process.env.REEMCO_LIVE_PROBES === "1";
// The served completion budget, not the 16 s blocking ceiling: the nightly
// runner's egress answers the fast lanes inside it.
const PROBE_DEADLINE_MS = 12_000;

// The brief's six queries (§1) plus the REEA-141 samsung row as regression (AC6).
const QUERIES = [
  "WH-1000XM6",
  "AirPods Pro",
  "JBL Tune 520BT",
  "lg gram",
  "MacBook Air",
  "Lenovo IdeaPad Slim 3",
  "samsung",
];

describe("REEA-149 per-query table (live)", () => {
  it.skipIf(!LIVE)("renders one row per query, concurrently, inside the budget", async () => {
    const rows = await Promise.all(
      QUERIES.map(async (q) => {
        const res = await collectLiveResults(q, {
          deadlineMs: PROBE_DEADLINE_MS,
          signal: AbortSignal.timeout(PROBE_DEADLINE_MS),
        });
        const merchants = new Set<string>();
        for (const p of res.products) for (const o of p.offers) merchants.add(o.merchant);
        const ages = res.products.map((p) => Date.now() - Date.parse(p.scrapedAt ?? ""));
        console.log(
          `ROW | ${q} | ${[...merchants].join(", ")} | offers>=1: ${res.products.length > 0} | ` +
            `maxAgeH: ${ages.length ? (Math.max(...ages) / 3_600_000).toFixed(4) : "n/a"} | notes: ${JSON.stringify(res.notes)}`,
        );
        return { q, offers: res.products.length };
      }),
    );
    for (const row of rows) expect(row.offers).toBeGreaterThan(0);
  }, 40_000);
});

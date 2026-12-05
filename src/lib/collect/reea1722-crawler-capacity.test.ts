/**
 * REEA-1722 — the crawler capacity path for /results bursts.
 *
 * QA's 20-concurrent GPTBot burst on served head `55fd3610` measured cold
 * /results p75 10.5 s and 17/20 documents left as pending shells. Two app-side
 * causes, both pinned here:
 *
 *  1. The page-path admission gate fail-closed every saturated CRAWLER render
 *     to the pending shell. A crawler never runs the follow-up feed, so that
 *     document is final and carries no grid. A collapsed (crawler) serve must
 *     therefore fan out anyway when the cap is saturated — it holds no slot,
 *     so it cannot block a shopper render.
 *  2. A granted crawler slot was held until the run's allSettled tail (8.2 s),
 *     so the queue behind a burst never got capacity in time to paint. A
 *     collapsed run releases its slot on the FINAL stage — the point its
 *     document closes — and its remaining hops stay bounded by the run's own
 *     hop ceiling.
 *
 * Shopper renders keep the fail-closed pending shell + deferred follow-up
 * contract (REEA-1133 / REEA-1516), pinned here as a regression guard.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchImpl } from "@/lib/collect/scraper";

// Module-level windows are read from env at import time: a short crawler wait
// proves the fail-open path quickly, and a small cap proves saturation.
process.env.REEMCO_MAX_INFLIGHT_COLLECTIONS = "2";
process.env.REEMCO_CRAWLER_ADMISSION_WAIT_MS = "60";
process.env.REEMCO_RENDER_ADMISSION_WAIT_MS = "60";
process.env.REEMCO_RENDER_DEFERRED_WAIT_MS = "600";

const {
  CRAWLER_ADMISSION_WAIT_MS,
  MAX_INFLIGHT_COLLECTIONS,
  inflightCollectionCount,
  resetCollectionInflightForTests,
  tryAcquireCollectionSlot,
} = await import("@/lib/collect/inflight");
const { collectLiveResultsStagedAdmitted } = await import("@/lib/collect/live-search");

/** One real-looking Kuwait lane answer, so a served snapshot has a card. */
function liveFetch(delayMs = 0): FetchImpl {
  return async (url: string): Promise<Response> => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (url.includes("xcite.com")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              hits: [
                { name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: 399, currency: "KWD", inStock: true },
              ],
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", { headers: { "content-type": "application/json" } });
  };
}

async function saturate(): Promise<Array<() => void>> {
  const holders: Array<() => void> = [];
  for (let i = 0; i < MAX_INFLIGHT_COLLECTIONS; i += 1) {
    const release = await tryAcquireCollectionSlot(0);
    expect(release).not.toBeNull();
    holders.push(release as () => void);
  }
  return holders;
}

beforeEach(() => {
  resetCollectionInflightForTests();
});

describe("REEA-1722 crawler admission", () => {
  it("pins a bounded crawler wait that fails open instead of fail-closed", () => {
    expect(CRAWLER_ADMISSION_WAIT_MS).toBe(60);
    expect(CRAWLER_ADMISSION_WAIT_MS).toBeGreaterThan(0);
  });

  it("a saturated cap does not blank a crawler document: it fans out with no slot", async () => {
    const holders = await saturate();
    const fetchImpl = vi.fn(liveFetch());

    const stages = await collectLiveResultsStagedAdmitted("samsung galaxy s26 ultra", {
      fetchImpl,
      snapshots: false,
      collapseStages: true,
      deadlineMs: 300,
    });
    const served = await stages.final;

    // The crawler path did fan out — no pending shell, no "deferred" notes.
    // The document closes on its completion clock with the lanes that
    // answered by then (a truncated live answer is still a grid).
    expect(fetchImpl).toHaveBeenCalled();
    expect(served.products.length).toBeGreaterThan(0);
    expect(served.notes.some((n) => (n.error ?? "").includes("deferred"))).toBe(false);
    // A collapsed run serves ONE stage (REEA-1703), never a per-lane chain.
    expect(stages.stages).toHaveLength(1);
    // Fail-open borrowed no capacity from the saturated cap, so a shopper
    // render behind it is never blocked by this crawler.
    expect(inflightCollectionCount()).toBe(MAX_INFLIGHT_COLLECTIONS);

    for (const release of holders) release();
    await stages.allSettled;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(inflightCollectionCount()).toBe(0);
  });

  it("releases a granted crawler slot on the final stage, not on the allSettled tail", async () => {
    // Every hop takes longer than the document clock, so the final stage
    // resolves on the completion clock while the run's hops are still live.
    const stages = await collectLiveResultsStagedAdmitted("reea1722 crawler release query", {
      fetchImpl: liveFetch(400),
      snapshots: false,
      collapseStages: true,
      deadlineMs: 40,
    });
    expect(inflightCollectionCount()).toBe(1);

    await stages.final;
    // Let the release microtask run: capacity is recycled at the document
    // close, not 8.2 s later at the tail cap.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(inflightCollectionCount()).toBe(0);

    await stages.allSettled;
  });

  it("keeps the shopper fail-closed pending shell and deferred follow-up unchanged", async () => {
    const holders = await saturate();
    const fetchImpl = vi.fn(liveFetch());

    const stages = await collectLiveResultsStagedAdmitted("reea1722 shopper burst query", {
      fetchImpl,
      snapshots: false,
    });
    const served = await stages.final;

    // A shopper render still degrades honestly: no fan-out, no cards, one
    // note per lane, and the same run queued behind the response.
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(served.products).toEqual([]);
    expect(served.settled).toBe(false);
    expect(served.notes.every((n) => (n.error ?? "").includes("deferred"))).toBe(true);
    expect(inflightCollectionCount()).toBe(MAX_INFLIGHT_COLLECTIONS);

    // Freeing a slot admits the queued run behind the response.
    holders.shift()?.();
    const converged = await stages.converged;
    expect(fetchImpl).toHaveBeenCalled();
    expect(Array.isArray(converged.products)).toBe(true);

    await stages.allSettled;
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const release of holders) release();
  });
});

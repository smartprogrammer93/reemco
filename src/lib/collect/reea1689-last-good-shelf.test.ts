/**
 * REEA-1689 — a collection window must degrade to the query's LAST-GOOD shelf
 * with an explicit PARTIAL stamp, never to a bare page or a dropped query.
 *
 * These pins prove the three claims the ticket's success condition names:
 *
 *  - the shelf stamp is honest: it carries the stored run's own collection
 *    moment, its age at serve time and the lanes that did not answer, and it
 *    is PAINTABLE (not a paint-suppressed warm-repeat replay);
 *  - a render denied a collection slot serves that shelf instead of the empty
 *    pending shell, and a cold query with no shelf still gets the honest
 *    ledger shell (query bar + per-lane "deferred" notes);
 *  - a live fan-out that answers NOTHING while lanes failed falls back to the
 *    same stored shelf, naming the failed run's own missing lanes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { FetchImpl } from "@/lib/collect/scraper";
import type { SharedKv } from "@/lib/collect/kv";

// The admission windows are module-level constants read from env at import
// time. One slot + a zero admission wait makes the deny deterministic; the
// short deferred window keeps the test fast.
process.env.REEMCO_MAX_INFLIGHT_COLLECTIONS = "1";
process.env.REEMCO_RENDER_ADMISSION_WAIT_MS = "0";
process.env.REEMCO_RENDER_DEFERRED_WAIT_MS = "80";

const {
  MAX_INFLIGHT_COLLECTIONS,
  resetCollectionInflightForTests,
  tryAcquireCollectionSlot,
} = await import("@/lib/collect/inflight");
const { collectLiveResultsStagedAdmitted } = await import("@/lib/collect/live-search");
const {
  LAST_GOOD_SHELF_PREFIX,
  lastGoodShelfKey,
  readLastGoodShelf,
  stampLastGoodShelf,
} = await import("@/lib/collect/last-good-shelf");

const NOW = Date.parse("2026-12-05T21:00:00.000Z");
const SHELF_AT = "2026-12-05T20:00:00.000Z";

function shelfSnapshot(overrides: Partial<LiveSearchResult> = {}): LiveSearchResult {
  return {
    products: [
      {
        productId: "reea1689-shelf-product",
        title: "Panadol Extra 24 tablets",
        brand: "Panadol",
        offers: [],
        coupons: [],
        variations: [],
        alternatives: [],
        scrapedAt: SHELF_AT,
        scrapedAtEpochMs: NOW - 3_600_000,
      },
    ],
    notes: [
      { merchant: "Xcite", hits: 1 },
      { merchant: "Jarir", hits: 0, error: "timeout" },
    ],
    settled: true,
    collectedAt: SHELF_AT,
    collectedAtEpochMs: NOW - 3_600_000,
    ...overrides,
  };
}

/** A fake shared store that answers `get` with the supplied value. */
function fakeKv(value: string | null, opts: { hang?: boolean } = {}): SharedKv {
  return {
    get: async () =>
      opts.hang ? new Promise<string | null>(() => {}) : value,
    set: async () => true,
    size: () => 1,
    reset: () => {},
  } as unknown as SharedKv;
}

function failingFetch(): FetchImpl {
  return async () => {
    throw new Error("retailer unreachable");
  };
}

beforeEach(() => {
  resetCollectionInflightForTests();
});

describe("REEA-1689 last-good shelf stamp", () => {
  it("is honest: shelf time, age, missing lanes and reason, and it is paintable", () => {
    const stamped = stampLastGoodShelf(shelfSnapshot(), NOW, "admission");
    expect(stamped).not.toBeNull();
    expect(stamped?.products).toHaveLength(1);
    expect(stamped?.replay).toBe(false);
    expect(stamped?.settled).toBe(true);
    expect(stamped?.lastGoodShelf?.at).toBe(SHELF_AT);
    expect(stamped?.lastGoodShelf?.ageMs).toBe(3_600_000);
    expect(stamped?.lastGoodShelf?.missingLanes).toEqual(["Jarir"]);
    expect(stamped?.lastGoodShelf?.reason).toBe("admission");
  });

  it("never claims a shelf when there are no rows or no usable stamp", () => {
    expect(stampLastGoodShelf(shelfSnapshot({ products: [] }), NOW, "admission")).toBeNull();
    expect(
      stampLastGoodShelf(
        shelfSnapshot({ collectedAt: undefined, collectedAtEpochMs: undefined, products: [] }),
        NOW,
        "admission",
      ),
    ).toBeNull();
  });

  it("reads the shared shelf with a bounded wait and skips a stored empty answer", async () => {
    const shelf = await readLastGoodShelf("panadol", NOW, {
      kv: fakeKv(JSON.stringify(shelfSnapshot())),
      reason: "admission",
    });
    expect(shelf?.lastGoodShelf?.reason).toBe("admission");
    expect(shelf?.products).toHaveLength(1);

    expect(
      await readLastGoodShelf("panadol", NOW, {
        kv: fakeKv(JSON.stringify(shelfSnapshot({ products: [] }))),
      }),
    ).toBeNull();

    const started = Date.now();
    expect(
      await readLastGoodShelf("panadol", NOW, { kv: fakeKv(null, { hang: true }), budgetMs: 25 }),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("REEA-1689 degrade path on a collection window", () => {
  it("serves the stored shelf, not the empty shell, when the render is denied a slot", async () => {
    const release = await tryAcquireCollectionSlot(0);
    expect(release).not.toBeNull();
    const fetchImpl = vi.fn(failingFetch());
    const kv = fakeKv(JSON.stringify(shelfSnapshot()));

    const stages = await collectLiveResultsStagedAdmitted("reea1689 panadol", {
      fetchImpl,
      snapshots: false,
      lastGoodKv: kv,
    });
    const served = await stages.final;

    // No retailer hop ran; the shelf is the served document.
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(served.products).toHaveLength(1);
    expect(served.lastGoodShelf?.reason).toBe("admission");
    expect(served.lastGoodShelf?.missingLanes).toEqual(["Jarir"]);
    // It is painted, not suppressed (nothing follows it in the paint chain).
    expect(served.replay).toBe(false);
    expect(stages.serveKind).toBe("cold");

    (release as () => void)();
    await stages.allSettled;
  });

  it("keeps the honest ledger shell (query bar + per-lane notes) when no shelf exists", async () => {
    const release = await tryAcquireCollectionSlot(0);
    const fetchImpl = vi.fn(failingFetch());

    const stages = await collectLiveResultsStagedAdmitted("reea1689 first-ever query", {
      fetchImpl,
      snapshots: false,
      lastGoodKv: fakeKv(null),
    });
    const served = await stages.final;
    expect(served.products).toEqual([]);
    expect(served.lastGoodShelf).toBeUndefined();
    expect(served.settled).toBe(false);
    expect(served.notes.length).toBeGreaterThan(0);
    expect(served.notes.every((n) => (n.error ?? "").includes("deferred"))).toBe(true);

    (release as () => void)();
    await stages.allSettled;
  });

  it("falls back to the shelf when the live fan-out answers nothing and lanes failed", async () => {
    const kv = fakeKv(JSON.stringify(shelfSnapshot()));
    const stages = await collectLiveResultsStagedAdmitted("reea1689 failed run", {
      fetchImpl: failingFetch(),
      snapshots: false,
      lastGoodKv: kv,
    });
    const served = await stages.final;
    expect(served.products).toHaveLength(1);
    expect(served.lastGoodShelf?.reason).toBe("collection");
    // The failed run's own lanes are named, not the stored shelf's.
    expect(served.lastGoodShelf?.missingLanes.length).toBeGreaterThan(0);
    expect(served.replay).toBe(false);
    await stages.allSettled;
  });

  it("pins the storage namespace separate from the warm-repeat entry", () => {
    expect(LAST_GOOD_SHELF_PREFIX).toBe("pc:lg:");
    expect(lastGoodShelfKey("panadol")).toBe("pc:lg:panadol");
    expect(MAX_INFLIGHT_COLLECTIONS).toBe(1);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_STATS_MAX_STALE_MS,
  CATALOG_STATS_TTL_MS,
  getCachedCatalogStats,
  resetCatalogStatsCache,
} from "@/lib/catalog/stats-cache";

// REEA-1845 — GET /api/catalog/stats is a reporting read whose cold computation
// scans `offers` many times (11-55 s measured on the live catalog). The memo
// must serve repeats without recomputing, keep answering the last payload while
// it refreshes, and never cache a failure.
describe("catalog stats memo", () => {
  beforeEach(() => {
    resetCatalogStatsCache();
    vi.useRealTimers();
  });

  it("serves a repeat inside the 60 s window without recomputing", async () => {
    const compute = vi.fn(async () => ({ n: 1 }));
    const first = await getCachedCatalogStats(compute);
    const second = await getCachedCatalogStats(compute);
    expect(first).toEqual({ n: 1 });
    expect(second).toBe(first);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(CATALOG_STATS_TTL_MS).toBe(60_000);
  });

  it("serves the last payload while a refresh runs after the window", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const compute = vi.fn(async () => ({ n: ++n }));
    const first = await getCachedCatalogStats(compute);
    vi.advanceTimersByTime(CATALOG_STATS_TTL_MS + 1_000);
    const stale = await getCachedCatalogStats(compute);
    expect(stale).toBe(first);
    // The refresh is behind the response; the next call sees its result.
    await vi.waitFor(async () => {
      const next = await getCachedCatalogStats(compute);
      expect(next).toEqual({ n: 2 });
    });
    expect(CATALOG_STATS_MAX_STALE_MS).toBeGreaterThan(CATALOG_STATS_TTL_MS);
    vi.useRealTimers();
  });

  it("does not cache a failed computation", async () => {
    const failing = vi.fn(async () => {
      throw new Error("db down");
    });
    await expect(getCachedCatalogStats(failing)).rejects.toThrow("db down");
    const ok = vi.fn(async () => ({ n: 1 }));
    await expect(getCachedCatalogStats(ok)).resolves.toEqual({ n: 1 });
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("coalesces concurrent cold misses onto one computation", async () => {
    let resolve: (value: { n: number }) => void = () => {};
    const compute = vi.fn(
      () =>
        new Promise<{ n: number }>((r) => {
          resolve = r;
        }),
    );
    const a = getCachedCatalogStats(compute);
    const b = getCachedCatalogStats(compute);
    resolve({ n: 7 });
    await expect(a).resolves.toEqual({ n: 7 });
    await expect(b).resolves.toEqual({ n: 7 });
    expect(compute).toHaveBeenCalledTimes(1);
  });
});

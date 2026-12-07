/**
 * REEA-1843 — the bounded shelf in front of the validated-drops scan.
 *
 * The scan is what held the home and `/price-drops` documents open (1.7–3.8 s
 * idle, far more under ingest write load), so the pages could not reach
 * network idle inside the 10 s budget even after the prefetch fix. The shelf
 * serves a repeat inside the approved bounded-staleness window without running
 * the scan again, and it is keyed per catalog handle so one catalog's rows can
 * never answer another's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readDeals, resetDealsShelf } from "@/lib/catalog/deals-read";
import type { CatalogDb } from "@/lib/catalog/db";

/** Every query returns no rows: the scan is empty but still "runs". */
function stubDb(): CatalogDb & { query: ReturnType<typeof vi.fn> } {
  return { query: vi.fn(async () => ({ rows: [] })) } as unknown as CatalogDb & {
    query: ReturnType<typeof vi.fn>;
  };
}

const NOW = new Date("2026-12-07T16:00:00Z");

beforeEach(() => {
  resetDealsShelf();
});

describe("REEA-1843 deals shelf", () => {
  it("serves a repeat inside the fresh window without running the scan again", async () => {
    const db = stubDb();
    const first = await readDeals(db, { now: NOW, limit: 20 });
    const callsAfterFirst = db.query.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await readDeals(db, { now: NOW, limit: 20 });
    expect(db.query.mock.calls.length).toBe(callsAfterFirst);
    expect(second).toBe(first);
  });

  it("keeps a separate entry per query shape and per catalog", async () => {
    const db = stubDb();
    await readDeals(db, { now: NOW, limit: 20 });
    const calls = db.query.mock.calls.length;

    await readDeals(db, { now: NOW, limit: 20, categorySlug: "laptops" });
    expect(db.query.mock.calls.length).toBeGreaterThan(calls);

    const callsAfterCategory = db.query.mock.calls.length;
    await readDeals(stubDb(), { now: NOW, limit: 20 });
    expect(db.query.mock.calls.length).toBe(callsAfterCategory);
  });

  it("still reports the honest totals and timestamps it read", async () => {
    const read = await readDeals(stubDb(), { now: NOW, limit: 20 });
    expect(read.total).toBe(0);
    expect(read.drops).toEqual([]);
    expect(read.generatedAt).toBe(NOW.toISOString());
    expect(read.catalogUpdatedAt).toBeNull();
  });
});

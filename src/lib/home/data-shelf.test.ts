/**
 * The home shelf must not remember a failed catalog read.
 *
 * `loadHomeCatalog` turned a failed store count into `null` and the shelf
 * stored that like an answer, so one bad read served an empty home page (no
 * store count, no trending rail) to everyone for the full five-minute window.
 * A failure now degrades only the request that hit it; the next request tries
 * the catalog again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ serving: vi.fn(), trending: vi.fn() }));

vi.mock("@/lib/catalog/stores-read", () => ({
  readServingStores: mocks.serving,
  readTrendingProducts: mocks.trending,
}));

import type { catalogDb } from "@/lib/catalog/db";
import { readHomeCatalog, resetHomeShelf } from "./data";

const db = {} as ReturnType<typeof catalogDb>;
/** The shelf stamps entries with the real clock, so offsets start there. */
const NOW = Date.now();

const SERVING = { count: 18, updatedAt: "2026-12-10T11:30:00.000Z" };
const TRENDING = [
  {
    id: "p1",
    slug: "apple-iphone-17-pro",
    titleEn: "Apple iPhone 17 Pro 256GB",
    titleAr: null,
    fromPriceKwd: "399.000",
    storeCount: 5,
    imageUrl: null,
  },
];

beforeEach(() => {
  resetHomeShelf();
  mocks.serving.mockReset();
  mocks.trending.mockReset();
});

describe("home shelf — failures are not answers", () => {
  it("degrades the failing request without shelving it", async () => {
    mocks.serving.mockRejectedValue(new Error("pool timeout"));
    mocks.trending.mockResolvedValue(TRENDING);

    const first = await readHomeCatalog(db, NOW);
    expect(first.serving).toBeNull();
    expect(mocks.serving).toHaveBeenCalledTimes(1);

    // The next request retries instead of inheriting the empty home page.
    mocks.serving.mockResolvedValue(SERVING);
    const second = await readHomeCatalog(db, NOW + 1_000);
    expect(second.serving).toEqual(SERVING);
    expect(mocks.serving).toHaveBeenCalledTimes(2);

    // A real answer is shelved: a third call reuses it even though the
    // catalog has gone bad again.
    mocks.serving.mockRejectedValue(new Error("pool timeout"));
    const third = await readHomeCatalog(db, NOW + 2_000);
    expect(third.serving).toEqual(SERVING);
    expect(mocks.serving).toHaveBeenCalledTimes(2);
  });

  it("shelves the store count when only the trending rail failed", async () => {
    mocks.serving.mockResolvedValue(SERVING);
    mocks.trending.mockRejectedValue(new Error("pool timeout"));

    const first = await readHomeCatalog(db, NOW);
    expect(first.serving).toEqual(SERVING);
    expect(first.trending).toEqual([]);

    // The store count is the page's headline; the rail is cosmetic, so the
    // read is shelved and the scan is not repeated.
    const second = await readHomeCatalog(db, NOW + 1_000);
    expect(second.serving).toEqual(SERVING);
    expect(mocks.serving).toHaveBeenCalledTimes(1);
  });

  it("serves a shelf older than the fresh window while it revalidates", async () => {
    mocks.serving.mockResolvedValue(SERVING);
    mocks.trending.mockResolvedValue(TRENDING);
    await readHomeCatalog(db, NOW);

    mocks.serving.mockResolvedValue({ count: 19, updatedAt: SERVING.updatedAt });
    const stale = await readHomeCatalog(db, NOW + 200_000);
    expect(stale.serving).toEqual(SERVING);
    expect(mocks.serving).toHaveBeenCalledTimes(2);
  });
});

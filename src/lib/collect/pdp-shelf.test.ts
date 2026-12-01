/**
 * REEA-1499 — PDP bounded-staleness shelf pins.
 *
 * The sitemap's dominant indexable inventory is /product/* (307 of 338 URLs on
 * stamp f6964dc). Before this, every render started a per-product fan-out, so a
 * crawler pass paid one cold scrape per URL. The shelf helper must serve the
 * painted live rows inside the crawl-shelf TTL and return null (forcing the
 * real live re-check) once the shelf has aged out — and it must never invent a
 * row or a stamp.
 */
import { describe, expect, it } from "vitest";
import { shelfProductCollection } from "@/lib/collect/runner";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";
import type { NormalizedProduct } from "@/types/product";

const NOW = Date.parse("2026-12-01T07:00:00.000Z");

function productWith(stamps: Array<string | undefined>): NormalizedProduct {
  return {
    productId: "iphone-17-pro",
    title: "iPhone 17 Pro",
    brand: "Apple",
    offers: stamps.map((collectedAt, index) => ({
      merchant: index === 0 ? "Xcite" : "Jarir",
      domain: index === 0 ? "xcite.com" : "jarir.com",
      price: 499,
      currency: "KWD",
      url: `https://example.test/${index}`,
      inStock: true,
      collectedAt: collectedAt as string,
      method: "live" as const,
    })),
    coupons: [],
    variations: [],
    alternatives: [],
  };
}

const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

describe("REEA-1499 PDP shelf", () => {
  it("serves a terminal shelf from fresh stamped rows without a fan-out", async () => {
    const shelf = shelfProductCollection(productWith([iso(10_000), iso(20_000)]), NOW);
    expect(shelf).not.toBeNull();
    const job = await shelf!.firstStage;
    expect(job.status).toBe("complete");
    expect(job.mode).toBe("cache");
    expect(job.offers).toHaveLength(2);
    // Every painted row keeps its own collection stamp (honest label).
    expect(job.offers.map((o) => o.collectedAt)).toEqual([iso(10_000), iso(20_000)]);
    expect(job.finishedAt).toBe(iso(10_000));
    expect(job.startedAt).toBe(iso(20_000));
    expect(job.subtasks).toHaveLength(2);
    expect(job.subtasks.every((s) => s.status === "done")).toBe(true);
    // The terminal snapshot is the same promise for both stages: no run tail.
    expect(shelf!.finalStage).toBe(shelf!.firstStage);
  });

  it("accepts a shelf exactly at the TTL boundary", () => {
    expect(shelfProductCollection(productWith([iso(CRAWL_SHELF_TTL_MS)]), NOW)).not.toBeNull();
  });

  it("refuses an aged shelf so the next request refreshes live", () => {
    expect(
      shelfProductCollection(productWith([iso(CRAWL_SHELF_TTL_MS + 1)]), NOW),
    ).toBeNull();
  });

  it("refuses a mixed-age shelf (one aged row cannot ride a fresh label)", () => {
    expect(
      shelfProductCollection(
        productWith([iso(1_000), iso(CRAWL_SHELF_TTL_MS + 1)]),
        NOW,
      ),
    ).toBeNull();
  });

  it("refuses unstamped rows (a bundled catalog row is not an observation)", () => {
    expect(shelfProductCollection(productWith([undefined]), NOW)).toBeNull();
    expect(shelfProductCollection(productWith([]), NOW)).toBeNull();
  });

  it("refuses a row whose stamp cannot be parsed", () => {
    expect(shelfProductCollection(productWith(["not-a-date"]), NOW)).toBeNull();
  });
});

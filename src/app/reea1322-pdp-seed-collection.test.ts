/**
 * REEA-1322 AC4 — a shared PDP link carrying the clicked-card `o=` seed must
 * run a FRESH collection, not take the REEA-1499 bounded-staleness shelf.
 *
 * The seed is a provisional first paint only; the recipient always re-collects
 * (retailer status events), so a fresh-looking seed can never become the
 * terminal answer by accident. A bare sitemap URL keeps the crawl shelf.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NormalizedProduct } from "@/types/product";

const mocks = vi.hoisted(() => ({
  startStaged: vi.fn(),
  shelf: vi.fn(),
  resolveIdentity: vi.fn(),
  findLastCompleted: vi.fn(),
}));

vi.mock("@/lib/collect/runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/collect/runner")>();
  return {
    ...actual,
    startProductCollectionStaged: mocks.startStaged,
    shelfProductCollection: mocks.shelf,
  };
});

vi.mock("@/lib/product-identity", () => ({
  resolveProductIdentity: mocks.resolveIdentity,
}));

vi.mock("@/lib/collect/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/collect/store")>();
  return { ...actual, findLastCompleted: mocks.findLastCompleted };
});

import { loadPdpPageData } from "@/lib/pdp-page-data";
import { encodeClickSeed } from "@/lib/pdp-click-seed";

const STAMP = new Date().toISOString();

function seededProduct(productId: string): NormalizedProduct {
  return {
    productId,
    title: "Apple iPhone 15",
    brand: "Apple",
    offers: [
      {
        merchant: "Xcite",
        price: 204.9,
        currency: "KWD",
        url: "https://www.xcite.com/iphone-15/p",
        inStock: true,
        collectedAt: STAMP,
        collectedAtEpochMs: Date.parse(STAMP),
        method: "cache",
      },
    ] as unknown as NormalizedProduct["offers"],
    coupons: [],
    variations: [],
    alternatives: [],
  };
}

function fakeCollection(id: string) {
  return {
    jobId: id,
    firstStage: Promise.resolve(null),
    finalStage: Promise.resolve(null),
  };
}

beforeEach(() => {
  mocks.startStaged.mockReset();
  mocks.shelf.mockReset();
  mocks.resolveIdentity.mockReset();
  mocks.findLastCompleted.mockReset();
  mocks.findLastCompleted.mockResolvedValue(null);
  mocks.startStaged.mockImplementation(async () => fakeCollection("live-run"));
  mocks.shelf.mockReturnValue(fakeCollection("shelf-run"));
});

describe("REEA-1322 AC4 — a seeded share always re-collects", () => {
  it("bypasses the bounded-staleness shelf and starts a live run", async () => {
    const productId = "reea1322-seeded-share";
    const product = seededProduct(productId);
    mocks.resolveIdentity.mockResolvedValue(product);
    const seed = encodeClickSeed(productId, product.offers);
    expect(seed).toBeTruthy();

    const data = await loadPdpPageData(productId, "KW", "iphone", seed!);
    expect(data).not.toBeNull();
    // The fresh collection ran even though every seed row is inside the shelf
    // TTL (the mocked shelf would have answered).
    expect(mocks.startStaged).toHaveBeenCalledTimes(1);
    expect(mocks.shelf).not.toHaveBeenCalled();
    expect(data!.stagedCollection).toBeDefined();
    expect(await data!.stagedCollection).toMatchObject({ jobId: "live-run" });
  });

  it("keeps the crawl shelf for a bare sitemap URL with no seed", async () => {
    const productId = "reea1322-bare-sitemap";
    const product = seededProduct(productId);
    mocks.resolveIdentity.mockResolvedValue(product);

    const data = await loadPdpPageData(productId, "KW", "", "");
    expect(data).not.toBeNull();
    expect(mocks.startStaged).not.toHaveBeenCalled();
    expect(mocks.shelf).toHaveBeenCalledTimes(1);
    expect(await data!.stagedCollection).toMatchObject({ jobId: "shelf-run" });
  });
});

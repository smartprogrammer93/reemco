/**
 * REEA-1835 — a result card's catalog id must resolve to that catalog product
 * on the product page, and the page must not fan out to retailers to find it.
 * These pins the page-data wiring: a catalog id returns the catalog identity
 * (with its own title, image and offers), the canonical id stays the catalog
 * id, and the legacy live resolver is never consulted.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NormalizedProduct } from "@/types/product";

const mocks = vi.hoisted(() => ({
  readCatalogIdentity: vi.fn(),
  catalogProductShelf: vi.fn(),
  resolveIdentity: vi.fn(),
  findLastCompleted: vi.fn(),
}));

vi.mock("@/lib/catalog/pdp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/catalog/pdp")>();
  return {
    ...actual,
    readCatalogIdentity: mocks.readCatalogIdentity,
    catalogProductShelf: mocks.catalogProductShelf,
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

const ID = "680dddef-3287-4b25-a201-6024b863fa0d";

function catalogIdentity(): NormalizedProduct {
  return {
    productId: ID,
    title: "Samsung 83 OLED Smart TV, QA83S85HAEXZN  - Black",
    brand: "SAMSUNG",
    image: "/img/64a2ae12e8e9b047-320.webp",
    offers: [
      {
        merchant: "Best Al-Yousifi",
        price: 1099.9,
        currency: "KWD",
        url: "https://bestalyousifi.com/p/qa83s85haexzn",
        inStock: true,
        collectedAt: "2026-12-06T19:21:54.307Z",
        collectedAtEpochMs: Date.parse("2026-12-06T19:21:54.307Z"),
        method: "cache",
      },
    ] as unknown as NormalizedProduct["offers"],
    coupons: [],
    variations: [],
    alternatives: [],
  };
}

const SHELF = {
  jobId: `shelf-${ID}`,
  firstStage: Promise.resolve({ status: "complete" }),
  finalStage: Promise.resolve({ status: "complete" }),
};

beforeEach(() => {
  mocks.readCatalogIdentity.mockReset();
  mocks.catalogProductShelf.mockReset();
  mocks.resolveIdentity.mockReset();
  mocks.findLastCompleted.mockReset();
  mocks.catalogProductShelf.mockReturnValue(SHELF);
  mocks.findLastCompleted.mockResolvedValue(null);
});

describe("PDP resolves a catalog result-card id", () => {
  it("paints the catalog product and never runs the live resolver", async () => {
    mocks.readCatalogIdentity.mockResolvedValue(catalogIdentity());

    const data = await loadPdpPageData(ID, "KW", "", "");

    expect(data).not.toBeNull();
    expect(data!.catalogBacked).toBe(true);
    expect(data!.product.productId).toBe(ID);
    expect(data!.product.title).toBe("Samsung 83 OLED Smart TV, QA83S85HAEXZN  - Black");
    expect(data!.product.image).toBe("/img/64a2ae12e8e9b047-320.webp");
    expect(data!.product.offers.map((offer) => offer.merchant)).toEqual(["Best Al-Yousifi"]);
    expect(data!.canonicalProductId).toBe(ID);
    expect(await data!.stagedCollection).toBe(SHELF);
    expect(mocks.resolveIdentity).not.toHaveBeenCalled();
    expect(mocks.catalogProductShelf).toHaveBeenCalledWith(data!.product, expect.any(Number));
  });

  it("keeps the legacy live path for an id that is not in the catalog", async () => {
    mocks.readCatalogIdentity.mockResolvedValue(null);
    mocks.resolveIdentity.mockResolvedValue({
      ...catalogIdentity(),
      productId: "apple-iphone17-pro-256gb",
      title: "Apple iPhone 17 Pro 256GB",
    });

    const data = await loadPdpPageData("apple-iphone17-pro-256gb", "KW", "iphone", "");

    expect(data!.catalogBacked).toBeUndefined();
    expect(data!.product.title).toBe("Apple iPhone 17 Pro 256GB");
    expect(mocks.resolveIdentity).toHaveBeenCalledWith("apple-iphone17-pro-256gb", "KW", "iphone");
  });

  it("returns null when neither the catalog nor the live path knows the id", async () => {
    mocks.readCatalogIdentity.mockResolvedValue(null);
    mocks.resolveIdentity.mockResolvedValue(null);
    expect(await loadPdpPageData("nope", "KW", "", "")).toBeNull();
  });
});

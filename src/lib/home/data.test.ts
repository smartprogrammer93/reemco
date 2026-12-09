/**
 * Pins the home data seam's rules against a real catalog (PGlite): only
 * enabled Kuwait retailers with fresh in-stock KWD offers count, the store
 * number is the catalog's true number, and the trending rail folds the same
 * fresh offers the results shelf reads.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { readServingStores, readTrendingProducts } from "@/lib/catalog/stores-read";
import {
  categorySlugForTitle,
  fallbackArtFor,
  groupDigits,
  normalizeTitleKey,
} from "@/lib/home/data";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";

const NOW = new Date("2026-12-07T12:00:00.000Z");
let db: PgliteDb;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

async function retailer(slug: string, name: string) {
  return upsertRetailer(db, {
    slug,
    name,
    baseUrl: `https://${slug}.example`,
    sourceKind: "shopify_json",
    politeness: SHOPIFY_POLITENESS,
    enabled: true,
  });
}

function item(overrides: Partial<RawProduct>): RawProduct {
  return {
    externalId: "sku-1",
    sourceUrl: "https://store.example/products/x",
    title: "Apple iPhone 17 Pro 256GB",
    identities: [{ kind: "mpn", value: "MPN-IPHONE", scope: "global" }],
    imageUrls: ["https://cdn.shopify.com/x.jpg"],
    priceKwd: "429.900",
    inStock: true,
    fetchedAt: new Date("2026-12-07T11:00:00.000Z"),
    ...overrides,
  };
}

async function seed(retailerId: string, raw: RawProduct, kind: "full" | "delta" = "full") {
  const runId = await startRun(db, retailerId, kind);
  await storeRawProduct(db, { retailerId, runId }, raw);
}

describe("home store list — computed from the catalog", () => {
  // The fixture is pinned to NOW, but product_stats is refreshed with SQL now()
  // (PGlite reads Date.now), so pin the clock or the 48 h freshness window
  // expires in real time (time-bomb, found 2026-12-09).
  beforeAll(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW.getTime());
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeAll(async () => {
    const blink = await retailer("blink", "Blink");
    const wibi = await retailer("wibi", "Wibi");
    const quadra = await retailer("quadra", "Quadra");
    const astore = await retailer("astore", "Astore");

    // Two Kuwait stores carry the same product with a fresh in-stock offer.
    await seed(blink.id, item({ externalId: "blink-1" }));
    await seed(wibi.id, item({ externalId: "wibi-1" }));
    // Out of stock does not count.
    await seed(
      quadra.id,
      item({
        externalId: "quadra-1",
        title: "Samsung 65 inch Smart TV",
        identities: [{ kind: "mpn", value: "MPN-TV", scope: "global" }],
        inStock: false,
      }),
    );
    // Older than 48 h does not count.
    await seed(
      astore.id,
      item({
        externalId: "astore-1",
        title: "Nivea cream 200ml",
        identities: [{ kind: "mpn", value: "MPN-NIVEA", scope: "global" }],
        fetchedAt: new Date("2026-12-05T10:00:00.000Z"),
      }),
    );
  });

  it("counts only stores with a fresh in-stock Kuwait offer", async () => {
    const serving = await readServingStores(db, NOW);
    expect(serving.count).toBe(2);
    expect(serving.names).toEqual(["Blink", "Wibi"]);
    expect(serving.stores.map((store) => store.offers)).toEqual([1, 1]);
    expect(serving.updatedAt).toBe("2026-12-07T11:00:00.000Z");
  });

  it("ranks trending by distinct fresh stores, not by a live fan-out", async () => {
    const trending = await readTrendingProducts(db, NOW, 5);
    expect(trending).toHaveLength(1);
    expect(trending[0].titleEn).toContain("iPhone 17 Pro");
    expect(trending[0].storeCount).toBe(2);
    expect(trending[0].fromPriceKwd).toBe("429.900");
  });
});

describe("home data — category art map", () => {
  it("maps product titles to the committed home categories", () => {
    expect(categorySlugForTitle("Apple iPhone 17 Pro")).toBe("phones");
    expect(categorySlugForTitle("Samsung 65 inch Smart TV")).toBe("tv");
    expect(categorySlugForTitle("Nivea cream 200ml")).toBe("beauty");
    expect(categorySlugForTitle("Mystery box")).toBe("other");
  });

  it("normalises duplicate catalog titles to one key", () => {
    expect(normalizeTitleKey("Xiaomi 18 Pro Max 5G Gaming Mobile, 512 GB")).toBe(
      "xiaomi 18 pro max 5g gaming mobile, 512 gb",
    );
    expect(normalizeTitleKey("  Xiaomi   18 Pro Max 5G Gaming Mobile, 512 GB  ")).toBe(
      normalizeTitleKey("Xiaomi 18 Pro Max 5G Gaming Mobile, 512 GB"),
    );
  });
});

describe("home data — missing image fallback", () => {
  it("maps a product title to its committed category illustration", () => {
    expect(fallbackArtFor("Apple iPhone 17 Pro")).toBe("/design/categories/phones.svg");
    expect(fallbackArtFor("Samsung 65 inch Smart TV")).toBe("/design/categories/tv.svg");
    expect(fallbackArtFor("Nivea cream 200ml")).toBe("/design/categories/beauty.svg");
  });

  it("falls back to the neutral home illustration for an unknown class", () => {
    expect(fallbackArtFor("Mystery box")).toBe("/design/categories/home.svg");
  });
});

describe("home data — count formatting", () => {
  it("groups digits deterministically", () => {
    expect(groupDigits(23)).toBe("23");
    expect(groupDigits(1234)).toBe("1,234");
  });
});

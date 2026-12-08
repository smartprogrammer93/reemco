import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bathBodyWorksTotal, parseBathBodyWorksHit, parseBathBodyWorksIndex } from "@/lib/retailers/bath-body-works/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/bath-body-works/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-08T06:00:00Z") };

describe("bath & body works parse", () => {
  it("emits one item per index record with a 3-decimal KWD price and its source URL", () => {
    const items = parseBathBodyWorksIndex(fixture("index.json"), options);
    expect(items).toHaveLength(2);
    const mist = items.find((item) => item.externalId === "Q028003661");
    expect(mist?.title).toBe("Into the Night");
    expect(mist?.titleAr).toBe("إنتو ذا نايت");
    expect(mist?.priceKwd).toBe("8.000");
    expect(mist?.sourceUrl).toBe("https://www.bathandbodyworks.com.kw/en/buy-night-fine-fragrance-mist-4");
    expect(mist?.fetchedAt.toISOString()).toBe("2026-12-08T06:00:00.000Z");
    expect(mist?.brand).toBe("Bath & Body Works");
    expect(mist?.categorySlug).toBe("body-care-fragrance-body-sprays-mists");
  });

  it("keeps the gallery the index publishes", () => {
    const items = parseBathBodyWorksIndex(fixture("index.json"), options);
    for (const item of items) {
      expect(item.imageUrls.length).toBeGreaterThan(0);
      expect(item.imageUrls[0]).toMatch(/^https:\/\/media\.alshaya\.com\//);
    }
  });

  it("records the retailer SKU and the published stock", () => {
    const items = parseBathBodyWorksIndex(fixture("index.json"), options);
    const mist = items.find((item) => item.externalId === "Q028003661");
    expect(mist?.identities).toEqual([
      { kind: "sku", value: "Q028003661", scope: "retailer" },
      { kind: "gtin", value: "667559284697", scope: "global" },
      { kind: "mpn", value: "28003661", scope: "global" },
    ]);
    expect(mist?.inStock).toBe(true);
    expect(mist?.deliveryEta).toBe("same day");
    expect(mist?.attributes?.Size).toBe("8 fl oz / 236 mL");
  });

  it("stores a validated barcode as a global GTIN and ignores an invalid one", () => {
    const valid = parseBathBodyWorksHit(
      {
        sku: "Q000000001",
        title: { en: "Valid GTIN" },
        url: { en: "/en/buy-valid" },
        final_price: { en: 5 },
        in_stock: 1,
        stock_quantity: 10,
        media: [{ url: "https://media.alshaya.com/a.jpg" }],
        attr_aims_barcode: "4006381333931",
      },
      options,
    );
    expect(valid?.identities).toContainEqual({ kind: "gtin", value: "4006381333931", scope: "global" });
    const invalid = parseBathBodyWorksHit(
      {
        sku: "Q000000002",
        title: { en: "Invalid GTIN" },
        url: { en: "/en/buy-invalid" },
        final_price: { en: 5 },
        in_stock: 1,
        media: [{ url: "https://media.alshaya.com/a.jpg" }],
        attr_aims_barcode: 667559284690,
      },
      options,
    );
    expect(invalid?.identities.some((identity) => identity.kind === "gtin")).toBe(false);
  });

  it("keeps a strikethrough only when it is above the price", () => {
    const item = parseBathBodyWorksHit(
      {
        sku: "Q000000003",
        title: { en: "On sale" },
        url: { en: "/en/buy-sale" },
        final_price: { en: 6.5 },
        original_price: { en: 9 },
        in_stock: 1,
        media: [{ url: "https://media.alshaya.com/a.jpg" }],
      },
      options,
    );
    expect(item?.priceKwd).toBe("6.500");
    expect(item?.wasPriceKwd).toBe("9.000");
  });

  it("skips a record without a SKU, title or price instead of inventing one", () => {
    const payload = {
      results: [
        {
          hits: [
            { sku: "A", title: { en: "No price" }, url: { en: "/en/a" } },
            { sku: "B", title: { en: "" }, url: { en: "/en/b" }, final_price: { en: 1 } },
            { title: { en: "No SKU" }, url: { en: "/en/c" }, final_price: { en: 1 } },
          ],
          nbHits: 3,
        },
      ],
    };
    expect(parseBathBodyWorksIndex(payload, options)).toHaveLength(0);
    expect(parseBathBodyWorksIndex(null, options)).toHaveLength(0);
  });

  it("reads the index's own total for the sweep's stopping condition", () => {
    expect(bathBodyWorksTotal(fixture("index.json"))).toBe(1171);
    expect(bathBodyWorksTotal({})).toBe(0);
  });
});

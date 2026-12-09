import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aiviTotal, parseAiviHits, parseAiviProduct } from "@/lib/retailers/aivi/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/aivi/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-08T00:30:00Z") };

describe("aivi parse", () => {
  it("emits one item per KW index record with a 3-decimal KWD price and its source URL", () => {
    const items = parseAiviHits(fixture("index.json"), options);
    expect(items).toHaveLength(3);
    const sandals = items.find((item) => item.externalId === "699582");
    expect(sandals?.title).toBe("Black Madrid Sandals");
    expect(sandals?.priceKwd).toBe("10.500");
    expect(sandals?.sourceUrl).toBe("https://en-kw.6thstreet.com/black-madrid-sandals.html");
    expect(sandals?.brand).toBe("Birkenstock");
    expect(sandals?.fetchedAt.toISOString()).toBe("2026-12-08T00:30:00.000Z");
  });

  it("keeps the gallery and points it at the live image CDN", () => {
    const items = parseAiviHits(fixture("index.json"), options);
    for (const item of items) {
      expect(item.imageUrls.length).toBeGreaterThan(0);
      for (const url of item.imageUrls) {
        expect(url.startsWith("https://")).toBe(true);
        expect(new URL(url).hostname).toBe("media.6media.me");
        expect(url).not.toContain("/cache/");
      }
    }
    // The gallery's original path is preferred over the retired cached path.
    expect(items[0].imageUrls[0]).toBe(
      "https://media.6media.me/media/catalog/product/b/k/bkmadr-128163-bkblack-760x850.jpg",
    );
  });

  it("recovers a record that only publishes a cached image path", () => {
    const [item] = parseAiviHits(
      {
        nbHits: 1,
        hits: [
          {
            name: "Only cached",
            url: "https://en-kw.aivi.com/only-cached.html",
            objectID: "9",
            price: [{ KWD: { default: 3 } }],
            image_url:
              "//media.6thstreet.com/media/catalog/product/cache/image/311x348/beff4985b56e3afdbeabfc89641a4582/o/n/only-cached-760x850.jpg",
          },
        ],
      },
      options,
    );
    expect(item?.imageUrls).toEqual([
      "https://media.6media.me/media/catalog/product/o/n/only-cached-760x850.jpg",
    ]);
  });

  it("records the SKU, the variant barcode as a GTIN and the Algolia object id", () => {
    const items = parseAiviHits(fixture("index.json"), options);
    const sandals = items.find((item) => item.externalId === "699582");
    expect(sandals?.identities).toEqual([
      { kind: "mpn", value: "BKMADR-128163-BKBLACK", scope: "global" },
      { kind: "gtin", value: "4052001423810", scope: "global" },
    ]);
  });

  it("marks stock from the index and keeps the strike-through only when it is higher", () => {
    const items = parseAiviHits(fixture("index.json"), options);
    for (const item of items) expect(item.inStock).toBe(true);
    const sale = items.find((item) => item.externalId === "491888");
    expect(sale?.priceKwd).toBe("17.000");
    expect(sale?.wasPriceKwd).toBe("28.000");
    expect(items.find((item) => item.externalId === "699582")?.wasPriceKwd).toBeUndefined();
  });

  it("reads the category path, colour and the published size range", () => {
    const items = parseAiviHits(fixture("index.json"), options);
    const sandals = items.find((item) => item.externalId === "699582");
    expect(sandals?.categorySlug).toBe("women-shoes-sandals");
    expect(sandals?.attributes?.Sizes).toContain("36");
  });

  it("rejects a record priced in another currency instead of converting it", () => {
    expect(
      parseAiviHits(
        { nbHits: 1, hits: [{ name: "Dubai only", url: "https://en-kw.aivi.com/x.html", sku: "X-1", objectID: "1", price: [{ AED: { default: 100 } }] }] },
        options,
      ),
    ).toHaveLength(0);
  });

  it("skips a record without a title, URL or price", () => {
    expect(parseAiviHits({ hits: [{ name: "No URL", sku: "A", price: [{ KWD: { default: 1 } }] }] }, options)).toHaveLength(0);
    expect(parseAiviHits({ hits: [{ name: "No price", url: "https://en-kw.aivi.com/p.html", sku: "B" }] }, options)).toHaveLength(0);
    expect(parseAiviHits(null, options)).toHaveLength(0);
  });

  it("reads a record whose price is one object instead of the per-country array", () => {
    const items = parseAiviHits(fixture("price-object.json"), options);
    expect(items).toHaveLength(1);
    expect(items[0].externalId).toBe("691306");
    expect(items[0].title).toBe('"Jordan" Short Sleeve T-Shirt - Black');
    expect(items[0].priceKwd).toBe("159.000");
    expect(items[0].inStock).toBe(false);
    expect(items[0].imageUrls[0]).toContain("media.6media.me");
  });

  it("parses a page that mixes the array and the object price shapes", () => {
    const arrayHit = (fixture("index.json") as { hits: unknown[] }).hits[0];
    const objectHit = (fixture("price-object.json") as { hits: unknown[] }).hits[0];
    const items = parseAiviHits({ nbHits: 2, hits: [arrayHit, objectHit] }, options);
    expect(items.map((item) => item.externalId)).toEqual(["699582", "691306"]);
    expect(items[1].priceKwd).toBe("159.000");
  });

  it("reads an attribute the index publishes as an array instead of a string", () => {
    const items = parseAiviHits(fixture("material-array.json"), options);
    expect(items).toHaveLength(1);
    expect(items[0].externalId).toBe("447395");
    expect(items[0].priceKwd).toBe("24.500");
    expect(items[0].wasPriceKwd).toBe("49.000");
    expect(items[0].attributes?.Material).toBe("Leather");
    expect(items[0].attributes?.Color).toBe("Black");
  });

  it("parses a single object read for the hourly refresh", () => {
    const hit = (fixture("index.json") as { hits: unknown[] }).hits[0];
    const item = parseAiviProduct(hit, options);
    expect(item?.externalId).toBe("699582");
    expect(item?.priceKwd).toBe("10.500");
  });

  it("reads the index total for the sweep's stopping condition", () => {
    expect(aiviTotal(fixture("index.json"))).toBe(23467);
    expect(aiviTotal(null)).toBe(0);
  });
});

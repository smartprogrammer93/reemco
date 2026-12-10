import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jarirTotal, parseJarirPayload } from "@/lib/retailers/jarir-kw/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/jarir-kw/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-06T14:00:00Z"), baseUrl: "https://www.jarir.com/kw-en" };

describe("jarir kuwait parse", () => {
  it("emits one item per Constructor record with a 3-decimal KWD price and its product URL", () => {
    const items = parseJarirPayload(fixture("browse-page.json"), options);
    expect(items).toHaveLength(4);
    const phone = items[0];
    expect(phone.title).toBe("Apple iPhone 18 Pro Max, 256 GB, Burgundy, 5G, Apple A20 Pro");
    expect(phone.priceKwd).toBe("469.900");
    expect(phone.wasPriceKwd).toBe("479.900");
    expect(phone.sourceUrl).toBe("https://www.jarir.com/kw-en/apple-iphone-18-pro-max-smartphones-689861.html");
    expect(phone.inStock).toBe(true);
    // The Constructor feed publishes no availability field, so the state is
    // unknown — not a hard-coded "in stock".
    expect(phone.stockUnknown).toBe(true);
  });

  it("keeps the product photo the feed publishes", () => {
    const items = parseJarirPayload(fixture("browse-page.json"), options);
    expect(items[0].imageUrls).toEqual(["https://ak-asset.jarir.com/akeneo-prod/asset/saas/689861.jpg"]);
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the validated barcodes, MPN and model as global identities", () => {
    const items = parseJarirPayload(fixture("browse-page.json"), options);
    expect(items[0].identities).toEqual(
      expect.arrayContaining([
        { kind: "gtin", value: "4549995734645", scope: "global" },
        { kind: "gtin", value: "000026898612", scope: "global" },
        { kind: "mpn", value: "MJX742BG", scope: "global" },
        { kind: "model", value: "iPhone 18 Pro Max", scope: "global" },
        { kind: "sku", value: "689861", scope: "retailer" },
      ]),
    );
  });

  it("reports the catalog total so the sweep knows when it has every page", () => {
    expect(jarirTotal(fixture("browse-page.json"))).toBe(10000);
    expect(jarirTotal(null)).toBe(0);
  });

  it("skips records without a title, URL or price instead of inventing them", () => {
    expect(parseJarirPayload({ response: { results: [{ data: { id: "1", url: "a.html" } }] } }, options)).toHaveLength(0);
    expect(parseJarirPayload({ response: { results: [{ data: { id: "2", url: "b.html", metadata: { name: "B" } } }] } }, options)).toHaveLength(0);
    expect(parseJarirPayload(null, options)).toHaveLength(0);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseIkeaCategoryIds,
  parseIkeaListaf,
  parseIkeaProductPage,
} from "@/lib/retailers/ikea-kw/parse";
import { ikeaKuwaitSource } from "@/lib/retailers/ikea-kw/source";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/ikea-kw/fixtures", name), "utf8");
}

function json(name: string): unknown {
  return JSON.parse(fixture(name));
}

const options = { fetchedAt: new Date("2026-12-07T06:00:00Z") };

describe("ikea kuwait parse", () => {
  it("emits one item per listing record with a 3-decimal KWD price and its source URL", () => {
    const items = parseIkeaListaf(json("listaf-page.json"), options);
    expect(items).toHaveLength(2);
    const sofa = items.find((item) => item.externalId === "50489012");
    expect(sofa?.title).toBe("GLOSTAD 2-seat sofa");
    expect(sofa?.priceKwd).toBe("47.990");
    expect(sofa?.sourceUrl).toBe(
      "https://www.ikea.com/kw/en/p/glostad-2-seat-sofa-knisa-dark-grey-50489012/",
    );
    expect(sofa?.fetchedAt.toISOString()).toBe("2026-12-07T06:00:00.000Z");
  });

  it("keeps the product photo the listing publishes", () => {
    const items = parseIkeaListaf(json("listaf-page.json"), options);
    const sofa = items.find((item) => item.externalId === "50489012");
    expect(sofa?.imageUrls[0]).toBe(
      "https://www.ikea.com/kw/en/images/products/glostad-2-seat-sofa-knisa-dark-grey__1577178_pe1033002_s5.jpg",
    );
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the IKEA article number as a global model identity", () => {
    const items = parseIkeaListaf(json("listaf-page.json"), options);
    const sofa = items.find((item) => item.externalId === "50489012");
    expect(sofa?.identities).toEqual([{ kind: "model", value: "50489012", scope: "global" }]);
  });

  it("marks stock from the listing's sellable flag and availability", () => {
    const items = parseIkeaListaf(json("listaf-page.json"), options);
    expect(items.find((item) => item.externalId === "50489012")?.inStock).toBe(true);
    expect(items.find((item) => item.externalId === "50435321")?.inStock).toBe(true);
  });

  it("maps the category path and the published design attributes", () => {
    const items = parseIkeaListaf(json("listaf-page.json"), options);
    const sofa = items.find((item) => item.externalId === "50489012");
    expect(sofa?.categorySlug).toBe("two-seat-sofas");
    expect(sofa?.attributes?.Color).toBe("grey");
    expect(sofa?.attributes?.Design).toBe("Knisa dark grey");
  });

  it("reads the product page's schema.org record for the detail and refresh path", () => {
    const item = parseIkeaProductPage(fixture("product-page.html"), {
      fetchedAt: options.fetchedAt,
      sourceUrl: "https://www.ikea.com/kw/en/p/valnaes-2-seat-sofa-alhamn-dark-yellow-brown-s79615326/",
    });
    expect(item?.externalId).toBe("79615326");
    expect(item?.title).toBe("VALNÄS 2-seat sofa - Alhamn dark yellow-brown");
    expect(item?.priceKwd).toBe("259.000");
    expect(item?.sourceUrl).toBe(
      "https://www.ikea.com/kw/en/p/valnaes-2-seat-sofa-alhamn-dark-yellow-brown-s79615326/",
    );
    expect(item?.imageUrls.length).toBeGreaterThan(0);
    expect(item?.inStock).toBe(true);
    expect(item?.identities).toContainEqual({ kind: "mpn", value: "796.153.26", scope: "global" });
    expect(item?.identities).toContainEqual({ kind: "model", value: "79615326", scope: "global" });
  });

  it("reads only the category ids from the storefront's category sitemap", () => {
    const xml =
      '<?xml version="1.0"?><urlset><url><loc>https://www.ikea.com/kw/en/cat/two-seat-sofas-10668/</loc></url><url><loc>https://www.ikea.com/kw/en/cat/sofas-fu003/</loc></url><url><loc>https://www.ikea.com/kw/en/cat/products-products/</loc></url></urlset>';
    expect(parseIkeaCategoryIds(xml)).toEqual(["10668", "fu003"]);
  });

  it("skips a record without an id, title, URL or KWD price instead of inventing one", () => {
    const missing = {
      results: [
        {
          items: [
            { product: { id: "1", name: "No URL", salesPrice: { currencyCode: "KWD", numeral: 1 } } },
            { product: { id: "2", name: "No price", pipUrl: "https://x.test/p/2" } },
            { product: { id: "3", name: "Wrong currency", pipUrl: "https://x.test/p/3", salesPrice: { currencyCode: "SAR", numeral: 1 } } },
          ],
        },
      ],
    };
    expect(parseIkeaListaf(missing, options)).toHaveLength(0);
    expect(parseIkeaListaf(null, options)).toHaveLength(0);
  });

  it("declares IKEA's published delivery, payment and warranty policy", () => {
    expect(ikeaKuwaitSource.policy.deliveryFeeKwd).toBe("1.000");
    expect(ikeaKuwaitSource.policy.paymentMethods).toContain("card");
    expect(ikeaKuwaitSource.policy.warrantyType).toBe("official");
  });
});

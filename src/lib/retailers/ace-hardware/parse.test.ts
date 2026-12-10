import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aceLastPage,
  aceToken,
  parseAceCategories,
  parseAceFilter,
  parseAceProductPage,
} from "@/lib/retailers/ace-hardware/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/ace-hardware/fixtures", name), "utf8");
}

function json(name: string): unknown {
  return JSON.parse(fixture(name));
}

const options = { fetchedAt: new Date("2026-12-07T06:00:00Z"), categorySlug: "Decor-Items-u1YJo" };

describe("ace hardware parse", () => {
  it("emits one item per product card with a 3-decimal KWD price and its source URL", () => {
    const items = parseAceFilter(json("filter-page.json"), options);
    expect(items).toHaveLength(2);
    const birds = items.find((item) => item.externalId === "62898");
    expect(birds?.title).toBe("Atmosphera 2-Piece Ceramic Winter Light Birds, White");
    expect(birds?.priceKwd).toBe("1.950");
    expect(birds?.sourceUrl).toBe(
      "https://www.acekuwait.com/product/set-of-2-ceramic-winter-light-birds-lbhtq",
    );
    expect(birds?.fetchedAt.toISOString()).toBe("2026-12-07T06:00:00.000Z");
  });

  it("keeps the product photo the filter publishes", () => {
    const items = parseAceFilter(json("filter-page.json"), options);
    const birds = items.find((item) => item.externalId === "62898");
    expect(birds?.imageUrls[0]).toBe("https://acekuwait.com/products/195038JJA.jpg");
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the store product id as a retailer-scoped identifier", () => {
    const items = parseAceFilter(json("filter-page.json"), options);
    const birds = items.find((item) => item.externalId === "62898");
    expect(birds?.identities).toEqual([{ kind: "sku", value: "62898", scope: "retailer" }]);
  });

  it("marks stock from the card's add-to-cart action", () => {
    const items = parseAceFilter(json("filter-page.json"), options);
    expect(items.find((item) => item.externalId === "62898")?.inStock).toBe(true);
    expect(items.find((item) => item.externalId === "56383")?.inStock).toBe(true);
    // The card stated the state, so neither is unknown.
    expect(items.every((item) => item.stockUnknown !== true)).toBe(true);
  });

  it("reads the card's own out-of-stock block, and records a silent card as unknown", () => {
    const card = (id: string, extra: string) => `
      <div class="product_card col">
        <input type="checkbox" value="${id}" id="check${id}">
        <a href="https://www.acekuwait.com/product/item-${id}">
          <img srcset="https://acekuwait.com/products/${id}.jpg" alt="Item ${id}">
        </a>
        <div class="recitem-title">Item ${id}</div>
        <div class="price">2.500KD</div>
        ${extra}
      </div>`;
    const items = parseAceFilter(
      {
        status: "success",
        total: 3,
        last_page: 1,
        products:
          card("90001", `<div class="out-stock"><p class="m-0">Item Is out of stock.</p></div>`) +
          card("90002", `<a href="javascript:void(0);" class="g-u-btn" data-product-id="90002">Add to cart</a>`) +
          card("90003", ""),
      },
      options,
    );
    expect(items.find((item) => item.externalId === "90001")?.inStock).toBe(false);
    expect(items.find((item) => item.externalId === "90002")?.inStock).toBe(true);
    expect(items.find((item) => item.externalId === "90003")?.stockUnknown).toBe(true);
  });

  it("reads the filter page count and the category slug", () => {
    expect(aceLastPage(json("filter-page.json"))).toBe(1);
    const items = parseAceFilter(json("filter-page.json"), options);
    expect(items[0]?.categorySlug).toBe("Decor-Items-u1YJo");
  });

  it("reads the product page's price, brand, stock and delivery facts", () => {
    const item = parseAceProductPage(fixture("product-page.html"), {
      fetchedAt: options.fetchedAt,
      externalId: "62898",
      sourceUrl: "https://www.acekuwait.com/product/set-of-2-ceramic-winter-light-birds-lbhtq",
    });
    expect(item?.externalId).toBe("62898");
    expect(item?.title).toBe("Set Of 2 Ceramic Winter Light Birds");
    expect(item?.priceKwd).toBe("1.950");
    expect(item?.brand).toBe("ATMOSPHERA");
    expect(item?.imageUrls[0]).toBe("https://acekuwait.com/products/195038JJA.jpg");
    expect(item?.inStock).toBe(false);
    expect(item?.deliveryFeeKwd).toBe("0.000");
    expect(item?.warrantyType).toBe("unknown");
  });

  it("records a product page with no add-to-cart control as unknown stock", () => {
    const html = `<html><head><meta property="og:title" content="No Control Item"/><meta property="og:price:amount" content="4.250 KD"/></head><body></body></html>`;
    const item = parseAceProductPage(html, {
      fetchedAt: options.fetchedAt,
      externalId: "90004",
      sourceUrl: "https://www.acekuwait.com/product/no-control-item",
    });
    expect(item?.stockUnknown).toBe(true);
    expect(item?.inStock).toBe(true);
  });

  it("reads the category slugs and CSRF token from the storefront", () => {
    const html = `<html><head><meta name="csrf-token" content="abc123"/></head><body><a href="https://www.acekuwait.com/category/Air-Fryers-3VKyT">Air Fryers</a><a href="https://www.acekuwait.com/category/Decor-Items-u1YJo">Decor</a><a href="https://www.acekuwait.com/category/Air-Fryers-3VKyT">Again</a></body></html>`;
    expect(parseAceCategories(html)).toEqual(["Air-Fryers-3VKyT", "Decor-Items-u1YJo"]);
    expect(aceToken(html)).toBe("abc123");
  });

  it("skips a card without an id, URL, title or price instead of inventing one", () => {
    expect(parseAceFilter({ products: "" }, options)).toHaveLength(0);
    expect(parseAceFilter(null, options)).toHaveLength(0);
    const card = `<div class="product_card col"><input value="1"/><a href="https://www.acekuwait.com/product/x"><img alt="X"/></a><div class="recitem-title">X</div></div>`;
    expect(parseAceFilter({ products: card }, options)).toHaveLength(0);
  });
});

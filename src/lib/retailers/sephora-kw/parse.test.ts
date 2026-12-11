import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseSephoraProductPage,
  sephoraCategorySlug,
  sephoraImageUrl,
  sephoraSku,
} from "@/lib/retailers/sephora-kw/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/sephora-kw/fixtures", name), "utf8");
}

const fetchedAt = new Date("2026-12-08T23:50:00Z");

describe("Sephora Kuwait parse", () => {
  it("reads the product's KWD price, availability, brand, photo and department", () => {
    const sourceUrl = "https://www.sephora.me/kw-en/p/honey-gloss-ceramide-therapy-hair-mask/P10061523";
    const item = parseSephoraProductPage(fixture("product.html"), sourceUrl, fetchedAt);
    expect(item).not.toBeNull();
    expect(item?.title).toBe("Honey Gloss Ceramide Therapy Hair Mask");
    expect(item?.priceKwd).toBe("8.000");
    expect(item?.brand).toBe("Gisou");
    expect(item?.inStock).toBe(true);
    expect(item?.stockUnknown).toBeUndefined();
    expect(item?.sourceUrl).toBe(sourceUrl);
    expect(item?.imageUrls[0]).toContain("img-product.sephora.me/dw/image/v2/BKWK_PRD");
    expect(item?.categorySlug).toBe("hair-mask");
    expect(item?.fetchedAt.toISOString()).toBe("2026-12-08T23:50:00.000Z");
  });

  it("records the store's own product id as a retailer-scoped identity", () => {
    const sourceUrl = "https://www.sephora.me/kw-en/p/honey-gloss-ceramide-therapy-hair-mask/P10061523";
    const item = parseSephoraProductPage(fixture("product.html"), sourceUrl, fetchedAt);
    expect(item?.externalId).toBe("P10061523");
    expect(item?.identities).toContainEqual({ kind: "sku", value: "P10061523", scope: "retailer" });
    expect(sephoraSku(sourceUrl)).toBe("P10061523");
  });

  it("reads a second product with a decimal KWD price and a different department", () => {
    const sourceUrl = "https://www.sephora.me/kw-en/p/dyson-airwrap-i-d-multi-styler-in-red-velvet-gold/P10061672";
    const item = parseSephoraProductPage(fixture("product-dyson.html"), sourceUrl, fetchedAt);
    expect(item?.title).toBe("Dyson Airwrap i.d. Multi-Styler in Red Velvet/Gold");
    expect(item?.priceKwd).toBe("193.250");
    expect(item?.brand).toBe("Dyson");
    expect(item?.categorySlug).toBe("straightener-curler");
    expect(item?.imageUrls.length).toBeGreaterThan(0);
  });

  it("moves a static-CDN photo to the image-service host that renders it", () => {
    const path =
      "/on/demandware.static/-/Sites-masterCatalog_Sephora/default/dwb463a05b/images/hi-res-AE/SKU/SKU_7867/781312_swatch.jpeg?sw=1248&sh=1248&sm=fit&q=85";
    expect(sephoraImageUrl(`https://bkwk-prd.my.commercecloud.salesforce.com${path}`)).toBe(
      `https://img-product.sephora.me/dw/image/v2/BKWK_PRD${path}`,
    );
    // An already-rewritten URL is left alone.
    expect(sephoraImageUrl(`https://img-product.sephora.me/dw/image/v2/BKWK_PRD${path}`)).toBe(
      `https://img-product.sephora.me/dw/image/v2/BKWK_PRD${path}`,
    );
  });

  it("records a product with no availability as unknown, not in stock", () => {
    const html = fixture("product.html").replace(/"availability"\s*:\s*"[^"]*"/, '"availability":""');
    const item = parseSephoraProductPage(html, "https://www.sephora.me/kw-en/p/honey-gloss/P10061523", fetchedAt);
    expect(item?.stockUnknown).toBe(true);
    expect(item?.inStock).toBe(true);
  });

  it("returns null when the page has no Product record or no KWD price", () => {
    expect(parseSephoraProductPage("<html></html>", "https://www.sephora.me/kw-en/p/x/P1", fetchedAt)).toBeNull();
    const noPrice = `<script type="application/ld+json">{"@type":"Product","name":"X","offers":{"priceCurrency":"KWD","price":0}}</script>`;
    expect(parseSephoraProductPage(noPrice, "https://www.sephora.me/kw-en/p/x/P1", fetchedAt)).toBeNull();
    const otherCurrency = `<script type="application/ld+json">{"@type":"Product","name":"X","offers":{"priceCurrency":"AED","price":10}}</script>`;
    expect(parseSephoraProductPage(otherCurrency, "https://www.sephora.me/kw-en/p/x/P1", fetchedAt)).toBeNull();
  });

  it("maps the breadcrumb's department to a catalog slug", () => {
    expect(sephoraCategorySlug([{ "@type": "BreadcrumbList", itemListElement: [{ name: "Hair" }, { name: "Hair Mask" }] }])).toBe("hair-mask");
    expect(sephoraCategorySlug([])).toBeUndefined();
  });
});

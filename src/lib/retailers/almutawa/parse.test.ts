/**
 * Al-Mutawa Pharmacies fixture parse.
 *
 * The fixtures are a real sitemap capture (trimmed to product and category
 * entries) and two real product pages (a skin cream and a medicine) from
 * www.almutawaph.com.kw (2026-12-12). The tests assert the `RawProduct`
 * contract — title, KWD 3-decimal price, source URL, image, stock, identifiers
 * and the per-item delivery estimate — plus the store-path classification a
 * medicine must get (pharmacy-health, never Other) and the accessory flag.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { departmentOf } from "@/lib/departments";
import { enrichItem } from "@/lib/enrich/rules";
import { parseAlMutawaProductPage, parseAlMutawaSitemap } from "./parse";
import { almutawaSource } from "./source";

function fixture(name: string): string {
  return readFileSync(join(__dirname, "fixtures", name), "utf8");
}

const FETCHED_AT = new Date("2026-12-12T03:00:00.000Z");

describe("Al-Mutawa sitemap and product page parse", () => {
  it("keeps only the product entries that carry an image tag", () => {
    const urls = parseAlMutawaSitemap(fixture("sitemap.xml"));
    expect(urls).toEqual([
      "https://www.almutawaph.com.kw/skin-care/shop-by-skin-concern-0/skin-dryness-0/bepanthene-cream-30gm.html",
      "https://www.almutawaph.com.kw/mom-baby/bathing-care/cetaphil-baby-gentle-wash-shampoo-300ml.html",
      "https://www.almutawaph.com.kw/catalog/product/view/id/105438",
    ]);
  });

  it("maps a product page to a 3-decimal KWD price, image, stock and the store SKU", () => {
    const item = parseAlMutawaProductPage(fixture("product-page.html"), {
      fetchedAt: FETCHED_AT,
      sourceUrl:
        "https://www.almutawaph.com.kw/skin-care/shop-by-skin-concern-0/skin-dryness-0/bepanthene-cream-30gm.html",
      categorySlug: "skin-care",
    });
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.title).toBe("Bepanthene Cream 30gm");
    expect(item.priceKwd).toBe("2.750");
    expect(item.sourceUrl).toBe(
      "https://www.almutawaph.com.kw/skin-care/shop-by-skin-concern-0/skin-dryness-0/bepanthene-cream-30gm.html",
    );
    expect(item.imageUrls[0]).toBe(
      "https://prod.aaw.com/media/catalog/product/cache/4e936ccc2b20275f262829a72392b987/p/h/pharma_catalog_product_5_4_54292.jpg",
    );
    expect(item.inStock).toBe(true);
    expect(item.fetchedAt).toEqual(FETCHED_AT);
    expect(item.identities).toEqual([{ kind: "sku", value: "54292", scope: "retailer" }]);
    expect(item.categorySlug).toBe("skin-care");
    expect(item.deliveryEta).toBe("same day");
  });

  it("never emits a product without its published image", () => {
    for (const [name, url, category] of [
      ["product-page.html", "https://www.almutawaph.com.kw/skin-care/bepanthene-cream-30gm.html", "skin-care"],
      ["medicine-page.html", "https://www.almutawaph.com.kw/medications/chlorohistol-tablet-20s.html", "medications"],
    ] as const) {
      const item = parseAlMutawaProductPage(fixture(name), { fetchedAt: FETCHED_AT, sourceUrl: url, categorySlug: category });
      expect(item?.imageUrls.length, name).toBeGreaterThan(0);
      expect(item?.imageUrls[0], name).toMatch(/^https:\/\//);
    }
  });

  it("classifies a medicine as pharmacy-health, not Other, and not an accessory", () => {
    const item = parseAlMutawaProductPage(fixture("medicine-page.html"), {
      fetchedAt: FETCHED_AT,
      sourceUrl: "https://www.almutawaph.com.kw/medications/chlorohistol-tablet-20s.html",
      categorySlug: "medications",
    });
    expect(item?.title).toBe("Chlorohistol Tablet 20'S");
    expect(item?.priceKwd).toBe("0.610");
    expect(item?.identities).toEqual([{ kind: "sku", value: "53786", scope: "retailer" }]);
    if (!item) return;
    const decision = enrichItem({
      title: item.title,
      retailerSlug: "almutawa",
      retailerName: "Al-Mutawa Pharmacies",
      sourceCategory: item.categorySlug,
    });
    expect(departmentOf(decision.category)).toBe("pharmacy-health");
    expect(decision.category).toBe("medicine");
    expect(decision.accessory).toBe(false);
  });

  it("classifies the store's own aisles into their departments", () => {
    for (const [path, department] of [
      ["vitamins-supplements", "pharmacy-health"],
      ["mom-baby", "pharmacy-health"],
      ["home-health-care", "pharmacy-health"],
      ["skin-care", "beauty-care"],
      ["personal-care", "beauty-care"],
    ] as const) {
      const decision = enrichItem({
        title: "Store aisle item",
        retailerSlug: "almutawa",
        retailerName: "Al-Mutawa Pharmacies",
        sourceCategory: path,
      });
      expect(departmentOf(decision.category), path).toBe(department);
      expect(decision.accessory, path).toBe(false);
    }
  });

  it("exposes the RetailerSource surface, the Kuwait egress and the store's policy", () => {
    expect(almutawaSource.slug).toBe("almutawa");
    expect(almutawaSource.name).toBe("Al-Mutawa Pharmacies");
    expect(almutawaSource.country).toBe("KW");
    expect(almutawaSource.currency).toBe("KWD");
    expect(almutawaSource.baseUrl).toBe("https://www.almutawaph.com.kw");
    expect(almutawaSource.sourceKind).toBe("sitemap");
    expect(almutawaSource.egress).toBe("kw");
    expect(almutawaSource.imageEgress).toBe("direct");
    expect(typeof almutawaSource.listProducts).toBe("function");
    expect(typeof almutawaSource.getProduct).toBe("function");
    expect(typeof almutawaSource.refreshOffer).toBe("function");
    expect(almutawaSource.politeness.concurrency).toBe(2);
    expect(almutawaSource.politeness.requestsPerMinute).toBe(40);
    expect(almutawaSource.politeness.minGapMs).toBe(1500);
    expect(almutawaSource.politeness.respectRobotsTxt).toBe(false);
    expect(almutawaSource.politeness.userAgent).toContain("Reemco");
    expect(almutawaSource.policy.paymentMethods).toEqual(["apple_pay", "tabby", "tamara"]);
    expect(almutawaSource.policy.warrantyType).toBe("unknown");
  });
});

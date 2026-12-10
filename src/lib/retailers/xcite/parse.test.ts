/**
 * Xcite fixture parse.
 *
 * The fixtures are real captures from 2026-12-06: one page of the storefront's
 * Algolia index (the sweep source) and one product page's Next.js data (the
 * detail source). The tests assert the catalog contract: title, KWD 3-decimal
 * price, source URL, image, stock and the model / GTIN / SKU identifiers the
 * source publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IngestContext } from "@/lib/retailers/types";
import { parseAlgoliaHits, parsePdp, parsePdpHtml, isNonKuwaitGiftCard } from "./parse";
import { xciteSource } from "./source";

const algolia = JSON.parse(readFileSync(join(__dirname, "fixtures", "algolia-page.json"), "utf8"));
const pdp = JSON.parse(readFileSync(join(__dirname, "fixtures", "pdp.json"), "utf8"));
const royalOud = JSON.parse(readFileSync(join(__dirname, "fixtures", "royal-oud-hit.json"), "utf8"));
const giftCards = JSON.parse(readFileSync(join(__dirname, "fixtures", "gift-card-hits.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Xcite index parse", () => {
  const records = parseAlgoliaHits(algolia, FETCHED_AT);
  const record = records.find((item) => item.externalId === "551146");

  it("maps the published index record", () => {
    expect(records.length).toBe(3);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Xgimi Aura 2 4K UST Laser Projector with 100” Screen – Moonlight Sand");
    expect(record.priceKwd).toBe("1099.000");
    expect(record.wasPriceKwd).toBe("1374.900");
    expect(record.sourceUrl).toBe(
      "https://www.xcite.com/xgimi-aura-2-4k-ust-laser-projector-with-100-screen-moonlight-sand/p",
    );
    expect(record.brand).toBe("XGIMI");
    expect(record.categorySlug).toBe("home-cinema");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
  });

  it("emits a real image, the model and the retailer SKU", () => {
    if (!record) return;
    expect(record.imageUrls[0]).toBe(
      "https://cdn.media.amplience.net/s/xcite/551146-SET?img404=default&w=640&qlt=75&fmt=auto",
    );
    expect(record.identities).toContainEqual({ kind: "sku", value: "551146", scope: "retailer" });
    expect(record.identities).toContainEqual({ kind: "model", value: "AURA 2 BUNDLE SCRE", scope: "global" });
  });

  it("never emits an offer without an image or a non-KWD price", () => {
    for (const row of records) {
      expect(row.imageUrls.length).toBeGreaterThan(0);
      for (const image of row.imageUrls) expect(image).toMatch(/^https:\/\//);
      expect(row.priceKwd).toMatch(/^\d+\.\d{3}$/);
    }
  });
});

describe("Xcite product page parse", () => {
  const sourceUrl = "https://www.xcite.com/apple-iphone-17-pro-max-6-9-256gb-deep-blue/p";
  const record = parsePdp(pdp, FETCHED_AT, sourceUrl);

  it("maps the product page's Next.js data", () => {
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.title).toBe('Apple iPhone 17 Pro Max 6.9" 256GB - Deep Blue');
    expect(record.priceKwd).toBe("349.900");
    expect(record.wasPriceKwd).toBe("444.900");
    expect(record.sourceUrl).toBe(sourceUrl);
    expect(record.inStock).toBe(true);
    expect(record.categorySlug).toBe("mobile-phones");
  });

  it("captures the GTIN, model, SKU and a real gallery image", () => {
    if (!record) return;
    expect(record.imageUrls[0]).toBe("https://cdn.media.amplience.net/i/xcite/666780-01");
    expect(record.identities).toContainEqual({ kind: "gtin", value: "195950637267", scope: "global" });
    expect(record.identities).toContainEqual({ kind: "model", value: "MFYA4AHA", scope: "global" });
    expect(record.identities).toContainEqual({ kind: "sku", value: "666780", scope: "retailer" });
  });

  it("reads the published delivery terms", () => {
    if (!record) return;
    expect(record.deliveryFeeKwd).toBe("0.000");
    expect(record.deliveryEta).toBe("1-2 days");
  });

  it("reads __NEXT_DATA__ out of the page HTML", () => {
    const html = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(pdp)}</script></body></html>`;
    expect(parsePdpHtml(html, FETCHED_AT, sourceUrl)?.externalId).toBe("666780");
    expect(parsePdpHtml("<html>no data</html>", FETCHED_AT, sourceUrl)).toBeNull();
  });
});

describe("Xcite legacy slug", () => {
  const [record] = parseAlgoliaHits(royalOud, FETCHED_AT);

  it("keeps the retailer's canonical URL for a renamed item", () => {
    // The Royal Oud perfume is served at the slug of the Mont Blanc Emblem
    // item it replaced; the page still publishes the Royal Oud SKU.
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toContain("Royal Oud");
    expect(record.externalId).toBe("199308");
    expect(record.sourceUrl).toBe("https://www.xcite.com/mont-blanc-emblem-100-ml/p");
    expect(record.identities).toContainEqual({ kind: "model", value: "ROYAL OUD", scope: "global" });
    expect(record.imageUrls.length).toBeGreaterThan(0);
  });

  it("refreshes an offer only when the page still carries its SKU", async () => {
    const html = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(pdp)}</script></body></html>`;
    const ctx = {
      fetch: async () => ({ ok: true, status: 200, text: async () => html }),
      now: () => FETCHED_AT,
      log: () => {},
    } as unknown as IngestContext;

    const same = await xciteSource.refreshOffer(
      { externalId: "666780", sourceUrl: "https://www.xcite.com/apple-iphone-17-pro-max-6-9-256gb-deep-blue/p" },
      ctx,
    );
    expect(same?.externalId).toBe("666780");

    const other = await xciteSource.refreshOffer(
      { externalId: "199308", sourceUrl: "https://www.xcite.com/mont-blanc-emblem-100-ml/p" },
      ctx,
    );
    expect(other).toBeNull();
  });
});

describe("Xcite Kuwait-only gift cards", () => {
  const records = parseAlgoliaHits(giftCards, FETCHED_AT);
  const ids = new Set(records.map((record) => record.externalId));

  it("drops Saudi gift cards and keeps Kuwaiti ones", () => {
    // AIRLINE 2000/5000 SAR and the Arabic 100 ريال سعودي card are redeemable
    // only in Saudi Arabia. The Adobe subscription, the SARAMONIC microphone
    // (a SAR prefix, not the currency), Sudio earbuds and the physical "Saudi
    // Cushion" stay.
    expect(ids.has("671823")).toBe(false);
    expect(ids.has("671822")).toBe(false);
    expect(ids.has("700001")).toBe(false);
    expect(ids.has("671835")).toBe(true);
    expect(ids.has("650989")).toBe(true);
    expect(ids.has("551935")).toBe(true);
    expect(ids.has("700000")).toBe(true);
    expect(records.length).toBe(4);
  });

  it("classifies the region token only when it is the currency or region", () => {
    expect(isNonKuwaitGiftCard("AIRLINE Gift Card 2000 SAR")).toBe(true);
    expect(isNonKuwaitGiftCard("SHOE EXPRESS Gift Card KSA Store 500 SAR")).toBe(true);
    expect(isNonKuwaitGiftCard("Microsoft Windows 10 Home: ESD (Indirect) - KSA")).toBe(true);
    expect(isNonKuwaitGiftCard("بطاقة هدايا 100 ريال سعودي")).toBe(true);
    expect(isNonKuwaitGiftCard("Saudi Gift Card 100")).toBe(true);
    expect(isNonKuwaitGiftCard("Saudi Cushion Multicolor 50X50 cm", "cushions-and-throws")).toBe(false);
    expect(isNonKuwaitGiftCard("Saramonic SmartMic Di Mini Microphone")).toBe(false);
    expect(isNonKuwaitGiftCard("Adobe Acrobat Standard 1 Year Subscription", "digital-gift-cards")).toBe(false);
    expect(isNonKuwaitGiftCard("Apple iPhone 17 Pro Max 256GB - Deep Blue")).toBe(false);
  });

  it("keeps the real photo and KWD price of every surviving record", () => {
    for (const record of records) {
      expect(record.imageUrls.length).toBeGreaterThan(0);
      expect(record.priceKwd).toMatch(/^\d+\.\d{3}$/);
    }
  });

  it("drops the same card from a product-page refresh", () => {
    const payload = {
      props: {
        pageProps: {
          meta: {
            productCategory: { name: "Digital Gift Cards" },
            product: {
              name: "JARIR E Gift Card 500 SAR",
              sku: "700002",
              modelNumber: "GC-500",
              media: [{ type: "image", src: "//cdn.media.amplience.net/i/xcite/700002-01" }],
              price: { currency: "KWD", value: 43.7 },
              status: "InStock",
            },
          },
        },
      },
    };
    expect(parsePdp(payload, FETCHED_AT, "https://www.xcite.com/jarir-e-gift-card-500-sar/p")).toBeNull();
  });
});

describe("Xcite RetailerSource surface", () => {
  it("declares the Kuwait contract and a polite sweep", () => {
    expect(xciteSource.slug).toBe("xcite");
    expect(xciteSource.name).toBe("Xcite");
    expect(xciteSource.country).toBe("KW");
    expect(xciteSource.currency).toBe("KWD");
    expect(xciteSource.baseUrl).toBe("https://www.xcite.com");
    expect(xciteSource.sourceKind).toBe("search_api");
    expect(typeof xciteSource.listProducts).toBe("function");
    expect(typeof xciteSource.getProduct).toBe("function");
    expect(typeof xciteSource.refreshOffer).toBe("function");
    expect(xciteSource.politeness.respectRobotsTxt).toBe(false);
    expect(xciteSource.politeness.concurrency).toBe(1);
    expect(xciteSource.politeness.minGapMs).toBeGreaterThanOrEqual(2000);
  });
});

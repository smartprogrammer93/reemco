/**
 * REEA-1335 — pins the share-preview copy contract (AC-1/AC-2/AC-3/AC-4/AC-6).
 *
 * Pure builder: no live fan-out, no request context. The fixtures are stamped
 * live observations (the same shape the PDP/shelf paints), so the assertions
 * describe what the served head must say for a given painted offer set.
 */
import { describe, expect, it } from "vitest";
import {
  buildBrandShareCard,
  buildOrganizationJsonLd,
  buildShareCard,
  buildWebsiteJsonLd,
  shareCardMetadata,
} from "@/lib/social-card";
import type { PriceOffer } from "@/types/product";

const ORIGIN = "https://ns539626.ip-144-217-72.net";
const NOW = Date.parse("2026-11-29T00:00:00.000Z");
const CHECKED_AT = new Date(NOW - 4 * 60 * 1000).toISOString();

function offer(
  merchant: string,
  price: number,
  collectedAt = CHECKED_AT,
): PriceOffer {
  return {
    merchant,
    price,
    currency: "KWD",
    url: `https://${merchant.toLowerCase()}.com/p/1`,
    inStock: true,
    collectedAt,
    collectedAtEpochMs: Date.parse(collectedAt),
  };
}

const OFFERS = [
  offer("Wibi", 314.9),
  offer("Yousifi", 317.9),
  offer("Eureka", 331.9),
];

describe("product share card (AC-1/AC-3/AC-4)", () => {
  it("asserts the same best effective price the PDP hero would lead with", () => {
    const card = buildShareCard({
      surface: "product",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/apple-iphone17-pro-256gb`,
      name: "Apple iPhone 17 Pro 256Gb",
      offers: OFFERS,
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.hasPrice).toBe(true);
    expect(card.bestPrice?.value).toBeCloseTo(314.9, 2);
    expect(card.title).toBe("Apple iPhone 17 Pro 256Gb — KD 314.900 · Reemco");
    expect(card.description).toContain("3 stores compared in Kuwait");
    expect(card.description).toContain("Checked 4m ago");
    expect(card.description).toContain("prices from KD 314.900 to KD 331.90");
    expect(card.ogType).toBe("product");
    expect(card.ogLocale).toBe("en_KW");
    // The card URL carries the asserted state so image and tags cannot diverge.
    expect(card.imageUrl).toContain(`${ORIGIN}/api/og?`);
    expect(card.imageUrl).toContain("lang=en");
    expect(card.imageUrl).toContain("s=product");
    expect(card.imageUrl).toContain("price=314.9");
    expect(card.imageUrl).toContain("n=3");
  });

  it("renders Arabic with the amount in an LTR isolate followed by د.ك (AC-6)", () => {
    const card = buildShareCard({
      surface: "product",
      locale: "ar",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/apple-iphone17-pro-256gb`,
      name: "آيفون 17 برو 256 جيجابايت",
      offers: OFFERS,
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.ogLocale).toBe("ar_KW");
    expect(card.title).toContain("\u2066314.900\u2069 د.ك");
    expect(card.title.endsWith("ريمكو")).toBe(true);
    expect(card.description).toContain("3 متاجر في الكويت");
    expect(card.description).toContain("حُدِّث قبل 4 دقائق");
    expect(card.imageUrl).toContain("lang=ar");
  });

  it("asserts no amount on a pending/empty shelf (AC-3/AC-4)", () => {
    const card = buildShareCard({
      surface: "product",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/keychron-v3-max`,
      name: "Keychron V3 Max",
      offers: [],
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.hasPrice).toBe(false);
    expect(card.title).toBe("Keychron V3 Max · Reemco");
    expect(card.title).not.toContain("KD");
    expect(card.description).toBe("Prices checked at each store");
    expect(card.imageUrl).not.toContain("price=");
  });

  it("does not advertise an unstamped catalog seed as a price", () => {
    const card = buildShareCard({
      surface: "product",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/iphone-17-pro`,
      name: "Apple iPhone 17 Pro",
      offers: [{ ...offer("Xcite", 349), collectedAt: undefined, collectedAtEpochMs: undefined }],
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.hasPrice).toBe(false);
    expect(card.description).toBe("Prices checked at each store");
  });

  it("keeps the cross-market rows out of the asserted local price", () => {
    const card = buildShareCard({
      surface: "product",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/x`,
      name: "Sony WH-1000XM6",
      offers: [
        offer("Amazon.eg", 9999),
        { ...offer("Amazon.eg", 9999), currency: "EGP" },
        offer("Xcite", 129.9),
      ],
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.bestPrice?.value).toBeCloseTo(129.9, 2);
    expect(card.title).toContain("KD 129.90");
  });

  it("keeps a foreign-only product in its own currency, never a bare KD label", () => {
    const egp: PriceOffer = {
      merchant: "Amazon.eg",
      price: 3668.92,
      currency: "EGP",
      url: "https://amazon.eg/p/1",
      inStock: true,
      collectedAt: CHECKED_AT,
      collectedAtEpochMs: Date.parse(CHECKED_AT),
    };
    const card = buildShareCard({
      surface: "product",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/keychron-v3-max`,
      name: "Keychron V3 Max",
      offers: [egp],
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.hasPrice).toBe(true);
    expect(card.title).toBe("Keychron V3 Max — EGP 3,668.92 · Reemco");
    expect(card.title).not.toContain("KD 3,668.92");
    expect(card.description).toBe("1 store compared in Kuwait · Checked 4m ago");
    expect(card.imageUrl).toContain("cur=EGP");
  });
});

describe("home/category share card (AC-2)", () => {
  it("home is og:type=website, branded title, and carries the live claim", () => {
    const card = buildShareCard({
      surface: "home",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: ORIGIN,
      name: "Reemco Price Compare",
      offers: OFFERS,
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.ogType).toBe("website");
    expect(card.title).toBe("Reemco — compare prices across Kuwait stores");
    expect(card.hasPrice).toBe(true);
    expect(card.description).toContain("3 stores compared in Kuwait");
  });

  it("category asserts the shelf's best price with the category name", () => {
    const card = buildShareCard({
      surface: "category",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/c/laptops`,
      name: "Laptops",
      offers: OFFERS,
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    expect(card.ogType).toBe("website");
    expect(card.title).toBe("Laptops — KD 314.900 · Reemco");
    expect(card.imageUrl).toContain("s=category");
  });
});

describe("metadata mapping (AC-1/AC-6)", () => {
  it("emits the full og/twitter set with the canonical URL and no seed", () => {
    const card = buildShareCard({
      surface: "product",
      locale: "en",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/apple-iphone17-pro-256gb`,
      name: "Apple iPhone 17 Pro 256Gb",
      offers: OFFERS,
      scope: "KW",
      nowMs: NOW,
      requireStamp: true,
    });
    const meta = shareCardMetadata(card);
    const og = meta.openGraph as Record<string, unknown>;
    const tw = meta.twitter as Record<string, unknown>;
    // Next rejects og:type=product in the metadata API; the PDP emits it as a
    // hoisted meta tag from the page body (verified on the served head).
    expect(og.type).toBeUndefined();
    expect(og.url).toBe(`${ORIGIN}/product/apple-iphone17-pro-256gb`);
    expect(og.siteName).toBe("Reemco");
    expect(og.locale).toBe("en_KW");
    expect(Array.isArray(og.images)).toBe(true);
    expect(tw.card).toBe("summary_large_image");
    expect(tw.title).toBe(og.title);
    expect(tw.description).toBe(og.description);
  });
});

describe("branded share cards for browse surfaces", () => {
  const surfaces = ["home", "department", "category", "store"] as const;

  for (const surface of surfaces) {
    it(`${surface}: carries the page title, its own description and a branded image`, () => {
      const card = buildBrandShareCard({
        surface,
        locale: "en",
        origin: ORIGIN,
        canonicalUrl: `${ORIGIN}/${surface === "home" ? "" : surface}`,
        name: "Electronics",
        description: "Compare electronics prices from Kuwait stores.",
        line: "2,866 products",
      });
      expect(card.title).toBe("Electronics");
      expect(card.description).toBe("Compare electronics prices from Kuwait stores.");
      expect(card.imageUrl).toContain("/api/og?");
      expect(card.imageUrl).toContain("s=" + surface);
      expect(card.imageUrl).toContain("name=Electronics");
      expect(card.imageUrl).toContain("line=2%2C866+products");
      // No "live" claim, no amount: this is a browse surface, not a product.
      expect(card.hasPrice).toBe(false);
      expect(card.description.toLowerCase()).not.toContain("live");
      const meta = shareCardMetadata(card);
      expect(meta.openGraph.type).toBe("website");
      expect(meta.openGraph.title).toBe("Electronics");
      expect((meta.openGraph.images as { url: string }[])[0].url).toBe(card.imageUrl);
    });
  }

  it("AR keeps the Arabic page name and the ar_KW locale", () => {
    const card = buildBrandShareCard({
      surface: "department",
      locale: "ar",
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/ar/d/electronics`,
      name: "الإلكترونيات",
      description: "قارن أسعار الإلكترونيات من متاجر الكويت.",
      line: "2,866 منتجًا",
    });
    expect(card.title).toBe("الإلكترونيات");
    expect(card.ogLocale).toBe("ar_KW");
    expect(card.imageUrl).toContain("lang=ar");
    expect(card.imageUrl).toContain("s=department");
  });
});

describe("home JSON-LD (AC-7)", () => {
  it("Organization carries name, url and a logo image", () => {
    const org = buildOrganizationJsonLd(ORIGIN) as Record<string, unknown>;
    expect(org["@type"]).toBe("Organization");
    expect(org.name).toBe("Reemco");
    expect(org.url).toBe(ORIGIN);
    expect((org.logo as Record<string, unknown>).url).toBe(`${ORIGIN}/og/reemco-mark.png`);
  });

  it("WebSite targets the live /results?q= SearchAction", () => {
    const site = buildWebsiteJsonLd(ORIGIN) as Record<string, unknown>;
    expect(site["@type"]).toBe("WebSite");
    const action = site.potentialAction as Record<string, unknown>;
    expect(action["@type"]).toBe("SearchAction");
    expect((action.target as Record<string, unknown>).urlTemplate).toBe(
      `${ORIGIN}/results?q={search_term_string}`,
    );
    expect(action["query-input"]).toBe("required name=search_term_string");
  });
});

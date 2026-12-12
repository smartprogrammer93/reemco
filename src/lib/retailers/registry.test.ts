/**
 * The retailer registry is what the scheduler reads: a retailer that is not in
 * `RETAILER_SOURCES` is never enqueued, so this is the proof that the daily
 * sweep and hourly refresh reach every registered Kuwait ingester.
 *
 * Wave 1 covers the six Shopify storefronts, the six structured sources
 * (Alpha Store, Jarir Kuwait, Sultan Center, Lulu, Next Store, Nest) and the
 * three electronics catalogs (Xcite, Eureka, Best Al-Yousifi). Wave 2a adds
 * Taw9eel, IKEA Kuwait, Home Centre, Ubuy Kuwait and ACE Hardware. Wave 2b
 * adds noon Kuwait, AIVI and Ooredoo; Ubuy is disabled as a cross-border store.
 * Wave 3 adds Boutiqaat, Bath & Body Works Kuwait and Chicbom; the rest of the
 * wave is documented in docs/retailers.md as blocked or cross-border.
 */
import { describe, expect, it } from "vitest";
import { PAYMENT_METHODS } from "./policies";
import { RETAILER_SOURCES, registeredSources, sourceFor } from "./registry";

const SHOPIFY = ["astore", "blink", "quadra", "switch", "wibi", "zayoom"];
const ELECTRONICS = ["best", "eureka", "xcite"];
const STRUCTURED = ["alpha-store", "jarir-kw", "lulu", "nest", "next-store", "sultan-center"];
const WAVE_2A = ["ace-hardware", "home-centre", "ikea-kw", "taw9eel", "ubuy-kw"];
const WAVE_2B = ["aivi", "noon-kw", "ooredoo"];
const WAVE_3 = ["bath-body-works", "boutiqaat", "chicbom"];
const R3_3 = ["sephora-kw", "stc-kw", "zain-kw"];
const PHARMACY = ["almutawa", "boots", "metro-pharmacy", "oscar", "pharmazone", "spirit", "yiaco-medshop"];
const SLUGS = [...SHOPIFY, ...ELECTRONICS, ...STRUCTURED, ...WAVE_2A, ...WAVE_2B, ...WAVE_3, ...R3_3, ...PHARMACY].sort();
const DISABLED = ["ubuy-kw"];

describe("Kuwait retailer registry", () => {
  it("registers the 36 Kuwait retailers", () => {
    expect(Object.keys(RETAILER_SOURCES).sort()).toEqual(SLUGS);
    expect(registeredSources()).toHaveLength(SLUGS.length);
  });

  it("declares each retailer as a KWD Kuwait source with the shared contract", () => {
    for (const slug of SLUGS) {
      const source = sourceFor(slug);
      expect(source, `${slug} is registered`).not.toBeNull();
      expect(source?.country).toBe("KW");
      expect(source?.currency).toBe("KWD");
      expect(source?.baseUrl).toMatch(/^https:\/\//);
      // robots.txt is not binding since 2026-12-09; rate limits and backoff are.
      expect(source?.politeness.respectRobotsTxt).toBe(false);
      expect(source?.politeness.concurrency).toBeGreaterThanOrEqual(1);
      expect(source?.politeness.minGapMs).toBeGreaterThanOrEqual(50);
      expect(typeof source?.listProducts).toBe("function");
      expect(typeof source?.getProduct).toBe("function");
      expect(typeof source?.refreshOffer).toBe("function");
    }
  });

  it("reads the electronics catalogs from their structured sources", () => {
    expect(sourceFor("xcite")?.sourceKind).toBe("search_api");
    expect(sourceFor("eureka")?.sourceKind).toBe("search_api");
    expect(sourceFor("best")?.sourceKind).toBe("platform_api");
    for (const slug of SHOPIFY) expect(sourceFor(slug)?.sourceKind).toBe("shopify_json");
  });

  it("declares the structured Wave-1 sources with the expected source kinds", () => {
    expect(sourceFor("jarir-kw")?.sourceKind).toBe("search_api");
    expect(sourceFor("sultan-center")?.sourceKind).toBe("platform_api");
    expect(sourceFor("alpha-store")?.sourceKind).toBe("platform_api");
    expect(sourceFor("nest")?.sourceKind).toBe("shopify_json");
    expect(sourceFor("lulu")?.sourceKind).toBe("platform_api");
    expect(sourceFor("next-store")?.sourceKind).toBe("headless");
  });

  it("admits Next Store now that the Kuwait egress serves it, and keeps Ubuy disabled as cross-border", () => {
    for (const slug of DISABLED) expect(sourceFor(slug)?.enabled).toBe(false);
    for (const slug of SLUGS.filter((slug) => !DISABLED.includes(slug))) {
      expect(sourceFor(slug)?.enabled ?? true, `${slug} stays enabled`).toBe(true);
    }
  });

  it("declares the Wave 2a sources with the expected source kinds", () => {
    expect(sourceFor("taw9eel")?.sourceKind).toBe("search_api");
    expect(sourceFor("ikea-kw")?.sourceKind).toBe("search_api");
    expect(sourceFor("home-centre")?.sourceKind).toBe("sitemap");
    expect(sourceFor("ubuy-kw")?.sourceKind).toBe("search_api");
    expect(sourceFor("ace-hardware")?.sourceKind).toBe("platform_api");
  });

  it("declares the R3.3 stores with the expected source kinds and egress", () => {
    expect(sourceFor("stc-kw")?.sourceKind).toBe("platform_api");
    expect(sourceFor("zain-kw")?.sourceKind).toBe("sitemap");
    expect(sourceFor("sephora-kw")?.sourceKind).toBe("sitemap");
    expect(sourceFor("sephora-kw")?.egress).toBe("kw");
    expect(sourceFor("stc-kw")?.egress).toBeUndefined();
    // The box cannot reach the Zain origin (connect timeout); the Kuwait
    // egress reads it, so the store is opted in like Sephora.
    expect(sourceFor("zain-kw")?.egress).toBe("kw");
    expect(sourceFor("stc-kw")?.needsImageClearance).toBe(true);
    // Sephora's photos are fetched from the image-service host through the
    // adapter's own URL move, not a clearance cookie.
    expect(sourceFor("sephora-kw")?.imageUrlRewrite).toBeTypeOf("function");
  });

  it("declares the Wave 2b sources with the expected source kinds", () => {
    expect(sourceFor("noon-kw")?.sourceKind).toBe("headless");
    expect(sourceFor("aivi")?.sourceKind).toBe("search_api");
    expect(sourceFor("ooredoo")?.sourceKind).toBe("sitemap");
  });

  it("declares the pharmacy sources with the expected source kinds and egress", () => {
    expect(sourceFor("oscar")?.sourceKind).toBe("shopify_json");
    expect(sourceFor("oscar")?.egress).toBeUndefined();
    expect(sourceFor("almutawa")?.sourceKind).toBe("sitemap");
    // The storefront's edge answers the box's address with "Human Verification".
    expect(sourceFor("almutawa")?.egress).toBe("kw");
    expect(sourceFor("almutawa")?.imageEgress).toBe("direct");
    expect(sourceFor("yiaco-medshop")?.sourceKind).toBe("platform_api");
    expect(sourceFor("yiaco-medshop")?.egress).toBeUndefined();
    // Boots and Spirit answer the box directly; their hosts are reachable
    // without the Kuwait egress.
    expect(sourceFor("boots")?.sourceKind).toBe("search_api");
    expect(sourceFor("boots")?.egress).toBeUndefined();
    expect(sourceFor("spirit")?.sourceKind).toBe("platform_api");
    expect(sourceFor("spirit")?.egress).toBeUndefined();
    // Pharmazone answers the box directly; Metro is an OpenCart tree crawl.
    expect(sourceFor("pharmazone")?.sourceKind).toBe("shopify_json");
    expect(sourceFor("pharmazone")?.egress).toBeUndefined();
    expect(sourceFor("metro-pharmacy")?.sourceKind).toBe("sitemap");
    expect(sourceFor("metro-pharmacy")?.egress).toBeUndefined();
  });

  it("returns null for a store that is not registered", () => {
    expect(sourceFor("carrefour")).toBeNull();
  });

  it("makes every registered retailer's offer CTA a logged click-out", async () => {
    // A retailer missing from the click-out allowlist renders a direct link and
    // its clicks are never logged, so the registry and the allowlist must agree.
    const { KNOWN_RETAILERS, hostAllowedFor } = await import("@/lib/go");
    for (const source of registeredSources()) {
      expect(KNOWN_RETAILERS, `${source.slug} is click-out trackable`).toContain(source.name);
      expect(hostAllowedFor(source.name, new URL(source.baseUrl).hostname), source.slug).toBe(true);
    }
  });

  it("declares a store-wide commercial policy on every Wave-1 retailer", () => {
    for (const slug of SLUGS) {
      const source = sourceFor(slug);
      expect(source, `${slug} is registered`).not.toBeNull();
      const policy = source?.policy;
      expect(policy, `${slug} declares a policy object`).toBeTypeOf("object");
      if (policy?.deliveryFeeKwd !== undefined) {
        expect(policy.deliveryFeeKwd, `${slug} fee is 3-decimal KWD`).toMatch(/^\d+\.\d{3}$/);
      }
      if (policy?.deliveryEta !== undefined) {
        expect(policy.deliveryEta.trim(), `${slug} ETA is not empty`).not.toBe("");
      }
      for (const method of policy?.paymentMethods ?? []) {
        expect(PAYMENT_METHODS, `${slug} payment method ${method} is known`).toContain(method);
      }
      if (policy?.warrantyType !== undefined) {
        expect(["official", "international", "grey_import", "unknown"]).toContain(policy.warrantyType);
      }
    }
  });
});

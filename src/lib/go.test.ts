import { describe, expect, it } from "vitest";
import {
  applyAffiliate,
  decodeGoToken,
  goHrefForOffer,
  hostAllowedFor,
  KNOWN_RETAILERS,
} from "@/lib/go";

describe("click-out token codec (Recovery Plan §5.4)", () => {
  it("round-trips a known retailer offer and normalizes the URL", () => {
    const href = goHrefForOffer("Xcite", "https://www.xcite.com/airpods-pro-2/p");
    expect(href).toMatch(/^\/go\/[A-Za-z0-9_-]+$/);
    expect(decodeGoToken(href!.slice("/go/".length))).toEqual({
      retailer: "Xcite",
      url: "https://www.xcite.com/airpods-pro-2/p",
    });
  });

  it("accepts a retailer subdomain but rejects another retailer's host", () => {
    expect(hostAllowedFor("Xcite", "www.xcite.com")).toBe(true);
    expect(hostAllowedFor("Xcite", "cdn.xcite.com")).toBe(true);
    expect(hostAllowedFor("Xcite", "eureka.com.kw")).toBe(false);
    // The host allowlist is per merchant: the same URL is valid for Eureka.
    expect(goHrefForOffer("Xcite", "https://www.eureka.com.kw/p/1")).toBeNull();
    expect(goHrefForOffer("Eureka", "https://www.eureka.com.kw/p/1")).not.toBeNull();
  });

  it("does not wrap an offer whose merchant or host is unknown", () => {
    expect(goHrefForOffer("Berry Electronics", "https://www.bing.com/search?q=x")).toBeNull();
    expect(goHrefForOffer("Xcite", "https://www.bing.com/search?q=x")).toBeNull();
    expect(goHrefForOffer("Xcite", "")).toBeNull();
  });

  it("rejects unsafe URLs at encode time", () => {
    expect(goHrefForOffer("Xcite", "javascript:alert(1)")).toBeNull();
    expect(goHrefForOffer("Xcite", "https://user:pass@www.xcite.com/p")).toBeNull();
    expect(goHrefForOffer("Xcite", "https://www.xcite.com/p\n1")).toBeNull();
  });

  it("rejects a tampered or malformed token", () => {
    expect(decodeGoToken("")).toBeNull();
    expect(decodeGoToken("!!!")).toBeNull();
    expect(decodeGoToken("bm90LWpzb24")).toBeNull(); // "not-json"
    const good = goHrefForOffer("Wibi", "https://wibi.com.kw/products/abc")!.slice("/go/".length);
    // A token claiming Wibi for an Eureka URL is refused.
    const mismatched = Buffer.from(
      JSON.stringify({ r: "Wibi", u: "https://www.eureka.com.kw/p/1" }),
    ).toString("base64url");
    expect(decodeGoToken(mismatched)).toBeNull();
    expect(decodeGoToken(good)).not.toBeNull();
  });

  it("wraps AIVI, Bath & Body Works and Ooredoo Kuwait offers on their own hosts", () => {
    const cases = [
      ["AIVI", "https://en-kw.6thstreet.com/chain-detail-cross-body-bag-light-pink-ck2.html"],
      ["Bath & Body Works", "https://www.bathandbodyworks.com.kw/en/buy-white-shower-gel"],
      ["Ooredoo Kuwait", "https://store.ooredoo.com.kw/apple-airtag-1-pack.html"],
    ] as const;
    for (const [retailer, url] of cases) {
      const href = goHrefForOffer(retailer, url);
      expect(href, retailer).toMatch(/^\/go\/[A-Za-z0-9_-]+$/);
      expect(decodeGoToken(href!.slice("/go/".length))).toEqual({ retailer, url });
    }
    // The AIVI storefront also answers on aivi.com; both hosts are the store's own.
    const aiviOwn = goHrefForOffer("AIVI", "https://en-kw.aivi.com/only-cached.html");
    expect(decodeGoToken(aiviOwn!.slice("/go/".length))).toEqual({
      retailer: "AIVI",
      url: "https://en-kw.aivi.com/only-cached.html",
    });
  });

  it("still refuses a lookalike host and leaves an unlisted merchant direct", () => {
    // A host that merely ends with the store's name is not the store's own.
    expect(hostAllowedFor("Bath & Body Works", "bathandbodyworks.com.kw.evil.example")).toBe(false);
    expect(hostAllowedFor("AIVI", "not6thstreet.com")).toBe(false);
    expect(hostAllowedFor("Ooredoo Kuwait", "ooredoo.com.kw.evil.example")).toBe(false);
    expect(goHrefForOffer("AIVI", "https://en-kw.6thstreet.com.evil.example/p.html")).toBeNull();
    expect(goHrefForOffer("Bath & Body Works", "https://bathandbodyworks.com/p")).toBeNull();
    expect(goHrefForOffer("Ooredoo Kuwait", "https://www.ooredoo.com/p")).toBeNull();
    // A retailer the catalog has not registered keeps its direct link.
    expect(goHrefForOffer("Berry Electronics", "https://www.bing.com/search?q=x")).toBeNull();
  });

  it("exposes the retailer allowlist for the weekly fold", () => {
    expect(KNOWN_RETAILERS).toContain("Xcite");
    expect(KNOWN_RETAILERS).toContain("Wibi");
    expect(KNOWN_RETAILERS).toContain("AIVI");
    expect(KNOWN_RETAILERS).toContain("Bath & Body Works");
    expect(KNOWN_RETAILERS).toContain("Ooredoo Kuwait");
    expect(new Set(KNOWN_RETAILERS).size).toBe(KNOWN_RETAILERS.length);
  });

  it("applyAffiliate is the one affiliate hook and is a no-op before launch", () => {
    // Affiliate programmes are deferred (Plan §9): the target stays byte-for-byte.
    expect(applyAffiliate("https://www.xcite.com/p?x=1", "Xcite")).toBe(
      "https://www.xcite.com/p?x=1",
    );
  });
});

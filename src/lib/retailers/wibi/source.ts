/**
 * REEA-1780 — Wibi ingester.
 *
 * Implements the REEA-1779 `RetailerSource` contract: `listProducts()` walks
 * `/products.json?limit=250&page=N`, `getProduct()` and `refreshOffer()` read
 * the public product document. All requests go through the worker's
 * `IngestContext.fetch`.
 */
import { createShopifySource } from "../shopify/source";
import { SHOPIFY_POLITENESS } from "../politeness";
import { BASE_URL } from "./parse";

export const wibiSource = createShopifySource({
  slug: "wibi",
  name: "Wibi",
  baseUrl: BASE_URL,
  politeness: SHOPIFY_POLITENESS,
  policy: {
    deliveryEta: "3 days",
    paymentMethods: ["knet", "card", "apple_pay", "tabby", "cod"],
    warrantyType: "official",
  },
  priceRules: {
    // Only the sentinels the evidence actually shows: a real workstation at
    // KD 5,000.000 must not be hidden as "call for price".
    placeholderKwd: ["10000.000", "99999.000", "100000.000"],
    evidence: {
      sourceUrl: "https://wibi.com.kw/products.json?limit=250&page=1",
      observedAt: "2026-12-07",
      note: "44 of the 1,000 variants on pages 1-4 carried 100000.000 or 10000.000, all in the Lenovo ThinkStation workstation family and all available:false. The store uses these round values for 'call for price'; 99999.000 is the same Shopify sentinel.",
    },
  },
});

/**
 * REEA-1780 — Astore ingester.
 *
 * Implements the REEA-1779 `RetailerSource` contract: `listProducts()` walks
 * `/products.json?limit=250&page=N`, `getProduct()` and `refreshOffer()` read
 * the public product document. All requests go through the worker's
 * `IngestContext.fetch`.
 */
import { createShopifySource } from "../shopify/source";
import { SHOPIFY_POLITENESS, resolvePoliteness } from "../politeness";
import { BASE_URL } from "./parse";

export const astoreSource = createShopifySource({
  slug: "astore",
  name: "Astore",
  baseUrl: BASE_URL,
  // Astore is the strictest Shopify edge: 91 429s at 2.5 s and one more at 6 s.
  // One request every 8 s keeps the delta inside its limit.
  politeness: resolvePoliteness({ ...SHOPIFY_POLITENESS, minGapMs: 8000, requestsPerMinute: 8 }),
  policy: {
    deliveryFeeKwd: "1.000",
    deliveryEta: "1 day",
    paymentMethods: ["knet", "card", "cod"],
    warrantyType: "international",
  },
});

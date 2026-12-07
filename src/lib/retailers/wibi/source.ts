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
});

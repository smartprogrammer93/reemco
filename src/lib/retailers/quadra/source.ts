/**
 * REEA-1780 — Quadra Stores ingester.
 *
 * Implements the REEA-1779 `RetailerSource` contract: `listProducts()` walks
 * `/products.json?limit=250&page=N`, `getProduct()` and `refreshOffer()` read
 * the public product document. All requests go through the worker's
 * `IngestContext.fetch`.
 */
import { createShopifySource } from "../shopify/source";
import { SHOPIFY_POLITENESS } from "../politeness";
import { BASE_URL } from "./parse";

export const quadraSource = createShopifySource({
  slug: "quadra",
  name: "Quadra Stores",
  baseUrl: BASE_URL,
  politeness: SHOPIFY_POLITENESS,
  policy: {
    deliveryFeeKwd: "2.000",
    deliveryEta: "3 days",
    paymentMethods: ["card", "cod"],
    warrantyType: "official",
  },
});

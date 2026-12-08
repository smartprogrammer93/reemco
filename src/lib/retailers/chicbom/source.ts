/**
 * Chicbom ingester — a Kuwait beauty storefront on Shopify.
 *
 * Implements the `RetailerSource` contract through the shared Shopify source:
 * `listProducts()` walks `/products.json?limit=250&page=N`, and `getProduct()`
 * / `refreshOffer()` read the public product document. The store's own
 * shipping policy promises same-day to two-day delivery inside Kuwait and
 * lists card, Apple Pay and cash-on-delivery payment; it publishes no warranty
 * provenance, so the type stays `unknown` rather than guessed.
 */
import { createShopifySource } from "../shopify/source";
import { SHOPIFY_POLITENESS } from "../politeness";
import { BASE_URL } from "./parse";

export const chicbomSource = createShopifySource({
  slug: "chicbom",
  name: "Chicbom",
  baseUrl: BASE_URL,
  politeness: SHOPIFY_POLITENESS,
  policy: {
    deliveryEta: "same day to 2 days",
    paymentMethods: ["card", "apple_pay", "cod"],
    warrantyType: "unknown",
  },
});

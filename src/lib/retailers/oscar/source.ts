/**
 * Oscar (Royal Pharmacy online) ingester.
 *
 * Implements the `RetailerSource` contract with the shared Shopify source:
 * `listProducts()` walks `/products.json?limit=250&page=N`, `getProduct()` and
 * `refreshOffer()` read the public product document. Every request goes through
 * the worker's `IngestContext.fetch`, so the declared politeness is enforced in
 * one place.
 *
 * Oscar is the cheapest new pharmacy source: a Kuwait pharmacy chain selling in
 * KWD, with free delivery on every order (its shipping policy footer states
 * "شحن سريع ومجاني جميع الطلبات"). The store publishes no payment or warranty
 * statement, so those stay unset/`unknown` rather than guessed.
 */
import { createShopifySource } from "../shopify/source";
import { SHOPIFY_POLITENESS } from "../politeness";
import { BASE_URL } from "./parse";

export const oscarSource = createShopifySource({
  slug: "oscar",
  name: "Oscar",
  baseUrl: BASE_URL,
  politeness: SHOPIFY_POLITENESS,
  policy: {
    deliveryFeeKwd: "0.000",
    warrantyType: "unknown",
  },
});

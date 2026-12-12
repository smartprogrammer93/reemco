/**
 * Pharmazone ingester.
 *
 * Implements the `RetailerSource` contract with the shared Shopify source:
 * `listProducts()` walks `/products.json?limit=250&page=N`, `getProduct()` and
 * `refreshOffer()` read the public product document. Every request goes through
 * the worker's `IngestContext.fetch`, so the declared politeness is enforced in
 * one place.
 *
 * Pharmazone is a Kuwait pharmacy and beauty storefront selling in KWD from
 * stock in Kuwait. Its edge is Cloudflare and it answers HTTP 429 with a
 * 60-second Retry-After on a burst, so the lane keeps the shared Shopify pace
 * (one request every 5 s, one at a time) and the polite fetcher's backoff. The
 * product pages publish no payment, delivery or warranty statement, so those
 * stay unset/`unknown` rather than guessed.
 */
import { createShopifySource } from "../shopify/source";
import { SHOPIFY_POLITENESS } from "../politeness";
import { BASE_URL, categoryResolver } from "./parse";

export const pharmazoneSource = createShopifySource({
  slug: "pharmazone",
  name: "Pharmazone",
  baseUrl: BASE_URL,
  politeness: SHOPIFY_POLITENESS,
  parseOptions: { categoryResolver },
  policy: {
    warrantyType: "unknown",
  },
});

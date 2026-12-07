/**
 * Nest (neststores.com) — Shopify catalog ingester.
 *
 * Nest is a Shopify storefront, so the platform's public `/products.json`
 * feed is the structured source the plan prefers over a sitemap walk. The
 * shared Shopify parser already emits one item per variant with title, KWD
 * price, photo, stock and identifiers; this module only supplies the store
 * identity and its politeness.
 */
import { createShopifySource } from "../shopify/source";
import { SHOPIFY_POLITENESS } from "../politeness";

export const nestSource = createShopifySource({
  slug: "nest",
  name: "Nest",
  baseUrl: "https://www.neststores.com",
  politeness: SHOPIFY_POLITENESS,
  policy: {
    deliveryFeeKwd: "2.000",
    deliveryFeeFreeAboveKwd: "35.000",
    deliveryEta: "1 day",
    paymentMethods: ["knet", "card", "tabby"],
    warrantyType: "official",
  },
});

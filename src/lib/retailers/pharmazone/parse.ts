/**
 * Pharmazone (pharmazone.com) catalog parser.
 *
 * Pharmazone is a Kuwait Shopify storefront selling in KWD; the field mapping
 * lives once in `../shopify/parse.ts`, so this module binds the store origin
 * and the one thing the shared parser cannot know: Pharmazone publishes an
 * empty `product_type` (or an internal `Cat…` code), while its own tags name
 * the aisle ("Medicine", "Skin Care", "Vitamins & Supplements", "Mom & Baby").
 * The ingester records the tag set as the store path, and the per-store map in
 * `src/lib/enrich/source-map.ts` turns it into a Reemco category.
 */
import type { RawProduct } from "../types";
import { parseShopifyPayload, type ShopifyParseOptions } from "../shopify/parse";

export const BASE_URL = "https://pharmazone.com";

/** The store's tags joined into one readable path, e.g. `medicine nose medication`. */
export function categoryFromTags(tags: string[]): string | undefined {
  const text = tags
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean)
    .join(" ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return text || undefined;
}

/** The store publishes no usable product_type; its tags are the aisle. */
export const categoryResolver: NonNullable<ShopifyParseOptions["categoryResolver"]> = (input) => {
  const fromTags = categoryFromTags(input.tags);
  if (fromTags) return fromTags;
  const type = input.productType.trim();
  return type ? categoryFromTags([type]) : undefined;
};

/** Parse a Pharmazone `/products.json` payload into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseShopifyPayload(payload, { fetchedAt, baseUrl: BASE_URL, categoryResolver });
}

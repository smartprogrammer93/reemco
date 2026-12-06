/**
 * REEA-1780 — Quadra Stores catalog parser.
 *
 * Quadra Stores (quadrastores.com) is a Shopify storefront; the field mapping
 * lives once in `../shopify/parse.ts`, so this module only binds the store
 * origin.
 */
import type { RawProduct } from "../types";
import { parseShopifyPayload } from "../shopify/parse";

export const BASE_URL = "https://quadrastores.com";

/** Parse a Quadra Stores `/products.json` payload into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseShopifyPayload(payload, { fetchedAt, baseUrl: BASE_URL });
}

/**
 * REEA-1780 — Zayoom catalog parser.
 *
 * Zayoom (zayoom.com) is a Shopify storefront; the field mapping
 * lives once in `../shopify/parse.ts`, so this module only binds the store
 * origin.
 */
import type { RawProduct } from "../types";
import { parseShopifyPayload } from "../shopify/parse";

export const BASE_URL = "https://zayoom.com";

/** Parse a Zayoom `/products.json` payload into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseShopifyPayload(payload, { fetchedAt, baseUrl: BASE_URL });
}

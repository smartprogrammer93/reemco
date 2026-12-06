/**
 * REEA-1780 — Blink catalog parser.
 *
 * Blink (blink.com.kw) is a Shopify storefront; the field mapping
 * lives once in `../shopify/parse.ts`, so this module only binds the store
 * origin.
 */
import type { RawProduct } from "../types";
import { parseShopifyPayload } from "../shopify/parse";

export const BASE_URL = "https://blink.com.kw";

/** Parse a Blink `/products.json` payload into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseShopifyPayload(payload, { fetchedAt, baseUrl: BASE_URL });
}

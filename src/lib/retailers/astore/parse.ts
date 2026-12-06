/**
 * REEA-1780 — Astore catalog parser.
 *
 * Astore (astorekw.com) is a Shopify storefront; the field mapping
 * lives once in `../shopify/parse.ts`, so this module only binds the store
 * origin.
 */
import type { RawProduct } from "../types";
import { parseShopifyPayload } from "../shopify/parse";

export const BASE_URL = "https://astorekw.com";

/** Parse a Astore `/products.json` payload into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseShopifyPayload(payload, { fetchedAt, baseUrl: BASE_URL });
}

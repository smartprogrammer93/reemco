/**
 * Oscar (Royal Pharmacy online) catalog parser.
 *
 * Oscar (oscarintkw.com) is a Shopify storefront; the field mapping lives once
 * in `../shopify/parse.ts`, so this module only binds the store origin. The
 * canonical host is the `www.` one the apex answers with a 301.
 */
import type { RawProduct } from "../types";
import { parseShopifyPayload } from "../shopify/parse";

export const BASE_URL = "https://www.oscarintkw.com";

/** Parse an Oscar `/products.json` payload into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseShopifyPayload(payload, { fetchedAt, baseUrl: BASE_URL });
}

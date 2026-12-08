/**
 * Chicbom catalog parser.
 *
 * Chicbom (chicbom.com) is a Kuwait beauty storefront on Shopify; the field
 * mapping lives once in `../shopify/parse.ts`, so this module only binds the
 * store origin. The store publishes KWD prices with three decimals and its
 * catalog includes the Huda Beauty line the beauty queries need.
 */
import type { RawProduct } from "../types";
import { parseShopifyPayload } from "../shopify/parse";

export const BASE_URL = "https://chicbom.com";

/** Parse a Chicbom `/products.json` payload into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseShopifyPayload(payload, { fetchedAt, baseUrl: BASE_URL });
}

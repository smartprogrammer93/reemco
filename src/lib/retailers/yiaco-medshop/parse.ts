/**
 * Yiaco Med Shop (yiacomedshop.com) catalog parser.
 *
 * The shop publishes its catalog at `/wp-json/wc/store/v1/products`; the field
 * mapping lives once in `../woo/parse.ts`, so this module only binds the store
 * origin. The whole tree is medical equipment, so a product that publishes no
 * category keeps the store's own medical-devices aisle instead of falling to
 * the title rules.
 */
import type { RawProduct } from "../types";
import { parseWooProducts } from "../woo/parse";

export const BASE_URL = "https://yiacomedshop.com";

/** Parse a Yiaco Med Shop Store API page into catalog records. */
export function parse(payload: unknown, fetchedAt: Date): RawProduct[] {
  return parseWooProducts(payload, {
    fetchedAt,
    baseUrl: BASE_URL,
    defaultCategorySlug: "medical-devices",
  });
}

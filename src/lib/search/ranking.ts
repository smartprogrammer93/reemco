/**
 * Ranking and guards for catalog search.
 *
 * Identity and query match lead, the product TYPE the query names leads over a
 * title that only repeats it as a modifier ("coffee" before a coffee maker,
 * "rice" before rice cakes), accessories of a device query rank behind the
 * device, and a generic shelf ranks by what the catalog can actually sell. The
 * accessory classifier is shared by every intent: a keyboard, mouse, shell or
 * controller is an accessory even when its title repeats the device's name, so
 * it cannot be served as a `primary` card for "xbox series s" or "macbook air".
 */
import { isAccessoryTitle } from "@/lib/relevance";
import type { SearchQuery } from "./query";
import type { CatalogSearchProduct, CatalogSearchSort } from "./catalog-search";
import type { HeadNounRelation, ListingKind } from "./head-noun";
import { titleCarriesQuery } from "./phrase";

/** Accessory classes a device query demotes. The shared `isAccessoryTitle`
 *  covers cases/cables/stands; the classes the card audit measured — shells,
 *  keyboards, mice, controllers, racing systems — are named here. */
const SEARCH_ACCESSORY_RE =
  /\b(controllers?|gamepads?|joysticks?|racing (?:wheel|system)|steering wheel|charging|headset|earbuds?|earpods?|airpods?|\bbuds\b|disc drive|blu-?ray|gift card|network card|psn card|subscription|wallet|pouch|sleeve|strap|band|camera ring|grip|magic keyboard|keyboards?|\bmouse\b|\bmice\b|mouse ?pad|shell|webcam|cooling fan|tripod|remote|deflector|bodyglass|coating|protect(?:or|r)|screen\s+protect(?:or|r)|usb\s+drives?|flash\s+drives?|hard\s+drives?|memory\s+cards?)\b/i;

const SEARCH_GAME_RE = /\b(game|games)\b/i;

/** True when the title is an accessory of a device, not the device. */
export function isAccessoryProduct(title: string): boolean {
  return isAccessoryTitle(title) || SEARCH_ACCESSORY_RE.test(title);
}

export function isGameProduct(title: string): boolean {
  return SEARCH_GAME_RE.test(title);
}

/** A head-noun match is worth more than a modifier match by this margin. */
const HEAD_NOUN_BOOST = 14;
const HEAD_NOUN_PENALTY = 9;

/** New single items first; a bundle or a used listing is not the product the
 *  shopper asked for, even when its title repeats the query. */
function listingPenalty(kind: ListingKind): number {
  switch (kind) {
    case "pre-owned":
    case "refurbished":
      return 7;
    case "bundle":
      return 4;
    default:
      return 0;
  }
}

export function relevanceOf(input: {
  ftsRank: number;
  trgmSim: number;
  identityHit: boolean;
  brandMatch: boolean;
  modelBrandMatch: boolean;
  exactModel: boolean;
  accessory: boolean;
  game: boolean;
  storeCount: number;
  offerCount: number;
  popularity: number;
  phraseHit: boolean;
  /** What the title is relative to the query's head noun. */
  headNoun: HeadNounRelation;
  /** The listing's condition (new/pre-owned/refurbished/bundle). */
  listingKind: ListingKind;
}): number {
  const base =
    input.ftsRank * 10 +
    input.trgmSim * 4 +
    (input.identityHit ? 3 : 0) +
    (input.brandMatch ? 1.5 : 0) +
    (input.modelBrandMatch ? 1.5 : 0) +
    (input.exactModel ? 2 : 0) +
    (input.phraseHit ? 3 : 0) +
    Math.min(input.storeCount, 8) * 0.4 +
    Math.min(input.offerCount, 20) * 0.1 +
    Math.min(input.popularity, 100) / 100;
  // The product the query names ranks above a title that merely mentions the
  // word as a modifier. A title with no known head noun keeps its full-text
  // relevance, so an uncurated product is never punished for being unknown.
  const head =
    input.headNoun === "same"
      ? HEAD_NOUN_BOOST
      : input.headNoun === "modifier"
        ? -HEAD_NOUN_PENALTY
        : 0;
  // Accessories of a device query rank below the device; a game disc is
  // related software, so it ranks below an accessory of the same console.
  const accessory = input.accessory ? 8 : input.game ? 4 : 0;
  return base + head - accessory - listingPenalty(input.listingKind);
}

/** 2 = the title IS the queried type, 1 = no known type, 0 = modifier only. */
export function headNounRankOf(relation: HeadNounRelation): number {
  switch (relation) {
    case "same":
      return 2;
    case "modifier":
      return 0;
    default:
      return 1;
  }
}

/** 0 = new single, 1 = used/refurbished, 2 = bundle. */
export function listingRankOfKind(kind: ListingKind): number {
  switch (kind) {
    case "pre-owned":
    case "refurbished":
      return 1;
    case "bundle":
      return 2;
    default:
      return 0;
  }
}

export function exactModelMatch(query: SearchQuery, title: string): boolean {
  if (query.modelTokens.length === 0) return false;
  const upper = title.toUpperCase();
  return query.modelTokens.some((token) => upper.includes(token));
}

/** True when the title carries the shopper's query as one phrase. */
export function phraseMatch(query: SearchQuery, title: string): boolean {
  return titleCarriesQuery(query.raw, title);
}

export function brandMatchOf(query: SearchQuery, brand: string | null): boolean {
  if (!query.brand || !brand) return false;
  return brand.toLowerCase().startsWith(query.brand.toLowerCase());
}

export function modelBrandMatchOf(query: SearchQuery, brand: string | null): boolean {
  if (!query.modelBrand || !brand) return false;
  return brand.toLowerCase().startsWith(query.modelBrand.toLowerCase());
}

/**
 * The product the query names before anything else; new single items before a
 * bundle or a used listing; device cards before accessory cards; then the
 * query's own relevance.
 *
 * Under All the predicted department leads (the board's "iphone never opens on
 * groceries"), then the head noun, then the category the shopper named, then
 * the device/accessory order. An explicit sort (price, drop, stores) is the
 * shopper's own choice and is not re-grouped by department.
 */
export function sortProducts(
  products: CatalogSearchProduct[],
  sort: CatalogSearchSort,
  accessoryQuery: boolean,
): CatalogSearchProduct[] {
  const sorted = [...products];
  switch (sort) {
    case "price":
      return sorted.sort((a, b) => Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) || a.id.localeCompare(b.id));
    case "drop":
      return sorted.sort((a, b) => b.dropPercent - a.dropPercent || Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) || a.id.localeCompare(b.id));
    case "stores":
      return sorted.sort((a, b) => b.storeCount - a.storeCount || Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) || a.id.localeCompare(b.id));
    default:
      return sorted.sort((a, b) => {
        if (b.departmentRank !== a.departmentRank) return b.departmentRank - a.departmentRank;
        if (!accessoryQuery && a.isAccessory !== b.isAccessory) return a.isAccessory ? 1 : -1;
        if (b.namedProductRank !== a.namedProductRank) return b.namedProductRank - a.namedProductRank;
        // Among the products the shopper named, what can be bought now leads
        // what is only listed (out of stock, or last seen before 48 h).
        if (b.stockRank !== a.stockRank) return b.stockRank - a.stockRank;
        if (b.headNounRank !== a.headNounRank) return b.headNounRank - a.headNounRank;
        if (a.listingRank !== b.listingRank) return a.listingRank - b.listingRank;
        if (b.categoryRank !== a.categoryRank) return b.categoryRank - a.categoryRank;
        return (
          b.relevance - a.relevance ||
          b.storeCount - a.storeCount ||
          Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) ||
          a.id.localeCompare(b.id)
        );
      });
  }
}

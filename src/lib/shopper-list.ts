/**
 * The shopper's own lists — wishlist and compare — kept on this device.
 *
 * Plan §5.3 item 6: "Compare (up to 4 products side by side), Wishlist (local,
 * then account later)". No account, no sign-up, no server round-trip: one
 * localStorage record, validated on read so a hand-edited, half-written or
 * older-schema value can never paint a broken card.
 *
 * Nothing in this module reads the clock, `Math.random()` or a locale
 * formatter, so it is safe to call from a client component's snapshot
 * function during render.
 *
 * Kuwait only, KWD only: `price` and `was` are 3-decimal KWD amounts.
 */

export type ShopperListKind = "wishlist" | "compare";

/** The shelf facts a saved card needs to paint itself without a network call. */
export type SavedProduct = {
  /** The catalog identity the product page resolves (productId). */
  id: string;
  /** The title as the shopper saw it on the shelf. */
  title: string;
  /** Locale-independent product path; the page prefixes `/ar` when needed. */
  href: string;
  /** Lowest in-stock Kuwait total, KWD 3 dp. */
  price: number;
  /** Only a drop validated against our own price history. */
  was?: number;
  imageSrc?: string;
  fallbackSrc?: string;
  storeCount: number;
  brand?: string;
  category?: string;
  storage?: string;
  color?: string;
  /** A pre-built variant summary ("256GB · Black") for the compare table. */
  variant?: string;
  official?: boolean;
  deliveryToday?: boolean;
};

export type ShopperLists = {
  wishlist: SavedProduct[];
  compare: SavedProduct[];
};

/** The compare table is four columns wide by design; a fifth has nowhere to go. */
export const MAX_COMPARE = 4;
/** Generous enough to be useful, small enough to stay inside a 5 MB quota. */
export const MAX_WISHLIST = 60;

/** The single storage key. No other persistent storage is used. */
export const LISTS_STORAGE_KEY = "rc_lists_v1";

/** A stable empty value: `useSyncExternalStore` needs one server snapshot. */
export const EMPTY_LISTS: ShopperLists = Object.freeze({
  wishlist: Object.freeze([]) as unknown as SavedProduct[],
  compare: Object.freeze([]) as unknown as SavedProduct[],
}) as ShopperLists;

const MAX_TEXT = 240;
const MAX_PATH = 400;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_TEXT);
}

function kwd(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value * 1000) / 1000;
}

/**
 * Keep only a record that can paint: an identity, a title, a product path and
 * a KWD price. Everything else is optional decoration.
 */
export function sanitizeSavedProduct(value: unknown): SavedProduct | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = text(row.id);
  const title = text(row.title);
  const href = text(row.href);
  const price = kwd(row.price);
  if (!id || !title || !href || price === undefined) return null;
  if (!href.startsWith("/")) return null;
  const storeCount = typeof row.storeCount === "number" && Number.isFinite(row.storeCount)
    ? Math.max(0, Math.min(999, Math.trunc(row.storeCount)))
    : 0;
  const was = kwd(row.was);
  return {
    id,
    title,
    href: href.slice(0, MAX_PATH),
    price,
    storeCount,
    ...(was !== undefined && was > price ? { was } : {}),
    ...(text(row.imageSrc) ? { imageSrc: text(row.imageSrc) as string } : {}),
    ...(text(row.fallbackSrc) ? { fallbackSrc: text(row.fallbackSrc) as string } : {}),
    ...(text(row.brand) ? { brand: text(row.brand) as string } : {}),
    ...(text(row.category) ? { category: text(row.category) as string } : {}),
    ...(text(row.storage) ? { storage: text(row.storage) as string } : {}),
    ...(text(row.color) ? { color: text(row.color) as string } : {}),
    ...(text(row.variant) ? { variant: text(row.variant) as string } : {}),
    ...(row.official === true ? { official: true } : {}),
    ...(row.deliveryToday === true ? { deliveryToday: true } : {}),
  };
}

function sanitizeList(value: unknown, max: number): SavedProduct[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: SavedProduct[] = [];
  for (const entry of value) {
    const item = sanitizeSavedProduct(entry);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length === max) break;
  }
  return out;
}

/** Parse a stored record into a usable state. Never throws. */
export function parseShopperLists(raw: string | null | undefined): ShopperLists {
  if (!raw) return { wishlist: [], compare: [] };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { wishlist: [], compare: [] };
  }
  if (!value || typeof value !== "object") return { wishlist: [], compare: [] };
  const record = value as Record<string, unknown>;
  return {
    wishlist: sanitizeList(record.wishlist, MAX_WISHLIST),
    compare: sanitizeList(record.compare, MAX_COMPARE),
  };
}

export function serializeShopperLists(lists: ShopperLists): string {
  return JSON.stringify({
    wishlist: lists.wishlist.slice(0, MAX_WISHLIST),
    compare: lists.compare.slice(0, MAX_COMPARE),
  });
}

export function isSaved(lists: ShopperLists, kind: ShopperListKind, id: string): boolean {
  return lists[kind].some((item) => item.id === id);
}

export type ToggleResult = "added" | "removed" | "full";

/**
 * Add or remove one product. Adding is capped: the compare table has four
 * columns, and a wishlist that silently grows forever is a wishlist nobody
 * opens. Removal always works, including on a full list.
 */
export function toggleSaved(
  lists: ShopperLists,
  kind: ShopperListKind,
  item: SavedProduct,
): { lists: ShopperLists; result: ToggleResult } {
  const clean = sanitizeSavedProduct(item);
  if (!clean) return { lists, result: "removed" };
  const current = lists[kind];
  const index = current.findIndex((entry) => entry.id === clean.id);
  if (index >= 0) {
    return {
      lists: { ...lists, [kind]: current.filter((entry) => entry.id !== clean.id) },
      result: "removed",
    };
  }
  const max = kind === "compare" ? MAX_COMPARE : MAX_WISHLIST;
  if (current.length >= max) return { lists, result: "full" };
  return { lists: { ...lists, [kind]: [...current, clean] }, result: "added" };
}

export function removeSaved(lists: ShopperLists, kind: ShopperListKind, id: string): ShopperLists {
  return { ...lists, [kind]: lists[kind].filter((entry) => entry.id !== id) };
}

export function clearSaved(lists: ShopperLists, kind: ShopperListKind): ShopperLists {
  return { ...lists, [kind]: [] };
}

/** The product URL for a locale. EN is the bare path, AR keeps its prefix. */
export function savedProductHref(locale: "en" | "ar", item: SavedProduct): string {
  const bare = item.href.startsWith("/ar/") ? item.href.slice(3) : item.href;
  return locale === "ar" ? `/ar${bare}` : bare;
}

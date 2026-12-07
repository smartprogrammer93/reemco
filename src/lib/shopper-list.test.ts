import { describe, expect, it } from "vitest";
import {
  EMPTY_LISTS,
  MAX_COMPARE,
  MAX_WISHLIST,
  isSaved,
  parseShopperLists,
  removeSaved,
  sanitizeSavedProduct,
  savedProductHref,
  serializeShopperLists,
  toggleSaved,
  type SavedProduct,
} from "@/lib/shopper-list";

function item(id: string, overrides: Partial<SavedProduct> = {}): SavedProduct {
  return {
    id,
    title: `Product ${id}`,
    href: `/product/${id}`,
    price: 12.5,
    storeCount: 3,
    ...overrides,
  };
}

describe("parseShopperLists", () => {
  it("treats missing, empty and broken records as empty lists", () => {
    expect(parseShopperLists(null)).toEqual({ wishlist: [], compare: [] });
    expect(parseShopperLists("")).toEqual({ wishlist: [], compare: [] });
    expect(parseShopperLists("{not json")).toEqual({ wishlist: [], compare: [] });
    expect(parseShopperLists("null")).toEqual({ wishlist: [], compare: [] });
    expect(parseShopperLists('{"wishlist":"nope","compare":42}')).toEqual({ wishlist: [], compare: [] });
  });

  it("drops rows that cannot paint a card", () => {
    const raw = JSON.stringify({
      wishlist: [
        item("a"),
        { id: "b" }, // no title/href/price
        { ...item("c"), href: "https://evil.example/x" }, // not a site path
        { ...item("d"), price: "12.5" }, // price is not a number
        { ...item("e"), price: -1 },
      ],
      compare: [],
    });
    const parsed = parseShopperLists(raw);
    expect(parsed.wishlist.map((row) => row.id)).toEqual(["a"]);
  });

  it("dedupes by identity and caps the compare table at four", () => {
    const raw = JSON.stringify({
      wishlist: [item("a"), item("a"), item("b")],
      compare: ["1", "2", "3", "4", "5", "6"].map((id) => item(id)),
    });
    const parsed = parseShopperLists(raw);
    expect(parsed.wishlist.map((row) => row.id)).toEqual(["a", "b"]);
    expect(parsed.compare).toHaveLength(MAX_COMPARE);
    expect(parsed.compare.map((row) => row.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("caps the wishlist too, so a hand-edited record cannot grow unbounded", () => {
    const rows = Array.from({ length: MAX_WISHLIST + 5 }, (_, index) => item(String(index)));
    const parsed = parseShopperLists(JSON.stringify({ wishlist: rows, compare: [] }));
    expect(parsed.wishlist).toHaveLength(MAX_WISHLIST);
  });

  it("only keeps a was-price that is actually above the price", () => {
    const parsed = parseShopperLists(
      JSON.stringify({
        wishlist: [
          { ...item("a"), price: 10, was: 15 },
          { ...item("b"), price: 10, was: 8 },
        ],
        compare: [],
      }),
    );
    expect(parsed.wishlist[0].was).toBe(15);
    expect(parsed.wishlist[1].was).toBeUndefined();
  });

  it("round-trips through serialize without losing a row", () => {
    const lists = { wishlist: [item("a")], compare: [item("b")] };
    expect(parseShopperLists(serializeShopperLists(lists))).toEqual(lists);
  });
});

describe("sanitizeSavedProduct", () => {
  it("requires an identity, a title, a site path and a KWD price", () => {
    expect(sanitizeSavedProduct(null)).toBeNull();
    expect(sanitizeSavedProduct({ title: "x", href: "/p", price: 1 })).toBeNull();
    expect(sanitizeSavedProduct(item("a"))).toEqual(item("a"));
  });

  it("trims and bounds text so a hostile record cannot bloat storage", () => {
    const long = "x".repeat(500);
    const clean = sanitizeSavedProduct(item("a", { title: long }))!;
    expect(clean.title.length).toBe(240);
  });

  it("rounds the price to three decimals", () => {
    const clean = sanitizeSavedProduct(item("a", { price: 12.3456789 }))!;
    expect(clean.price).toBe(12.346);
  });
});

describe("toggleSaved", () => {
  it("adds then removes the same product", () => {
    const added = toggleSaved(EMPTY_LISTS, "wishlist", item("a"));
    expect(added.result).toBe("added");
    expect(isSaved(added.lists, "wishlist", "a")).toBe(true);

    const removed = toggleSaved(added.lists, "wishlist", item("a"));
    expect(removed.result).toBe("removed");
    expect(isSaved(removed.lists, "wishlist", "a")).toBe(false);
  });

  it("refuses a fifth compare and says so instead of silently dropping it", () => {
    let lists = EMPTY_LISTS;
    for (const id of ["1", "2", "3", "4"]) lists = toggleSaved(lists, "compare", item(id)).lists;
    const fifth = toggleSaved(lists, "compare", item("5"));
    expect(fifth.result).toBe("full");
    expect(fifth.lists.compare.map((row) => row.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("still lets a full table lose a row, then take the new one", () => {
    let lists = EMPTY_LISTS;
    for (const id of ["1", "2", "3", "4"]) lists = toggleSaved(lists, "compare", item(id)).lists;
    lists = removeSaved(lists, "compare", "2");
    expect(lists.compare.map((row) => row.id)).toEqual(["1", "3", "4"]);
    const added = toggleSaved(lists, "compare", item("5"));
    expect(added.result).toBe("added");
    expect(added.lists.compare).toHaveLength(MAX_COMPARE);
  });
});

describe("savedProductHref", () => {
  it("keeps the locale prefix and never double-prefixes", () => {
    expect(savedProductHref("en", item("a"))).toBe("/product/a");
    expect(savedProductHref("ar", item("a"))).toBe("/ar/product/a");
    expect(savedProductHref("en", item("a", { href: "/ar/product/a" }))).toBe("/product/a");
    expect(savedProductHref("ar", item("a", { href: "/ar/product/a" }))).toBe("/ar/product/a");
  });
});

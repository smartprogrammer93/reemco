/**
 * REEA-1306 — the `/c/<slug>` crawler surface must describe the shelf the
 * shopper gets, not a second list.
 *
 * These pins protect the ticket's AC-1: the `ItemList` element count equals the
 * painted card count, and each element URL is the same `/product/<id>` path the
 * rendered card links to (the card href's `?q=`/`market=`/`o=` tracking is not
 * part of the indexable URL). The fold is `paintedCategoryCards` — the exact
 * chain the streaming shelf runs — so a regression in either half fails here
 * instead of shipping a list that disagrees with the page.
 */
import { describe, expect, it } from "vitest";
import { buildProductHref } from "@/lib/country";
import { paintedCategoryCards, type CategoryStage } from "@/lib/category-shelf";
import {
  buildCategoryItemList,
  serializeJsonLd,
} from "@/lib/structured-data";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

const NOW = Date.parse("2026-11-28T10:00:00.000Z");
const ORIGIN = "https://ns539626.ip-144-217-72.net";

function offer(merchant: string, price: number, currency = "KWD"): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
    collectedAt: "2026-11-28T09:59:00.000Z",
    collectedAtEpochMs: NOW - 60_000,
  };
}

function product(
  productId: string,
  title: string,
  offers: PriceOffer[],
): NormalizedProduct {
  return {
    productId,
    title,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-28T09:59:00.000Z",
    scrapedAtEpochMs: NOW - 60_000,
    productScope: "primary",
  };
}

function stage(over: Partial<CategoryStage> = {}): CategoryStage {
  return {
    cards: [],
    notes: [],
    collectedAt: "2026-11-28T09:59:00.000Z",
    collectedAtEpochMs: NOW - 60_000,
    settled: true,
    partial: false,
    answeredTerms: 1,
    totalTerms: 1,
    ...over,
  };
}

function itemCards(list: NormalizedProduct[]) {
  return list.map((card) => ({ slug: card.productId, title: card.title }));
}

const cards = [
  product("asus-vivobook-15", "ASUS VivoBook 15 Laptop", [
    offer("Xcite", 210),
    offer("Eureka", 219),
  ]),
  product("hp-pavilion-14", "HP Pavilion 14 Laptop", [offer("Xcite", 240)]),
  product("lenovo-ideapad-3", "Lenovo IdeaPad 3 Laptop", [offer("Jarir", 199)]),
];

describe("REEA-1306 AC-1 — ItemList from the painted cards", () => {
  it("emits one ListItem per painted card, in paint order, at the card's own product path", () => {
    const node = buildCategoryItemList({
      name: "Laptops",
      cards: itemCards(cards),
      origin: ORIGIN,
    });
    expect(node).not.toBeNull();
    expect(node!["@type"]).toBe("ItemList");
    expect(node!.name).toBe("Laptops");
    expect(node!.numberOfItems).toBe(cards.length);
    expect(node!.itemListElement).toHaveLength(cards.length);
    expect(node!.itemListElement.map((e) => e.position)).toEqual([1, 2, 3]);
    expect(node!.itemListElement.map((e) => e.name)).toEqual([
      "ASUS VivoBook 15 Laptop",
      "HP Pavilion 14 Laptop",
      "Lenovo IdeaPad 3 Laptop",
    ]);
    expect(node!.itemListElement.map((e) => e.url)).toEqual([
      `${ORIGIN}/product/asus-vivobook-15`,
      `${ORIGIN}/product/hp-pavilion-14`,
      `${ORIGIN}/product/lenovo-ideapad-3`,
    ]);
  });

  it("uses the rendered card href path (query string stripped) for every element", () => {
    const node = buildCategoryItemList({ name: "Laptops", cards: itemCards(cards), origin: ORIGIN })!;
    for (const [index, element] of node.itemListElement.entries()) {
      const rendered = buildProductHref(
        cards[index].productId,
        "laptop",
        "KW",
        "click-seed",
      );
      // The card links with tracking params; the indexable path must be the
      // same document without them.
      expect(new URL(element.url).pathname).toBe(rendered.split("?")[0]);
    }
  });

  it("encodes ids so a live merge slug cannot break the URL", () => {
    const node = buildCategoryItemList({
      name: "Phones",
      cards: itemCards([product("apple iphone/17 pro", "iPhone 17 Pro", [offer("Xcite", 399)])]),
      origin: ORIGIN,
    })!;
    expect(node.itemListElement[0].url).toBe(
      `${ORIGIN}/product/apple%20iphone%2F17%20pro`,
    );
  });

  it("makes no list claim on an honest empty shelf", () => {
    expect(buildCategoryItemList({ name: "TV", cards: [], origin: ORIGIN })).toBeNull();
  });

  it("serializes titles containing markup without terminating the script tag", () => {
    const node = buildCategoryItemList({
      name: "TV",
      cards: itemCards([product("tv-1", 'Sony 55" <4K> TV', [offer("Xcite", 199)])]),
      origin: ORIGIN,
    })!;
    const serialized = serializeJsonLd(node);
    expect(serialized).not.toContain("<");
    expect(JSON.parse(serialized.replace(/\\u003c/g, "<"))).toEqual(node);
  });
});

describe("REEA-1306 — the fold is the shelf's own paint chain", () => {
  it("caps at the category budget (six slots) and keeps paint order", async () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      product(`p-${i}`, `Product ${i}`, [offer("Xcite", 100 + i)]),
    );
    const painted = await paintedCategoryCards(
      [Promise.resolve(stage({ cards: many }))],
      "KW",
    );
    expect(painted).toHaveLength(6);
    expect(painted.map((p) => p.productId)).toEqual([
      "p-0",
      "p-1",
      "p-2",
      "p-3",
      "p-4",
      "p-5",
    ]);
  });

  it("de-duplicates across flushes so one product cannot be listed twice", async () => {
    const painted = await paintedCategoryCards(
      [
        Promise.resolve(stage({ cards: [cards[0]] })),
        Promise.resolve(
          stage({
            cards: [...cards, cards[0], product("extra-1", "Extra", [offer("Xcite", 50)])],
          }),
        ),
      ],
      "KW",
    );
    const ids = painted.map((p) => p.productId);
    expect(new Set(ids).size).toBe(ids.length);
    // The first flush's card keeps its paint order ahead of the settled flush.
    expect(ids[0]).toBe("asus-vivobook-15");
  });

  it("drops a rejected flush instead of inventing its cards", async () => {
    const painted = await paintedCategoryCards(
      [
        Promise.reject(new Error("run failed")),
        Promise.resolve(stage({ cards: [cards[1]] })),
      ],
      "KW",
    );
    expect(painted.map((p) => p.productId)).toEqual(["hp-pavilion-14"]);
  });
});

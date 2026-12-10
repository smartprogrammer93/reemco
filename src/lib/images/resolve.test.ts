/**
 * P1.6 — the app side of the image pipeline: resolve a shopper-visible photo
 * to its stored rendition, and the fallback chain (own photo -> another
 * retailer's photo of the same matched product -> category illustration).
 *
 * The request path only READS the catalog; these tests pin that no retailer
 * fetch happens and that an unstored source keeps its existing delivery.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import {
  productImageRendition,
  storedImageOf,
  storedRenditionsBySource,
  withStoredImages,
} from "@/lib/images/resolve";
import type { ResultCard, ResultsView } from "@/lib/results/view";

let db: PgliteDb;
let blinkId: string;
let wibiId: string;
let productId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec("truncate retailers, products, images restart identity cascade");
  const blink = await db.query<{ id: string }>(
    `insert into retailers (slug, name, base_url, source_kind, politeness)
     values ('blink', 'Blink', 'https://blink.com.kw', 'shopify_json', '{}'::jsonb) returning id`,
  );
  blinkId = blink.rows[0].id;
  const wibi = await db.query<{ id: string }>(
    `insert into retailers (slug, name, base_url, source_kind, politeness)
     values ('wibi', 'Wibi', 'https://wibi.com.kw', 'shopify_json', '{}'::jsonb) returning id`,
  );
  wibiId = wibi.rows[0].id;
  const product = await db.query<{ id: string }>(
    `insert into products (slug, title_en, status) values ('air-fryer-x', 'Air Fryer X', 'active') returning id`,
  );
  productId = product.rows[0].id;
});

async function storedImage(retailerId: string, sourceUrl: string, sha: string): Promise<void> {
  await db.query(
    `insert into images (product_id, retailer_id, source_url, position, status, sha, stored_path,
                         content_type, width, height, renditions, bytes, fetched_at)
     values ($1, $2, $3, 0, 'stored', $4, $4, 'image/jpeg', 800, 800,
             $5::jsonb, 9000, now())`,
    [productId, retailerId, sourceUrl, sha, JSON.stringify({ "160": 900, "320": 2400, "640": 5700 })],
  );
}

function card(overrides: Partial<ResultCard>): ResultCard {
  return {
    id: "p1",
    familyId: "f1",
    href: "/product/p1",
    title: "Air Fryer X",
    imageAlt: "Air Fryer X",
    fallbackSrc: "/design/categories/appliances.svg",
    price: 29.9,
    stores: [{ name: "Blink" }],
    storeCount: 1,
    outOfStock: false,
    official: true,
    deliveryToday: false,
    brand: "X",
    category: "appliances",
    inStock: true,
    dropPercent: 0,
    relevance: 0,
    ...overrides,
  };
}

function view(cards: ResultCard[]): ResultsView {
  return {
    query: "air fryer",
    locale: "en",
    dept: null,
    departmentName: null,
    departmentChips: [],
    predictedDepartment: null,
    headNoun: null,
    relevanceFloor: 0,
    topRelevance: 0,
    hasRelevantResults: cards.length > 0,
    page: 1,
    loadedThrough: 1,
    pageSize: 24,
    hasMore: false,
    sort: "relevance",
    total: cards.length,
    pageCount: 1,
    storeCount: 1,
    freshnessLabel: null,
    cards,
    facets: [],
    activeFilters: {},
    showOutOfStock: false,
    probe: null,
    genericQuery: false,
    category: null,
    empty: cards.length === 0,
  };
}

describe("P1.6 — source URL -> stored rendition", () => {
  it("maps a stored source URL to its content hash and rendition weights", async () => {
    await storedImage(blinkId, "https://cdn.shopify.com/s/files/1/2/a.jpg", "a".repeat(32));
    const map = await storedRenditionsBySource(db, [
      "https://cdn.shopify.com/s/files/1/2/a.jpg",
      "https://cdn.shopify.com/s/files/1/2/not-stored.jpg",
    ]);
    expect(map.size).toBe(1);
    const hit = map.get("https://cdn.shopify.com/s/files/1/2/a.jpg");
    expect(hit?.sha).toBe("a".repeat(32));
    expect(hit?.renditions["320"]).toBe(2400);
    expect(map.has("https://cdn.shopify.com/s/files/1/2/not-stored.jpg")).toBe(false);
  });
});

describe("P1.6 — the fallback chain for one matched product", () => {
  it("prefers the product's own retailer photo", async () => {
    await storedImage(blinkId, "https://cdn.shopify.com/s/files/1/2/blink.jpg", "b".repeat(32));
    await storedImage(wibiId, "https://cdn.shopify.com/s/files/1/2/wibi.jpg", "c".repeat(32));
    const hit = await productImageRendition(db, productId, { preferredRetailerId: wibiId });
    expect(hit?.url).toBe(`/img/${"c".repeat(32)}-320.webp`);
    expect(hit?.fromOtherRetailer).toBe(false);
  });

  it("falls back to another retailer's photo of the same matched product", async () => {
    await storedImage(blinkId, "https://cdn.shopify.com/s/files/1/2/blink.jpg", "b".repeat(32));
    const hit = await productImageRendition(db, productId, { preferredRetailerId: wibiId });
    expect(hit?.url).toBe(`/img/${"b".repeat(32)}-320.webp`);
    expect(hit?.retailerId).toBe(blinkId);
    expect(hit?.fromOtherRetailer).toBe(true);
  });

  it("returns null when the product has no stored photo (caller renders category art)", async () => {
    const hit = await productImageRendition(db, productId, { preferredRetailerId: blinkId });
    expect(hit).toBeNull();
  });
});

describe("P1.6 — results cards use /img/ URLs and the page reports its image weight", () => {
  it("swaps a stored source for its rendition and sums the 320 px weights", async () => {
    await storedImage(blinkId, "https://cdn.shopify.com/s/files/1/2/stored.jpg", "d".repeat(32));
    const before = view([
      card({ id: "p1", imageSrc: "/api/image?u=stored", imageSourceUrl: "https://cdn.shopify.com/s/files/1/2/stored.jpg" }),
      card({ id: "p2", imageSrc: "https://cdn.shopify.com/s/files/1/2/live.jpg", imageSourceUrl: "https://cdn.shopify.com/s/files/1/2/live.jpg" }),
      card({ id: "p3" }),
    ]);
    const after = await withStoredImages(before, { db });
    expect(after.cards[0].imageSrc).toBe(`/img/${"d".repeat(32)}-320.webp`);
    expect(after.cards[0].storedImage).toBe(true);
    // A source the worker has not stored keeps its existing delivery.
    expect(after.cards[1].imageSrc).toBe("https://cdn.shopify.com/s/files/1/2/live.jpg");
    expect(after.cards[1].storedImage).toBeUndefined();
    // A card with no source is untouched (the category illustration stays).
    expect(after.cards[2].imageSrc).toBeUndefined();
    expect(after.imageWeightBytes).toBe(2400);
  });

  it("leaves the view untouched when the catalog is unavailable or has nothing stored", async () => {
    const before = view([card({ imageSrc: "https://cdn.example.com/a.jpg", imageSourceUrl: "https://cdn.example.com/a.jpg" })]);
    expect(await withStoredImages(before, { db: null })).toBe(before);
    expect(await withStoredImages(before, { db })).toBe(before);
  });
});

describe("P1.6 — the catalog search path reports its image weight too", () => {
  it("sums the weight of a card that already carries a /img/ rendition URL", async () => {
    const sha = "e".repeat(32);
    await storedImage(blinkId, "https://cdn.shopify.com/s/files/1/2/catalog.jpg", sha);
    const before = view([card({ imageSrc: `/img/${sha}-320.webp` })]);
    const after = await withStoredImages(before, { db });
    expect(after.cards[0].imageSrc).toBe(`/img/${sha}-320.webp`);
    expect(after.cards[0].storedImage).toBe(true);
    expect(after.imageWeightBytes).toBe(2400);
  });

  it("recognises only the /img/<sha>-<w>.webp shape", async () => {
    expect(storedImageOf(`/img/${"a".repeat(32)}-640.webp`)).toEqual({ sha: "a".repeat(32), width: 640 });
    expect(storedImageOf("/api/image?u=x")).toBeNull();
    expect(storedImageOf("https://cdn.example.com/a.jpg")).toBeNull();
    expect(storedImageOf(undefined)).toBeNull();
  });
});

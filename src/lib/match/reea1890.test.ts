/**
 * REEA-1890 — the join gate must separate the same shelf from the same
 * sellable unit. These are the board's live wrong merges (2026-12-09):
 *
 *  - Bose QuietComfort Ultra Headphones, Earbuds and "Gen 2" were one product;
 *  - a Tecno Spark 50 4G and its 5G twin were one product;
 *  - a ProBook DOS and a Win 11 Pro listing were one product;
 *  - a perfume and its three-piece gift set were one product;
 *  - an ASUS Ryzen and an Intel SKU were one product;
 *  - gift cards of 50 and 500 were one product;
 *  - a speaker and a wireless mouse were one product;
 *  - the owner's Ugreen headphone ("… HP202 White") shared a card with a
 *    Tangle Teezer brush that reduced to the same brand + colour.
 *
 * The last block proves the other direction: a spec one listing merely omits
 * (a "5G" tail, a console's "1 TB / AMD Ryzen" chrome) must NOT split the same
 * model across stores.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { matchAttributes, sameSkuForCatalog } from "./attributes";
import { hasModelEvidence, variantAxesConflict, variantAxesOf } from "./variant";

let db: PgliteDb;
let blinkId: string;
let quadraId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue, matcher_state restart identity cascade",
  );
  blinkId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  quadraId = (
    await upsertRetailer(db, {
      slug: "quadra",
      name: "Quadra",
      baseUrl: "https://quadrastores.com",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

function separate(a: string, b: string): void {
  expect(variantAxesConflict(variantAxesOf(a), variantAxesOf(b)), `${a} / ${b}`).toBe(true);
  expect(sameSkuForCatalog(matchAttributes(a), matchAttributes(b)), `${a} / ${b}`).toBe(false);
}

describe("pack, set and connector are sellable-unit axes", () => {
  it("separates a single unit from a stated multipack", () => {
    separate("Coca Cola Can 330ml", "Coca Cola Can 330ml 6 Pack");
    separate("Pepsi Can 330ml", "Pepsi Can 330ml x 24");
    separate("Nivea Soft Cream 200ml", "Nivea Soft Cream 200ml Pack of 3");
    separate("24 cans", "Water Can 330ml");
  });

  it("reads the Arabic pack words and digits first", () => {
    expect(variantAxesOf("٢٤ حبة ماء").packSize).toBe("24");
    expect(variantAxesOf("عبوة 6 × 330 مل").packSize).toBe("6");
    separate("٢٤ حبة ماء", "ماء 330 مل");
    expect(variantAxesOf("ماء 24 حبة").packSize).toBe("24");
  });

  it("does not read a model noun as a pack count", () => {
    expect(variantAxesOf("HONOR Pad 20 Tablet").packSize).toBe("");
    expect(variantAxesOf("Samsung Galaxy Note 20 Ultra 256GB").packSize).toBe("");
    expect(
      sameSkuForCatalog(
        matchAttributes("HONOR Pad 20 Tablet 128GB"),
        matchAttributes("HONOR Pad 20 Tablet 128 GB"),
      ),
    ).toBe(true);
  });

  it("separates a bottle from its three-piece gift set", () => {
    separate("Afnan Supremacy Silver EDP 100ml", "Afnan Supremacy Silver EDP 100ml 3-pc Set");
    separate("Legend Eau De Toilette - 100ml", "Legend Eau de Toilette Set - 3 pcs");
    expect(variantAxesOf("Afnan Supremacy Silver EDP 100ml 3-pc Set").set).toBe(true);
    expect(variantAxesOf("Afnan Supremacy Silver EDP 100ml").set).toBe(false);
  });

  it("separates Lightning from USB-C", () => {
    separate("Apple AirPods Pro 2 Lightning", "Apple AirPods Pro 2 USB-C");
    // One side states the connector and the other does not: unknown is not
    // the same, so the pair is refused.
    separate("Apple AirPods Pro 2 USB-C", "Apple AirPods Pro 2");
    expect(variantAxesOf("Apple AirPods Pro 2 USB-C").connector).toBe("usb-c");
    expect(variantAxesOf("Apple AirPods Pro 2 Lightning").connector).toBe("lightning");
    // A device that merely lists its ports is not stating its connector.
    expect(
      variantAxesOf("Sony PlayStation 5 (PS5) Slim Disc Edition - 1 TB / USB-C / USB-A / White").connector,
    ).toBe("");
  });
});

describe("network, OS, CPU, generation, form and denomination", () => {
  it("separates 4G from 5G", () => {
    separate("Tecno Spark 50 4G", "Tecno Spark 50 5G");
    expect(variantAxesOf("Tecno Spark 50 4G").network).toBe("4g");
    expect(variantAxesOf("Tecno Spark 50 5G").network).toBe("5g");
  });

  it("separates DOS from Windows", () => {
    separate("HP ProBook 4 G1i DOS", "HP ProBook 4 G1i Win 11 Pro");
    expect(variantAxesOf("HP ProBook 4 G1i DOS").os).toBe("dos");
    expect(variantAxesOf("HP ProBook 4 G1i Win 11 Pro").os).toBe("windows");
  });

  it("separates the CPU families", () => {
    separate("ASUS ROG Strix G16 Ryzen 9", "ASUS ROG Strix G16 G615JHR Intel");
    expect(variantAxesOf("ASUS ROG Strix G16 Ryzen 9").cpu).toBe("amd");
    expect(variantAxesOf("ASUS ROG Strix G16 G615JHR Intel").cpu).toBe("intel");
  });

  it("separates a model generation and a Pro model", () => {
    separate("Bose QuietComfort Ultra Headphones", "Bose QuietComfort Ultra Headphones Gen 2");
    separate("Bose QuietComfort Ultra Earbuds", "Bose QuietComfort Ultra Earbuds Gen 2");
    expect(variantAxesOf("Bose QuietComfort Ultra Headphones Gen 2").generation).toBe("gen2");
    expect(variantAxesOf("Apple AirPods Pro 2 USB-C").generation).toBe("pro");
  });

  it("separates a headphone, an earbud and a speaker from a mouse", () => {
    separate("Bose QuietComfort Ultra Headphones", "Bose QuietComfort Ultra Earbuds");
    separate("S620 Portable Wireless Speaker", "Portable Wireless Mouse");
    expect(variantAxesOf("Bose QuietComfort Ultra Headphones").form).toBe("headphones");
    expect(variantAxesOf("Bose QuietComfort Ultra Earbuds").form).toBe("earbuds");
  });

  it("separates gift-card denominations", () => {
    separate("WHITES Gift Card 50 SAR", "WHITES Gift Card 500 SAR");
    separate("Uber Voucher 20 SAR", "Uber Voucher 200 SAR");
    expect(variantAxesOf("WHITES Gift Card 50 SAR").denomination).toBe("50sar");
    expect(variantAxesOf("WHITES Gift Card 500 SAR").denomination).toBe("500sar");
  });
});

describe("no model evidence is not identity", () => {
  it("does not join two different titles that reduce to the same brand and colour", () => {
    const a = "UGREEN HITUNE MAX5 HP202 WHITE";
    const b = "Tangle Teezer BS-HP-010316 - White";
    expect(hasModelEvidence(matchAttributes(a).axes)).toBe(false);
    expect(hasModelEvidence(matchAttributes(b).axes)).toBe(false);
    expect(sameSkuForCatalog(matchAttributes(a), matchAttributes(b))).toBe(false);
  });

  it("still joins two spellings of the same title", () => {
    expect(
      sameSkuForCatalog(
        matchAttributes("UGREEN HITUNE MAX5 HP202 WHITE"),
        matchAttributes("UGREEN HITUNE MAX5 HP202 White"),
      ),
    ).toBe(true);
  });
});

describe("a spec one listing merely omits must not split the same model", () => {
  it("keeps the iPhone 17 Pro card across a 5G tail", () => {
    expect(
      sameSkuForCatalog(
        matchAttributes('Apple iPhone 17 Pro 6.3" 256GB - Cosmic Orange'),
        matchAttributes('Apple iPhone 17 Pro - 256 GB / Cosmic Orange / 5G / 6.3" / Middle East Version'),
      ),
    ).toBe(true);
  });

  it("keeps the PS5 Slim Disc card across its spec chrome", () => {
    expect(
      sameSkuForCatalog(
        matchAttributes("Sony PlayStation 5 (PS5) Slim - Disc Console"),
        matchAttributes(
          "Sony PlayStation 5 (PS5) Slim Disc Edition - Amd Ryzen Zen 2 / 16 GB / 1 TB / USB-C / USB-A / White",
        ),
      ),
    ).toBe(true);
  });
});

function raw(title: string, overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: `item:${title.slice(0, 24)}`,
    sourceUrl: "https://retailer.example/product",
    title,
    brand: undefined,
    identities: [],
    imageUrls: [],
    priceKwd: "10.000",
    inStock: true,
    fetchedAt: new Date("2026-12-09T09:00:00Z"),
    ...overrides,
  };
}

async function store(retailerId: string, item: RawProduct) {
  const run = await startRun(db, retailerId, "full");
  return storeRawProduct(db, { retailerId, runId: run }, item);
}

describe("resolve — the live wrong merges stay apart end to end", () => {
  it("keeps a 6-pack off the single can's card", async () => {
    const single = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    expect(pack.productId).not.toBe(single.productId);
    expect(pack.productCreated).toBe(true);
  });

  it("keeps the perfume bottle off its gift set's card", async () => {
    const bottle = await store(blinkId, raw("Afnan Supremacy Silver EDP 100ml", { priceKwd: "8.500" }));
    const set = await store(quadraId, raw("Afnan Supremacy Silver EDP 100ml 3-pc Set", { priceKwd: "8.900" }));
    expect(set.productId).not.toBe(bottle.productId);
  });

  it("keeps the 4G Spark 50 off the 5G card", async () => {
    const four = await store(blinkId, raw("Tecno Spark 50 4G", { priceKwd: "41.900" }));
    const five = await store(quadraId, raw("Tecno Spark 50 5G", { priceKwd: "49.900" }));
    expect(five.productId).not.toBe(four.productId);
  });

  it("keeps the Lightning AirPods off the USB-C card", async () => {
    const lightning = await store(blinkId, raw("Apple AirPods Pro 2 Lightning", { priceKwd: "59.900" }));
    const usbc = await store(quadraId, raw("Apple AirPods Pro 2 USB-C", { priceKwd: "69.900" }));
    expect(usbc.productId).not.toBe(lightning.productId);
  });

  it("still joins the same iPhone across stores when one omits the 5G tail", async () => {
    const orange = await store(blinkId, raw('Apple iPhone 17 Pro 6.3" 256GB - Cosmic Orange'));
    const tail = await store(
      quadraId,
      raw('Apple iPhone 17 Pro - 256 GB / Cosmic Orange / 5G / 6.3" / Middle East Version'),
    );
    expect(tail.productId).toBe(orange.productId);
    expect(tail.productMatched).toBe(true);
  });
});

describe("airflow and the packing medium are sellable-unit axes", () => {
  it("separates two fan airflow ratings", () => {
    const a = matchAttributes("Panasonic Ventilating Fan 8 Inch 262 CFM - White");
    const b = matchAttributes("Panasonic Ventilating Fan 8 Inch 318 CFM");
    expect(a.axes.capacity).toBe("262cfm");
    expect(b.axes.capacity).toBe("318cfm");
    expect(sameSkuForCatalog(a, b)).toBe(false);
  });

  it("separates tuna in water, in sunflower oil and in olive oil", () => {
    const water = matchAttributes("Americana White Meat Tuna in Water 185 g");
    const sunflower = matchAttributes("Americana White Meat Tuna in Sunflower Oil 185 g");
    const olive = matchAttributes("Americana White Meat Tuna in Olive Oil 185 g");
    expect(water.axes.edition).toBe("water");
    expect(sunflower.axes.edition).toBe("sunflower");
    expect(olive.axes.edition).toBe("olive");
    expect(sameSkuForCatalog(water, sunflower)).toBe(false);
    expect(sameSkuForCatalog(sunflower, olive)).toBe(false);
    expect(
      sameSkuForCatalog(
        matchAttributes("Americana White Meat Tuna in Sunflower Oil 185 g"),
        matchAttributes("Americana White Meat Tuna In Sunflower Oil 185G"),
      ),
    ).toBe(true);
  });
});

describe("a game credit amount is a denomination", () => {
  it("separates CARROM coin packs", () => {
    const small = matchAttributes("CARROM Gold CARD 40000 Coin International");
    const large = matchAttributes("CARROM Gold CARD 3700000 Coin International");
    expect(small.axes.denomination).toBe("40000coin");
    expect(large.axes.denomination).toBe("3700000coin");
    expect(sameSkuForCatalog(small, large)).toBe(false);
    expect(
      sameSkuForCatalog(
        matchAttributes("Carrom Gold 40000 Coin Global - Delivered by Whatsapp & Email"),
        matchAttributes("CARROM Gold CARD 40000 Coin International"),
      ),
    ).toBe(true);
  });
});

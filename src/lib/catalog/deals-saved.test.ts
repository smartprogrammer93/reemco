import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readDeals } from "@/lib/catalog/deals-read";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import type { ProductIdentity } from "@/lib/retailers/types";

/**
 * REEA-1842 — the deals shelf ranks by KWD saved, not by percentage, and the
 * Home strip hides savings under KD 3. A 50 % drop on a KD 4 case is KD 2 and
 * must sit below a KD 70 phone drop; at equal savings a two-store product
 * leads a one-store product.
 */
let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const NOW = new Date("2026-12-20T12:00:00Z");

const PHONE: ProductIdentity[] = [{ kind: "mpn", value: "PHONE-A", scope: "global" }];
const CASE: ProductIdentity[] = [{ kind: "mpn", value: "CASE-A", scope: "global" }];
const PIXEL: ProductIdentity[] = [{ kind: "mpn", value: "PIXEL-B", scope: "global" }];
const GALAXY: ProductIdentity[] = [{ kind: "mpn", value: "GALAXY-C", scope: "global" }];

async function drop(input: {
  retailerId: string;
  externalId: string;
  sourceUrl: string;
  identities: ProductIdentity[];
  title: string;
  was: string;
  now: string;
}): Promise<void> {
  await store(
    catalog,
    input.retailerId,
    rawItem({
      externalId: input.externalId,
      sourceUrl: input.sourceUrl,
      identities: input.identities,
      title: input.title,
      priceKwd: input.was,
      fetchedAt: daysBefore(NOW, 5),
    }),
  );
  await store(
    catalog,
    input.retailerId,
    rawItem({
      externalId: input.externalId,
      sourceUrl: input.sourceUrl,
      identities: input.identities,
      title: input.title,
      priceKwd: input.now,
      fetchedAt: daysBefore(NOW, 1),
    }),
  );
}

async function seed(): Promise<void> {
  // KD 70 saved on a phone.
  await drop({
    retailerId: catalog.blinkId,
    externalId: "blink-honor",
    sourceUrl: "https://blink.com.kw/products/honor-magic-9",
    identities: PHONE,
    title: "Honor Magic 9",
    was: "349.000",
    now: "279.000",
  });
  // 50 % off a KD 4 case: KD 2 saved, a bigger percentage and a smaller win.
  await drop({
    retailerId: catalog.quadraId,
    externalId: "quadra-case",
    sourceUrl: "https://quadrastores.com/products/case",
    identities: CASE,
    title: "Silicone Phone Case",
    was: "4.000",
    now: "2.000",
  });
  // Equal KD 5 saving: two stores beat one.
  for (const retailerId of [catalog.blinkId, catalog.quadraId]) {
    await drop({
      retailerId,
      externalId: `${retailerId}-pixel`,
      sourceUrl: "https://shop.example/pixel-9",
      identities: PIXEL,
      title: "Google Pixel 9",
      was: "109.000",
      now: "104.000",
    });
  }
  await drop({
    retailerId: catalog.luluId,
    externalId: "lulu-galaxy",
    sourceUrl: "https://lulukuwait.com/product/galaxy-s25",
    identities: GALAXY,
    title: "Samsung Galaxy S25",
    was: "109.000",
    now: "104.000",
  });
}

describe("deals ranking by KWD saved", () => {
  it("puts a KD 70 phone drop above a 50 % case drop", async () => {
    await seed();
    const deals = await readDeals(catalog.db, { now: NOW });
    const phone = deals.drops.findIndex((row) => row.product.titleEn === "Honor Magic 9");
    const phoneCase = deals.drops.findIndex((row) => row.product.titleEn === "Silicone Phone Case");
    expect(phone).toBeGreaterThanOrEqual(0);
    expect(phoneCase).toBeGreaterThan(phone);
    expect(deals.drops[phone].savedKwd).toBe("70.000");
    expect(deals.drops[phoneCase].savedKwd).toBe("2.000");
    expect(deals.drops[phoneCase].dropPercent).toBe(50);
  });

  it("prefers the multi-store product at equal savings", async () => {
    await seed();
    const deals = await readDeals(catalog.db, { now: NOW });
    const pixel = deals.drops.findIndex((row) => row.product.titleEn === "Google Pixel 9");
    const galaxy = deals.drops.findIndex((row) => row.product.titleEn === "Samsung Galaxy S25");
    expect(pixel).toBeGreaterThanOrEqual(0);
    expect(deals.drops[pixel].storeCount).toBe(2);
    expect(deals.drops[galaxy].storeCount).toBe(1);
    expect(pixel).toBeLessThan(galaxy);
  });

  it("hides savings under KD 3 from the Home strip", async () => {
    await seed();
    const home = await readDeals(catalog.db, { now: NOW, minSavedKwd: 3 });
    expect(home.drops.some((row) => row.product.titleEn === "Silicone Phone Case")).toBe(false);
    expect(home.drops.some((row) => row.product.titleEn === "Honor Magic 9")).toBe(true);
  });
});

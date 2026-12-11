/**
 * REEA-1890 item 4 — a card's "from" price and the stores named under it are
 * the same offer. The review caught "Apple EarPods — from KD 5.500 — Alpha
 * Store · Astore +7", where KD 5.500 was Zayoom and the two named stores were
 * the row's most expensive.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readDepartmentShowcase } from "@/lib/catalog/departments-read";
import { readCategory } from "@/lib/catalog/categories-read";
import { readStore } from "@/lib/catalog/store-read";
import { readCardPaints } from "@/lib/category/paint";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";

const NOW = new Date();

describe("a card names the stores at its shown price", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const title = "Apple EarPods with Lightning Connector";
    const identity = [{ kind: "mpn" as const, value: "EARPODS-LIGHTNING", scope: "global" as const }];
    const write = (retailerId: string, externalId: string, priceKwd: string) =>
      store(
        catalog,
        retailerId,
        rawItem({
          externalId,
          sourceUrl: `https://retailer.example/${externalId}`,
          title,
          brand: "Apple",
          categorySlug: "phones",
          identities: identity,
          priceKwd,
          inStock: true,
          fetchedAt: NOW,
        }),
      );
    // The cheapest offer is Lulu; the two named on the old card were the most
    // expensive stores on the row.
    await write(catalog.blinkId, "earpods-blink", "8.900");
    await write(catalog.quadraId, "earpods-quadra", "8.000");
    await write(catalog.luluId, "earpods-lulu", "5.500");
  });

  afterAll(async () => {
    await catalog.db.close();
  });

  it("names the store at the from price on the home showcase card", async () => {
    const showcase = await readDepartmentShowcase(catalog.db, { now: NOW, perDepartment: 24 });
    const card = showcase.find((row) => row.titleEn.includes("EarPods"));
    expect(card).toBeTruthy();
    expect(card!.fromPriceKwd).toBe("5.500");
    expect(card!.storeCount).toBe(3);
    expect(card!.storeNames).toEqual(["Lulu"]);
  });

  it("names the store at the from price on the category card", async () => {
    // The ingester resolves the shelf from the title, so read the category the
    // product actually landed in rather than the source path.
    const { rows } = await catalog.db.query<{ slug: string }>(
      `select c.slug from products p join categories c on c.id = p.category_id
        where p.title_en like 'Apple EarPods%' limit 1`,
    );
    const category = await readCategory(catalog.db, rows[0].slug, { now: NOW });
    const card = category?.products.find((row) => row.titleEn.includes("EarPods"));
    expect(card).toBeTruthy();
    expect(Number(card!.lowestTotalKwd)).toBe(5.5);
    expect(card!.stores).toEqual(["Lulu"]);
  });

  it("names the store at the from price on a store page card", async () => {
    const blink = await readStore(catalog.db, "blink", { now: NOW });
    const card = blink?.products.find((row) => row.titleEn.includes("EarPods"));
    expect(card).toBeTruthy();
    // The listing read carries no store names; the page reads them for the
    // cards it paints (lib/category/paint.ts).
    expect(card!.stores).toEqual([]);
    const paints = await readCardPaints(catalog.db, [card!.id], NOW);
    expect(paints.stores.get(card!.id)).toEqual(["Lulu"]);
  });
});

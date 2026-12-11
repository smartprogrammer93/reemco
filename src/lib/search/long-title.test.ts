/**
 * A product the shopper named by its full title must answer with its card.
 *
 * The catalog can hold a live product page whose only offer is out of stock,
 * size-unconfirmed or older than the 48 h freshness window. The results shelf
 * used to answer those titles with "No matches" because it only served fresh
 * in-stock rows. These cases pin the class: the exact card is on the first
 * results page and its price and store count match the product page.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { readProduct } from "@/lib/catalog/product-read";
import { buildResultsView, parseResultsParams } from "@/lib/results/view";
import { searchCatalog } from "./catalog-search";
import { catalogSnapshot } from "./catalog-results";
import { buildSearchQuery } from "./query";

const NOW = new Date("2026-12-06T12:00:00Z");

interface Case {
  title: string;
  slug: string;
  categorySlug: string;
  priceKwd: string;
  inStock: boolean;
  variantUnconfirmed?: boolean;
  stale?: boolean;
  identities?: { kind: "mpn" | "gtin"; value: string; scope: "global" }[];
}

const CASES: readonly Case[] = [
  {
    title: "Elgato Facecam Pro webcam 3840 x 2160 pixels USB-C Black 10WAB9901",
    slug: "elgato-facecam-pro-webcam-3840-x-2160-pixels-usb-c-black-10wab9901",
    categorySlug: "gaming",
    priceKwd: "118.900",
    inStock: false,
    identities: [{ kind: "mpn", value: "10WAB9901", scope: "global" }],
  },
  {
    title: "Drawstring Back Flap Pocket Pants - Grey 328-WTKB152290",
    slug: "drawstring-back-flap-pocket-pants-grey-328-wtkb152290",
    categorySlug: "fashion",
    priceKwd: "55.000",
    inStock: true,
    variantUnconfirmed: true,
    identities: [{ kind: "mpn", value: "WTKB152290", scope: "global" }],
  },
  {
    title: "Cali Penny Slip-Ons - Grey 1092174",
    slug: "cali-penny-slip-ons-grey-1092174",
    categorySlug: "shoes",
    priceKwd: "30.500",
    inStock: true,
    variantUnconfirmed: true,
  },
  {
    title: "DXRacer EL-1140 Lifting Hydraulic Gaming Desk – Black",
    slug: "dxracer-el-1140-lifting-hydraulic-gaming-desk-black",
    categorySlug: "gaming",
    priceKwd: "139.000",
    inStock: false,
    identities: [{ kind: "mpn", value: "EL-1140", scope: "global" }],
  },
  {
    title: "Mancera Wild Rose Oud Edp For Unisex 120 ML",
    slug: "mancera-wild-rose-oud-edp-for-unisex-120-ml",
    categorySlug: "beauty",
    priceKwd: "27.900",
    inStock: false,
  },
  {
    // The catalog's brand field is empty, but the title carries the curated
    // brand "Msi": a brand-qualified query must not drop the exact product.
    title: "Msi HS01 Headset Stand",
    slug: "msi-hs01-headset-stand",
    categorySlug: "gaming",
    priceKwd: "13.000",
    inStock: true,
    identities: [{ kind: "mpn", value: "HS01", scope: "global" }],
  },
  {
    title: "Nokia 215 Dual SIM Black 64 MB RAM 128 MB 4G - Middle East Version",
    slug: "nokia-215-dual-sim-black-64-mb-ram-128-mb-4g-middle-east-version",
    categorySlug: "phones",
    priceKwd: "9.900",
    inStock: true,
    stale: true,
  },
];

describe("a full product title answers with the product card", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    for (const entry of CASES) {
      await store(catalog, catalog.blinkId, rawItem({
        externalId: entry.slug,
        sourceUrl: `https://blink.com.kw/products/${entry.slug}`,
        title: entry.title,
        brand: "",
        categorySlug: entry.categorySlug,
        priceKwd: entry.priceKwd,
        inStock: entry.inStock,
        fetchedAt: entry.stale ? daysBefore(NOW, 5) : NOW,
        ...(entry.variantUnconfirmed ? { variantUnconfirmed: true } : {}),
        // Every fixture gets its own identity; the matcher must not fold two
        // unrelated titles through the helper's default MPN.
        identities: entry.identities ?? [{ kind: "mpn", value: entry.slug.toUpperCase(), scope: "global" }],
      }));
    }
  }, 120_000);

  afterAll(async () => {
    await catalog?.db.close();
  });

  it("reads a dimension the tokenizer joined as two words", () => {
    const query = buildSearchQuery("Elgato Facecam Pro webcam 3840 x 2160 pixels USB-C Black 10WAB9901");
    // "3840 x 2160" is a dimension; the catalog document keeps "x 2160", so
    // the joined "x2160" must not be the only reading.
    expect(query.tsquery).toContain("2160:*");
    expect(query.tsquery).toContain("x:*");
  });

  it.each(CASES)("serves the exact card for $title", async (entry) => {
    const result = await searchCatalog(catalog.db, { query: entry.title, now: NOW });
    const product = result.products.find((candidate) => candidate.titleEn === entry.title);
    expect(product).toBeDefined();
    // The acceptance names the FIRST results page.
    expect(result.products.slice(0, 12).some((candidate) => candidate.titleEn === entry.title)).toBe(true);
    const slug = product!.slug;

    const view = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ q: entry.title }, false),
      "en",
      NOW.getTime(),
    );
    const card = view.cards.find((candidate) => candidate.href.includes(slug));
    expect(card).toBeDefined();

    const detail = await readProduct(catalog.db, slug, { now: NOW });
    expect(detail).not.toBeNull();
    // The product page quotes the buybox offer, else the first non-suspect row
    // when the buybox has no fresh in-stock offer. The card must quote the same
    // figure and the same store set.
    const pdpOffer = detail!.offers.find((offer) => offer.id === detail!.bestOfferId)
      ?? detail!.offers.find((offer) => !offer.suspect);
    expect(pdpOffer).toBeDefined();
    expect(card!.price).toBe(Number(pdpOffer!.totalKwd));
    expect(card!.storeCount).toBe(detail!.storeCount);
    expect(card!.outOfStock).toBe(!entry.inStock);
  });
});

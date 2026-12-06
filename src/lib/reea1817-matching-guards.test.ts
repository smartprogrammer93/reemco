/**
 * REEA-1817 (Recovery Plan §3.3 items 3–4) — the Maggi/air-fryer class.
 *
 * Acceptance vectors measured on the served build `02a1e7a`:
 *  - `/results?q=air fryer` card 1 "Black+Decker AF3500 Air Fryer" listed the
 *    Sultan Center Maggi seasoning at KD 0.450 in the main offers list and
 *    linked to `/product/maggi-air-fryer-hot-buffalo-mix`;
 *  - `/results?q=nivea cream` "Samsung Galaxy Watch 9 40mm Cream" carried the
 *    Yousifi Z Flip KD 309.900 and Z Fold KD 502.900 phone offers.
 *
 * This file pins the guards that fix both: the multi-word brand lockup, the
 * model-number identity, the category guard on every merge/fold, and the
 * price-outlier bucket (an offer >60% below the card median leaves the main
 * offer list).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const cacheDir = mkdtempSync(join(tmpdir(), "reemco-reea1817-test-"));
process.env.COLLECT_CACHE_DIR = cacheDir;

const { canonicalFields, mergeCompatible, productSlugFor } = await import(
  "@/lib/collect/canonical-product"
);
const { categoryGuardAllows, deviceCategoryOf } = await import(
  "@/lib/collect/category-guard"
);
const { groupHits, groupHitsCandidates } = await import("@/lib/collect/live-search");
const { visibleShelfOffers } = await import("@/lib/results-offers");
const { HOME_MARKET } = await import("@/lib/market");
const { isPossibleMismatchOffer } = await import("@/lib/sanity-verdict");
const { resetPricePlausibilityForTests } = await import(
  "@/lib/collect/price-plausibility"
);

const BLACK_AF3500 = "Black+Decker AF3500 Air Fryer";
const BLACK_AF7010 = "Black+Decker AF7010 Air Fryer";
const MAGGI_HOT = "Maggi Air Fryer Hot Buffalo Mix 65 g";
const MAGGI_FAJITA = "Maggi Air Fryer Mexican Fajita Seasoning Mix 30 g";
const WATCH = "Samsung Galaxy Watch 9 40mm Cream";
const Z_FLIP = "Samsung Galaxy Z Flip7 256 GB Cream";
const Z_FOLD = "Samsung Galaxy Z Fold7 256 GB Cream";

function hit(merchant: string, title: string, price: number, url: string) {
  return {
    merchant,
    title,
    price,
    currency: "KWD",
    url,
    inStock: true,
    country: "KW" as const,
    collectedAt: "2026-12-06T07:50:00.000Z",
  };
}

beforeEach(() => {
  resetPricePlausibilityForTests(cacheDir);
});

describe("Black+Decker identity", () => {
  it("reads the two-word lockup as the brand, keeps the model number and never borrows a neighbour's slug", () => {
    const fields = canonicalFields(BLACK_AF3500);
    expect(fields.brand).toBe("blackdecker");
    expect(fields.modelNumber).toBe("af3500");
    const slug = productSlugFor(fields);
    expect(slug.startsWith("blackdecker-af3500")).toBe(true);
    expect(slug.startsWith("maggi")).toBe(false);
  });

  it("does not fold the air fryer into the Maggi seasoning group", () => {
    const black = canonicalFields(BLACK_AF3500);
    const maggi = canonicalFields(MAGGI_HOT);
    expect(categoryGuardAllows(BLACK_AF3500, MAGGI_HOT)).toBe(true); // same aisle
    expect(mergeCompatible(black, maggi)).toBe(false); // identity refuses
    expect(mergeCompatible(black, canonicalFields(MAGGI_FAJITA))).toBe(false);
    expect(mergeCompatible(canonicalFields(BLACK_AF3500), canonicalFields(BLACK_AF7010))).toBe(
      false,
    );
  });

  it("keeps the two Black+Decker models on separate cards, neither resolving to a Maggi slug", () => {
    const { products: shelf, candidates } = groupHitsCandidates(
      "air fryer",
      [
        hit("Sultan Center", MAGGI_HOT, 0.45, "https://www.sultan-center.com/product/maggi-air-fryer-hot-buffalo-mix-65-g"),
        hit("Wibi", BLACK_AF3500, 13.9, "https://wibi.com.kw/products/black-decker-af3500-air-fryer"),
        hit("Lulu Hypermarket", "Black+Decker AerOfry 7-in-1 8L Digital Air Fryer SAF80W", 24.9, "https://gcc.luluhypermarket.com/en-kw/black-decker-saf80w/p/2346908/"),
        hit("Yousifi", BLACK_AF7010, 24.9, "https://best.com.kw/en/All-Categories/Black%2BDecker-Air-Fryer-AF7010/p/AF7010"),
      ],
      false,
      "en",
      false,
    );
    const products = [...shelf, ...candidates];
    const airFryer = products.find((p) => p.title === BLACK_AF3500);
    expect(airFryer).toBeTruthy();
    expect(airFryer!.productId.startsWith("blackdecker-af3500")).toBe(true);
    expect(airFryer!.offers.some((o) => o.merchant === "Sultan Center")).toBe(false);
    // The seasoning card is its own card, not the air fryer's.
    const maggiCard = products.find((p) => p.offers.some((o) => o.merchant === "Sultan Center"));
    expect(maggiCard).toBeTruthy();
    expect(maggiCard!.title).toBe(MAGGI_HOT);
    expect(maggiCard!.productId).not.toBe(airFryer!.productId);
  });
});

describe("category guard", () => {
  it("names the watch and phone aisles and refuses to merge them", () => {
    expect(deviceCategoryOf(WATCH)).toBe("smartwatch");
    expect(deviceCategoryOf(Z_FLIP)).toBe("phones-tablets");
    expect(deviceCategoryOf(Z_FOLD)).toBe("phones-tablets");
    expect(categoryGuardAllows(WATCH, Z_FLIP)).toBe(false);
    expect(categoryGuardAllows(Z_FLIP, Z_FOLD)).toBe(true);
  });

  it("never folds the phone groups into the Galaxy Watch card", () => {
    const products = groupHits(
      "nivea cream",
      [
        hit("Yousifi", WATCH, 109.9, "https://best.com.kw/en/All-Categories/Samsung-Galaxy-Watch-9-40mm-Bluetooth---Cream/p/SM-L340NZEAMEA-SG"),
        hit("Yousifi", Z_FLIP, 309.9, "https://best.com.kw/en/All-Categories/Samsung-Galaxy-Z-Flip7-256GB-Cream/p/SM-F766BZEAMEA"),
        hit("Yousifi", Z_FOLD, 502.9, "https://best.com.kw/en/All-Categories/Samsung-Galaxy-Z-Fold7-256GB-Cream/p/SM-F966BZEAMEA"),
      ],
      false,
      "en",
      false,
    );
    const watch = products.find((p) => p.title === WATCH);
    expect(watch).toBeTruthy();
    expect(watch!.offers.map((o) => o.price)).toEqual([109.9]);
    expect(watch!.offers.some((o) => o.price === 309.9 || o.price === 502.9)).toBe(false);
  });
});

describe("price-outlier bucket", () => {
  const card: import("@/types/product").NormalizedProduct = {
    productId: "blackdecker-af3500-air",
    title: BLACK_AF3500,
    brand: "Black+Decker",
    offers: [
      {
        merchant: "Sultan Center",
        price: 0.45,
        currency: "KWD",
        url: "https://www.sultan-center.com/product/black-decker-af3500",
        inStock: true,
        collectedAt: "2026-12-06T07:50:00.000Z",
        sanity: { status: "flagged", reason: "below_market_median", ratioToMedian: 0.015 },
      },
      {
        merchant: "Wibi",
        price: 13.9,
        currency: "KWD",
        url: "https://wibi.com.kw/products/black-decker-af3500-air-fryer",
        inStock: true,
        collectedAt: "2026-12-06T07:45:00.000Z",
        sanity: { status: "ok", ratioToMedian: 0.46 },
      },
      {
        merchant: "Lulu Hypermarket",
        price: 24.9,
        currency: "KWD",
        url: "https://gcc.luluhypermarket.com/en-kw/black-decker/p/2346908/",
        inStock: true,
        collectedAt: "2026-12-06T07:50:00.000Z",
        sanity: { status: "ok", ratioToMedian: 0.83 },
      },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
  };

  it("keeps the 0.450 offer out of the main list and in the hidden bucket", () => {
    const projection = visibleShelfOffers(card, HOME_MARKET);
    expect(projection.all.some((o) => o.price === 0.45)).toBe(false);
    expect(projection.rows.some((o) => o.price === 0.45)).toBe(false);
    expect(projection.cardRows.some((o) => o.price === 0.45)).toBe(false);
    expect(projection.mismatch.map((o) => o.price)).toEqual([0.45]);
    expect(projection.best?.price).toBe(13.9);
    expect(isPossibleMismatchOffer(projection.mismatch[0])).toBe(true);
  });
});

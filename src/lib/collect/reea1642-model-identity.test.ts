/**
 * REEA-1642 — cross-retailer identity on the model number.
 *
 * The two titles below are the live Eureka / Yousifi spellings from the ticket
 * (frozen release candidate `329a2465f9b2`, `results?q=refrigerator`). Both
 * lanes answered with the same Samsung code and the same KD 549.9 price, but
 * the merge gate forked them into two single-retailer cards because the
 * canonical tuple had no slot for the manufacturer model number and the model
 * lines disagree at the first prose token (`sbs` vs `side`).
 *
 * Live-data fidelity: every value below is read from the fetched title — no
 * catalog row, no GTIN/EAN (the live offer schema carries neither).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalFields,
  canonicalKey,
  mergeCompatible,
  modelIdentityConflict,
} from "@/lib/collect/canonical-product";
import { groupHits, type SearchHit } from "@/lib/collect/live-search";

const EUREKA = "Samsung Refrigerator SBS 650L 23 C.F RS80F64GDTKW Inox";
const YOUSIFI = "Samsung Refrigerator Side By Side 650L, 23 CFT, Inox - RS80F64GDTKW";
const EUREKA_TWIN_CODE = "Samsung Refrigerator SBS 650L 23 C.F RS80F64GDTKX Inox";

function hit(over: Partial<SearchHit>): SearchHit {
  return {
    title: EUREKA,
    merchant: "Eureka",
    price: 549.9,
    currency: "KWD",
    url: "https://www.eureka.com.kw/products/details/264053",
    inStock: true,
    country: "KW",
    ...over,
  };
}

const TWIN_OFFERS: SearchHit[] = [
  hit({}),
  hit({
    title: YOUSIFI,
    merchant: "Yousifi",
    price: 549.9,
    url: "https://www.yousifi.com.kw/p/rs80f64gdtkw",
  }),
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("REEA-1642 — model number is read from the live title", () => {
  it("both retailer spellings expose the same normalized code and capacity", () => {
    const eureka = canonicalFields(EUREKA);
    const yousifi = canonicalFields(YOUSIFI);
    expect(eureka.modelNumber).toBe("rs80f64gdtkw");
    expect(yousifi.modelNumber).toBe("rs80f64gdtkw");
    // 650 L and 23 C.F / 23 CFT normalize to one spelling, so the appliance
    // capacity agrees instead of forking the pair.
    expect(eureka.capacity).toBe("23cft,650l");
    expect(yousifi.capacity).toBe(eureka.capacity);
    // The defect's cause: the prose around the code is still different.
    expect(eureka.modelLine).not.toBe(yousifi.modelLine);
  });

  it("canonicalKey keeps its shipped shape (slug stability for live PDP links)", () => {
    // The new slots deliberately do NOT join the key: adding them would
    // re-mint every slug. The merge gate is what folds the pair.
    expect(canonicalKey(EUREKA)).not.toContain("23cft");
    expect(canonicalKey(EUREKA)).toContain("rs80f64gdtkw");
  });
});

describe("REEA-1642 AC-1 — same model number, one comparison card", () => {
  it("the tuple folds the pair", () => {
    expect(mergeCompatible(canonicalFields(EUREKA), canonicalFields(YOUSIFI))).toBe(true);
  });

  it("groupHits renders ONE card carrying both retailers", () => {
    const products = groupHits("refrigerator", TWIN_OFFERS);
    expect(products).toHaveLength(1);
    expect(products[0].offers.map((o) => o.merchant).sort()).toEqual(["Eureka", "Yousifi"]);
  });

  it("AC-4 — no offer row is dropped and no price is altered", () => {
    const products = groupHits("refrigerator", TWIN_OFFERS);
    const rows = products[0].offers
      .map((o) => `${o.merchant}:${o.price}:${o.url}`)
      .sort();
    expect(rows).toEqual([
      "Eureka:549.9:https://www.eureka.com.kw/products/details/264053",
      "Yousifi:549.9:https://www.yousifi.com.kw/p/rs80f64gdtkw",
    ]);
  });

  it("AC-3 — the card's retailer count equals the rows it carries", () => {
    const products = groupHits("refrigerator", TWIN_OFFERS);
    expect(products[0].offers).toHaveLength(2);
    expect(new Set(products[0].offers.map((o) => o.merchant)).size).toBe(2);
  });
});

describe("REEA-1642 AC-2 — negative controls stay separate", () => {
  it("different storage tiers of one model never merge", () => {
    const small = canonicalFields("Samsung Galaxy Z Fold7 256GB Black");
    const large = canonicalFields("Samsung Galaxy Z Fold7 512GB Black");
    expect(small.storage).toBe("256gb");
    expect(large.storage).toBe("512gb");
    expect(mergeCompatible(small, large)).toBe(false);
  });

  it("same model code, different capacity: 5 kg vs 7 kg washing machines stay apart", () => {
    const five = canonicalFields("Wansa Washing Machine 5 kg WCT5000");
    const seven = canonicalFields("Wansa Washing Machine 7 kg WCT5000");
    expect(five.capacity).toBe("5kg");
    expect(seven.capacity).toBe("7kg");
    expect(mergeCompatible(five, seven)).toBe(false);
  });

  it("same code, different fridge capacity stays apart", () => {
    const big = canonicalFields("Samsung Refrigerator SBS 650L RS80F64GDTKW");
    const small = canonicalFields("Samsung Refrigerator SBS 550L RS80F64GDTKW");
    expect(mergeCompatible(big, small)).toBe(false);
  });

  it("different colour-suffixed codes stay apart and are reported as undecidable", () => {
    const kw = canonicalFields(EUREKA);
    const kx = canonicalFields(EUREKA_TWIN_CODE);
    expect(mergeCompatible(kw, kx)).toBe(false);
    expect(modelIdentityConflict(kw, kx)).toBe(true);
  });
});

describe("REEA-1642 AC-6 — an undecidable merge renders separate cards and is logged", () => {
  it("logs the conflicting codes and keeps two cards", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const products = groupHits("refrigerator", [
      hit({}),
      hit({
        title: EUREKA_TWIN_CODE,
        merchant: "Yousifi",
        price: 539.9,
        url: "https://www.yousifi.com.kw/p/rs80f64gdtkx",
      }),
    ]);
    expect(products).toHaveLength(2);
    const line = warn.mock.calls.map((call) => String(call[0])).find((text) => text.includes("[REEA-1642]"));
    expect(line).toBeDefined();
    expect(line).toContain("rs80f64gdtkw");
    expect(line).toContain("rs80f64gdtkx");
  });

  it("a decided difference (capacity) is not reported as ambiguous", () => {
    const big = canonicalFields("Samsung Refrigerator SBS 650L RS80F64GDTKW");
    const small = canonicalFields("Samsung Refrigerator SBS 550L RS80F64GDTKW");
    expect(modelIdentityConflict(big, small)).toBe(false);
  });
});

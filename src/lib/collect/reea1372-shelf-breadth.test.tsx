import "@/lib/collect/test-cache-dir";
/**
 * REEA-1372 — Kuwait-first result integrity for a category query.
 *
 * The served `q=washing machine` page painted six Alghanim Electronics cards
 * while Xcite (16 hits), Eureka (24), Danube Home (23) and Wibi (10) had
 * answered with real Kuwait washers. Root cause: the ranked head spent every
 * slot on the one retailer whose Arabic titles head-matched the category, so
 * the no-comparison shelf became a single-retailer catalogue.
 *
 * These pins hold the two halves of the fix:
 *  1. the no-comparison shelf deals its six slots across distinct retailers,
 *     in-market (KWD) retailers before cross-market-only ones — EN and AR;
 *  2. a zero-Kuwait page says "No Kuwait retailer answered." plainly instead
 *     of letting foreign rows stand in for the result set.
 */
import { describe, expect, it } from "vitest";
import { coverageLine } from "@/lib/collect/coverage";
import { groupHits, type SearchHit } from "@/lib/collect/live-search";
import CollectionStrip from "@/components/CollectionStrip";
import ResultsRail from "@/components/ResultsRail";
import { renderToStaticMarkup } from "react-dom/server";
import type { NormalizedProduct } from "@/types/product";

function hit(over: Partial<SearchHit>): SearchHit {
  const url = over.url ?? `https://example.test/${encodeURIComponent(over.title ?? "placeholder")}`;
  return {
    title: "placeholder",
    merchant: "Xcite",
    price: 10,
    currency: "KWD",
    url,
    inStock: true,
    country: "KW",
    ...over,
  };
}

/** The live washing-machine answer shape: one retailer's Arabic catalogue
 *  plus the English-titled rows the other Kuwait lanes returned. */
function washingMachineHits(): SearchHit[] {
  return [
    hit({ title: "جستنج هاوس غسالة حوضين – تحميل علوي – 7 كيلو – JSWM-1107", merchant: "Alghanim Electronics", price: 519 }),
    hit({ title: "غسالة حوضين بيسك 6 كيلو موديل BW-TP600KS", merchant: "Alghanim Electronics", price: 699 }),
    hit({ title: "سوبر جنرال غسالة أوتوماتيك تحميل علوي 7 كجم KSGW726", merchant: "Alghanim Electronics", price: 899 }),
    hit({ title: "فيشر غسالة منزلية اتوماتيك علوية، سعة 10 كجم FAWMT-M100G", merchant: "Alghanim Electronics", price: 996 }),
    hit({ title: "غسالة فتحة أماميه سوبر جنرال 6 كيلو فضي KSGW6500NLD", merchant: "Alghanim Electronics", price: 1049 }),
    hit({ title: "غسالة فتحة علوية هام 7 كيلو أبيض HWM7W-25N", merchant: "Alghanim Electronics", price: 1299 }),
    hit({ title: "Haier Front Load Washing Machine, 13KG, 1400 RPM, HW130-BD14697GNU1", merchant: "Xcite", price: 229 }),
    hit({ title: "HITACHI TOP LOAD WASHING MACHINE 25KG SF-P250ZFVAD", merchant: "Eureka", price: 189 }),
    hit({ title: "Geepas Washing Machine Top Load 9Kg GFWM1090SCS", merchant: "Danube Home", price: 69 }),
    hit({ title: "Midea Twin Tub Washing Machine 8kg Washer 5kg Dryer MT100W80", merchant: "Wibi", price: 99 }),
    // Cross-market-only lane: must never take the Kuwait head.
    hit({ title: "LG Front Load Washing Machine 8kg F4Y2TYG6X", merchant: "Amazon.eg", price: 210, currency: "EGP", country: "EG" }),
  ];
}

const merchantsOf = (products: readonly NormalizedProduct[]): string[] =>
  [...new Set(products.flatMap((p) => p.offers.map((o) => o.merchant)))];

describe("REEA-1372 AC2 — the no-comparison category shelf is dealt across retailers", () => {
  it("EN washing machine: the short shelf still spans the Kuwait retailers that answered", () => {
    const shelf = groupHits("washing machine", washingMachineHits());
    expect(shelf.length).toBeLessThanOrEqual(6);
    const merchants = merchantsOf(shelf);
    // The defect: every card was Alghanim Electronics. Kuwait-first means the
    // other lanes that answered real washers are on the shelf. REEA-1684 — a
    // no-comparison page is a SHORT Kuwait-first breadth page (two rows) so the
    // comparison share the R2 gate reads is not diluted by cards that can never
    // carry two KWD retailers; REEA-1372s AC (never one retailers catalogue)
    // still holds over what is served.
    expect(merchants.length).toBeGreaterThanOrEqual(2);
    expect(merchants).toContain("Xcite");
    // The head is an in-market (KWD) card, never the Egyptian row.
    const headOffer = shelf[0]?.offers[0];
    expect(headOffer?.currency).toBe("KWD");
    expect(headOffer?.merchant).not.toBe("Amazon.eg");
  });

  it("AR غسالة: the Arabic head-match does not lock the shelf to one retailer", () => {
    const shelf = groupHits("غسالة", washingMachineHits(), true, "ar");
    const merchants = merchantsOf(shelf);
    expect(merchants.length).toBeGreaterThanOrEqual(2);
    const headOffer = shelf[0]?.offers[0];
    expect(headOffer?.currency).toBe("KWD");
  });

  it("keeps a comparison-led shelf unchanged when a card carries two retailers", () => {
    const paired = hit({
      title: "Bosch Washing Machine Front Loader 10 Kg WGA254ZRSA",
      merchant: "Danube Home",
      price: 219,
    });
    const pairedTwin = hit({
      title: "Bosch Washing Machine Front Loader 10 Kg WGA254ZRSA",
      merchant: "Eureka",
      price: 239,
    });
    const shelf = groupHits("washing machine", [paired, pairedTwin]);
    expect(shelf).toHaveLength(1);
    expect(merchantsOf(shelf)).toEqual(["Danube Home", "Eureka"]);
  });
});

describe("REEA-1372 AC3 — a zero-Kuwait page states it plainly", () => {
  const foreignOnly = [
    {
      productId: "p1",
      title: "LG Front Load Washing Machine 8kg",
      offers: [
        {
          merchant: "Jarir",
          price: 1299,
          currency: "SAR",
          url: "https://jarir.example/wm",
          inStock: true,
        },
      ],
    },
  ] as unknown as NormalizedProduct[];

  it("says no Kuwait retailer answered when only a Saudi row painted", () => {
    const line = coverageLine(
      [{ merchant: "Jarir", hits: 1, coupons: 0 }],
      "en",
      foreignOnly,
      [],
      "washing machine",
    );
    expect(line).toContain("No Kuwait retailer answered.");
    expect(line).toContain("1 ships from abroad");
    expect(line).not.toContain("1 carries this");
  });

  it("keeps the Arabic statement for the AR page", () => {
    const line = coverageLine(
      [{ merchant: "Jarir", hits: 1, coupons: 0 }],
      "ar",
      foreignOnly,
      [],
      "غسالة",
    );
    expect(line).toContain("لم يجب أي متجر كويتي.");
  });

  it("does not print the sentence when a Kuwait row painted", () => {
    const mixed = [
      ...foreignOnly,
      {
        productId: "p2",
        title: "Haier Front Load Washing Machine 13KG",
        offers: [
          {
            merchant: "Xcite",
            price: 229,
            currency: "KWD",
            url: "https://xcite.example/wm",
            inStock: true,
          },
        ],
      },
    ] as unknown as NormalizedProduct[];
    const line = coverageLine(
      [
        { merchant: "Jarir", hits: 1, coupons: 0 },
        { merchant: "Xcite", hits: 1, coupons: 0 },
      ],
      "en",
      mixed,
      [],
      "washing machine",
    );
    expect(line).not.toContain("No Kuwait retailer answered.");
    expect(line).toContain("1 carries this");
  });
});

describe("REEA-1372 AC4 — the served strip counts match the painted shelf", () => {
  it("renders the server-folded store count beside the first card flush", () => {
    const html = renderToStaticMarkup(
      <CollectionStrip
        laneTotal={21}
        seedCounts={{ answered: 9, noOffers: 0, collecting: 12, noResponse: 0, total: 21, settled: false }}
      />,
    );
    // REEA-1773 — the quiet line carries the ledger's real answered figure;
    // the ANSWERED / COLLECTING counters are retired.
    expect(html).toContain("Prices from 9 Kuwait stores");
    expect(html).not.toContain("ANSWERED");
    expect(html).not.toContain("COLLECTING");
  });

  it("REEA-1478 — a pending first paint states the check, not a false 0 answered", () => {
    const html = renderToStaticMarkup(<CollectionStrip laneTotal={21} loading />);
    expect(html).toContain("Checking live stores…");
    expect(html).not.toContain("21 STORES");
    expect(html).not.toContain("0 / 21 ANSWERED");
    expect(html).not.toContain("COLLECTING");
  });

  it("the 1280 rail is filters only, with no live-collection counter", () => {
    const base = {
      country: null,
      showOutOfStock: false,
      onSelectCountry: () => {},
      onToggleStock: () => {},
      onRefresh: () => {},
    } as const;
    const empty = renderToStaticMarkup(<ResultsRail {...base} />);
    expect(empty).toContain("Filters");
    expect(empty).not.toContain("answered");
    // The server-folded seed no longer changes the rail's copy.
    const snap = { notes: [{ merchant: "Xcite", hits: 1 }], products: [], settled: true };
    const seeded = renderToStaticMarkup(
      <ResultsRail {...base} stages={[Promise.resolve(snap)]} seedSnap={snap} />,
    );
    expect(seeded).toContain("Filters");
    expect(seeded).not.toContain("answered");
  });
});

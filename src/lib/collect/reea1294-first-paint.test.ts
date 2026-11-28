/**
 * REEA-1294 — shelf completeness at first paint: the coverage line and the
 * card must agree.
 *
 * Two defects are pinned here:
 *
 *  1. The aggregate "N carry this" counted every lane whose adapter returned
 *     rows, even when the market/stock selections or the shelf budget dropped
 *     those rows. Measured on the served head `a62b750e`: `sony wh-1000xm6`
 *     said "9 carry this" above one card with one retailer, `laptop` said
 *     "6 carry this" above one card, `cucumber` said "6 carry this" above one
 *     card. The aggregate now counts the merchants whose rows RENDER on the
 *     shelf, and a lane that answered without a rendered row is the honest
 *     "had similar items, none matched" bucket.
 *
 *  2. The ≤24 h last-seen fill landed only on the finalized/converged
 *     snapshot (REEA-510/1238), so an intermediate flush painted thin. AC5
 *     extends that fill to the intermediate flushes the shopper sees first:
 *     a lane still in flight contributes its labeled ≤24 h rows with
 *     `fromSnapshot`, while a live answer always wins its own listing.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { NormalizedProduct } from "@/types/product";

process.env.METRICS_DIR = mkdtempSync(join(tmpdir(), "reemco-test-metrics-1294-"));
process.env.EVENTS_DIR = mkdtempSync(join(tmpdir(), "reemco-test-events-1294-"));
process.env.KV_REST_API_URL = "";
process.env.KV_REST_API_TOKEN = "";
const cacheDir = mkdtempSync(join(tmpdir(), "reemco-test-collect-1294-"));
process.env.COLLECT_CACHE_DIR = cacheDir;

const { coverageLine } = await import("@/lib/collect/coverage");
const { collectLiveResultsStaged } = await import("@/lib/collect/live-search");
const { rememberRound, resetLastSeenForTests } = await import("@/lib/collect/last-seen");

function product(productId: string, merchants: string[]): NormalizedProduct {
  return {
    productId,
    title: `Sony WH-1000XM5 ${productId}`,
    brand: "Sony",
    offers: merchants.map((merchant, i) => ({
      merchant,
      price: 90 + i,
      currency: "KWD",
      url: `https://example.test/${merchant.toLowerCase()}/${productId}`,
      inStock: true,
    })),
    coupons: [],
    variations: [],
    alternatives: [],
  } as NormalizedProduct;
}

describe("REEA-1294 AC1/AC2 — the aggregate counts the rows the shelf paints", () => {
  it("does not promise a lane whose rows were filtered off the shelf", () => {
    const notes = [
      { merchant: "Xcite", hits: 2, coupons: 0 },
      { merchant: "Eureka", hits: 1, coupons: 0 },
      { merchant: "Sultan Center", hits: 4, coupons: 0 },
      { merchant: "Blink", hits: 0, coupons: 0 },
    ];
    const rendered = [product("p1", ["Sultan Center", "Eureka"])];
    const line = coverageLine(notes, "en", rendered, [], "sony wh-1000xm5");
    // Two merchants paint; the third answered with rows that never reached
    // this shelf, so it is not a promised carrier.
    expect(line).toContain("2 carry this");
    expect(line).not.toContain("3 carry this");
    expect(line).toContain("1 store had similar items, none matched");
    // The count and the named contributors are the same population.
    expect(line).toContain("Prices from Eureka and Sultan Center.");
  });

  it("never claims more carriers than the cards render", () => {
    const notes = [
      { merchant: "Jarir", hits: 24, coupons: 0 },
      { merchant: "Blink", hits: 2, coupons: 0 },
      { merchant: "Wibi", hits: 9, coupons: 0 },
      { merchant: "Eureka", hits: 2, coupons: 0 },
      { merchant: "Yousifi", hits: 20, coupons: 0 },
      { merchant: "Amazon.eg", hits: 10, coupons: 0 },
      { merchant: "Lulu Hypermarket", hits: 9, coupons: 0 },
    ];
    // The measured `sony wh-1000xm6` first paint: one card, one in-market
    // retailer. The other lanes answered, but their rows are not on it.
    const rendered = [product("sony-wh1000xm6", ["Eureka"])];
    const line = coverageLine(notes, "en", rendered, [], "sony wh-1000xm6");
    expect(line).toContain("1 carries this");
    expect(line).not.toContain("9 carry this");
    expect(line).toContain("6 stores had similar items, none matched");
    expect(line).toContain("Prices from Eureka.");
  });
});

describe("REEA-1294 AC5 — the labeled last-seen fill lands on the first paint", () => {
  const QUERY = "headphones";
  const STAMP = new Date(Date.now() - 60_000).toISOString();
  const BLINK_TITLE = "Sony WH-1000XM5 Wireless Industry Leading Noise Canceling Headphones - Midnight Blue";

  const jsonResponse = (body: unknown): Response =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

  it("paints a silent lane's stored rows on an intermediate flush, marked fromSnapshot", async () => {
    resetLastSeenForTests(cacheDir);
    await rememberRound(
      QUERY,
      [
        {
          merchant: "Blink",
          hits: [
            {
              title: BLINK_TITLE,
              merchant: "Blink",
              price: 89.9,
              currency: "KWD",
              url: "https://blink.example/xm5-blue",
              inStock: true,
              country: "KW",
              collectedAt: STAMP,
            },
          ],
        },
      ],
      Date.now() - 60_000,
      cacheDir,
    );
    // Xcite answers live at 60 ms (after the one store read has landed); Blink
    // is still in flight, so only its labeled last-seen row can paint. Every
    // other lane answers empty well after the first arrival.
    const fetchImpl = async (url: string): Promise<Response> => {
      if (url.includes("xcite.com")) {
        await new Promise((r) => setTimeout(r, 60));
        return jsonResponse({
          results: [
            {
              hits: [
                {
                  name: "Sony Wireless Noise Cancelling Headphones, WH1000XM5 - Black",
                  slug: "xm5-black",
                  price: 94.9,
                  currency: "KWD",
                  inStock: true,
                },
              ],
            },
          ],
        });
      }
      if (url.includes("blink.com.kw")) {
        await new Promise((r) => setTimeout(r, 500));
        return jsonResponse({
          products: [
            { title: "Sony WH-1000XM5 Headphones", handle: "xm5", variants: [{ price: "89.90", available: true }] },
          ],
        });
      }
      await new Promise((r) => setTimeout(r, 400));
      return jsonResponse({});
    };
    const staged = collectLiveResultsStaged(QUERY, {
      fetchImpl,
      snapshots: true,
      country: "KW",
      deadlineMs: 800,
    });
    let painted: Awaited<(typeof staged.stages)[number]> | null = null;
    for (const stage of staged.stages) {
      const snap = await stage;
      if (snap.replay === true || snap.seedLead === true) continue;
      if (snap.products.some((p) => p.offers.some((o) => o.merchant === "Blink"))) {
        painted = snap;
        break;
      }
    }
    expect(painted).toBeTruthy();
    const blinkRows = (painted?.products ?? []).flatMap((p) =>
      p.offers.filter((o) => o.merchant === "Blink"),
    );
    expect(blinkRows).toHaveLength(1);
    expect(blinkRows[0]?.fromSnapshot).toBe(true);
    // A live answer keeps its own listing: Xcite's row is live (no snapshot
    // flag), and the same card carries both retailers.
    const xciteRows = (painted?.products ?? []).flatMap((p) =>
      p.offers.filter((o) => o.merchant === "Xcite"),
    );
    expect(xciteRows.length).toBeGreaterThanOrEqual(1);
    expect(xciteRows[0]?.fromSnapshot).toBeUndefined();
    const card = (painted?.products ?? []).find((p) =>
      p.offers.some((o) => o.merchant === "Blink") && p.offers.some((o) => o.merchant === "Xcite"),
    );
    expect(card).toBeTruthy();
    // The filled lane's note is "answered", not a budget gap, so the coverage
    // line and the rendered rows agree.
    const blinkNote = painted?.notes.find((n) => n.merchant === "Blink");
    expect(blinkNote?.error).toBeUndefined();
    expect(blinkNote?.hits).toBeGreaterThanOrEqual(1);
  });
});

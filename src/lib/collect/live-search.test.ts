/**
 * REEA-114 — live query-time collection tests: hit extraction per retailer
 * contract, cross-retailer grouping, and the bounded fan-out with injected
 * fetch (one failing retailer must not lose the others' offers).
 */
import "./test-cache-dir";
import { describe, expect, it, vi } from "vitest";
import { PER_RETAILER_TIMEOUT_MS } from "@/lib/collect/types";
import { COVERAGE_ORDER } from "@/lib/collect/coverage";

/**
 * REEA-1906 — the suite's slow tests wait on real retry backoffs and hop
 * windows (700 ms, 1.2 s, 1.4 s, and one 16 s stalled chain). Fake timers run
 * the same schedule without the wall clock: the promise is started, every
 * timer is advanced in order, and the same assertions run on the result.
 * Tests that need a real AbortSignal window still get it (the signal is not
 * faked), so the stalled-hop boundary stays a real injected wait.
 */
const itFast = (
  name: string,
  fn: () => unknown,
  timeout?: number,
) =>
  it(name, async () => {
    vi.useFakeTimers();
    try {
      const running = fn();
      await vi.runAllTimersAsync();
      await running;
    } finally {
      vi.useRealTimers();
      // A faked timer that never ran must not leave a gate slot held: the
      // next real-timer test would queue behind it and miss its budget.
      resetShopifyGateForTests();
    }
  }, timeout);

// REEA-1078 S2 — the dispatch layer never contacts a statically retired lane,
// so the fan-out the staged/finalize tests exercise is COLLECTORS minus that
// set (the adapters stay declared and tested).
// REEA-1770 — and minus the six DISABLED lanes (Recovery Plan §2.5): the four
// KW-tagged ones (Nahdi, Danube Home, Aster Pharmacy, BinSina) leave this
// count, and Jarir/Amazon.eg were never in it (SA/EG are country-scoped out of
// a country: "KW" run).
import { DEFAULT_RETIRED_LANES, isDisabledLane } from "@/lib/collect/lane-health";

// The live rotation the staged/finalize tests exercise: every KW-tagged
// adapter that is still dispatched (SA/EG lanes are country-scoped out of a
// country: "KW" run; retired lanes never reach the fan-out; disabled lanes are
// never contacted at all).
const KW_ADAPTER_COUNT = COLLECTORS.filter(
  (c) =>
    c.country === "KW" &&
    !DEFAULT_RETIRED_LANES.includes(c.merchant) &&
    !isDisabledLane(c.merchant),
).length;
import { jarirFallbackKey } from "@/lib/collect/search-fallback";
import type { NormalizedProduct } from "@/types/product";
import {
  asterApiHits,
  asterHits,
  astoreHits,
  amazonEgHits,
  blinkHits,
  COLLECTORS,
  collectLiveResults,
  collectSettled,
  collectLiveResultsStaged,
  coverageLine,
  danubeHomeHits,
  deepenSilent,
  followUpSnapshot,
  FOLLOW_UP_WAIT_MS,
  RESULTS_COMPLETION_BUDGET_MS,
  STAGE_TAIL_HEADROOM_MS,
  eurekaHits,
  groupHits,
  groupHitsAll,
  jarirHits,
  luluHits,
  nahdiAlgoliaHits,
  nahdiHits,
  LIVE_SEARCH_BUDGET_MS,
  LIVE_SEARCH_HITS_PER_PAGE,
  LIVE_SEARCH_TIMEOUT_MS,
  SULTAN_CENTER_WINDOW_MS,
  nextStoreHits,
  ounassHits,
  quadraHits,
  resetDiscoveryCache,
  resetShopifyGateForTests,
  sultanCenterHits,
  switchHits,
  wibiHits,
  widerQuery,
  xciteHits,
  yousifiHits,
  zayoomHits,
  type SearchHit,
} from "@/lib/collect/live-search";
import {
  canonicalFields,
  canonicalKey,
  compatibleFields,
  gradeBadgeLabel,
} from "@/lib/collect/canonical-product";
import { isAccessoryTitle, partitionForQuery } from "@/lib/relevance";
import { bestBadgeIndex } from "@/lib/stock";
import { toKwdNumeric } from "@/lib/format";
import { createQueryCache, QUERY_CACHE_FRESH_MS } from "@/lib/query-cache";

/**
 * REEA-1770 — a DISABLED lane (Jarir-SA, Amazon.eg, Nahdi, Danube Home, Aster,
 * BinSina) is never dispatched by a serve, so its adapter contract is exercised
 * through the shared settle point directly: the collector and its parser stay
 * declared and tested, and the tests below still prove the hop behaviour.
 */
function laneCollector(merchant: string) {
  const collector = COLLECTORS.find((c) => c.merchant === merchant);
  if (!collector) throw new Error(`no declared collector for ${merchant}`);
  return collector;
}

/**
 * REEA-626 — boundary slots open on their OWN arrival threshold, so an early
 * zero-hit hop legitimately paints an EMPTY slot on slower builder schedules
 * while the answered card rides on the boundary right behind. Mirror what
 * ResultsClient's StageAppend paints for the shopper: scan boundaries in
 * order and capture the first snapshot that actually paints rows. Later
 * snapshots stay cumulative supersets of earlier ones, so stream-order and
 * late-merchant coverage asserts keep their teeth on both machine classes.
 */
async function firstPaintedFlush<S extends { products: unknown[] }>(staged: {
  stages: Promise<S>[];
  final: Promise<S>;
}): Promise<S> {
  for (const boundary of staged.stages) {
    const snap = await boundary;
    if (snap.products.length > 0) return snap;
  }
  return staged.final;
}

describe("hit parsers", () => {
  itFast("xciteHits keeps scored hits with /p product URLs", () => {
    const payload = {
      results: [
        {
          hits: [
            { name: "Samsung Galaxy S26 Ultra 256GB", slug: "sg-s26u", price: 399, currency: "KWD", inStock: true, unmodifiedPrice: 429 },
            { name: "Unrelated Dock", slug: "dock", price: 9, currency: "KWD", inStock: true },
            { name: "Samsung Galaxy S26 Edge", slug: "s26e", price: 299, inStock: false },
          ],
        },
      ],
    };
    const hits = xciteHits(payload, "samsung");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ merchant: "Xcite", url: "https://www.xcite.com/sg-s26u/p", price: 399, wasPrice: 429 });
    expect(hits[1].inStock).toBe(false);
  });

  itFast("blinkHits reads Shopify variants", () => {
    const hits = blinkHits(
      { products: [{ title: "Samsung Galaxy S26", handle: "sg-s26", variants: [{ price: "350.00", available: true }] }] },
      "samsung galaxy s26",
    );
    expect(hits[0]).toMatchObject({ merchant: "Blink", price: 350, url: "https://blink.com.kw/products/sg-s26", inStock: true });
  });

  itFast("blinkHits reads the suggest.json envelope the live hop answers (REEA-272)", () => {
    // Live shape (blink.com.kw/search/suggest.json, captured 2026-09-08):
    // products nest under resources.results and price/availability sit on
    // the product itself — the fold must feed them into the same hit chain,
    // which is what turned blink's deployed hits from 0 into real listings.
    const hits = blinkHits(
      {
        resources: {
          results: {
            products: [
              { title: "Samsung Galaxy S26+, 12GB", handle: "galaxy-s26-plus", available: true, price: "299.000", vendor: "Samsung" },
            ],
          },
        },
      },
      "samsung",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ merchant: "Blink", price: 299, brand: "Samsung", url: "https://blink.com.kw/products/galaxy-s26-plus", inStock: true });
  });

  itFast("quadraHits follows blink's Shopify contract with option1-brand precedence (REEA-238)", () => {
    // Live shape (quadrastores.com/products.json, captured 2026-09-08):
    // variant option1 carries the manufacturer, vendor the store's own name.
    const hits = quadraHits(
      {
        products: [
          {
            title: "ASUS VivoBook 15 X1502ZA Intel Core i5",
            handle: "asus-vivobook-15-x1502za",
            vendor: "Quadra Stores",
            variants: [{ price: "99.00", compare_at_price: "129.00", available: true, option1: "ASUS" }],
          },
          { title: "No Variant", handle: "nv", variants: [] },
        ],
      },
      "asus vivobook",
    );
    expect(hits[0]).toMatchObject({
      merchant: "Quadra Stores",
      brand: "ASUS",
      price: 99,
      wasPrice: 129,
      currency: "KWD",
      url: "https://quadrastores.com/products/asus-vivobook-15-x1502za",
      inStock: true,
    });
    expect(hits).toHaveLength(1);
  });

  itFast("Quadra cards correct a stale manufacturer stamp against the title brand (REEA-487)", () => {
    // Observed live on `iPhone 17 Pro`: the Huntsman Mini keyboard and the
    // Arctis Nova Pro headset both carried the option1 value ACER — Quadra's
    // Shopify `Manufacturer` option stamps one stale value over an import
    // batch. The adapter keeps the source field verbatim; the render chain
    // resolves the disagreement in favour of the brand the title shows.
    const hits = quadraHits(
      {
        products: [
          {
            title: "RAZER HUNTSMAN V3 PRO MINI 60% Analog Optical Esports Keyboard US - Black",
            handle: "razer-huntsman-v3-pro-mini-60-analog-optical-esports-keyboard-us-black-1",
            vendor: "Quadra Stores",
            variants: [{ price: "47.281", available: true, option1: "ACER" }],
          },
        ],
      },
      "razer huntsman v3 pro mini",
    );
    expect(hits[0].brand).toBe("ACER");
    const products = groupHits("razer huntsman v3 pro mini", hits);
    expect(products[0].brand).toBe("Razer");
  });

  itFast("quadraHits reads the suggest.json lite envelope with empty variants (REEA-408)", () => {
    // Live shape (quadrastores.com/search/suggest.json, captured 2026-09-09
    // from the coder edge): suggest records arrive with an EMPTY `variants`
    // array and carry price/availability on the product record — the fold in
    // normalizeShopifyProducts must keep those rows alive so the hop answers
    // its priced catalog instead of a standing zero.
    const hits = quadraHits(
      {
        resources: {
          results: {
            products: [
              {
                title: "DELL S2419HGF - 24 Inch Gaming Monitor - Black",
                handle: "dell-s2419hgf",
                vendor: "Dell",
                price: "89.000",
                available: true,
                compare_at_price_min: "119.000",
                variants: [],
                image: { src: "https://quadrastores.com/cdn/s2419hg.png" },
              },
              { title: "Label Only", handle: "lo", variants: [] },
            ],
          },
        },
      },
      "dell monitor",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      merchant: "Quadra Stores",
      brand: "Dell",
      price: 89,
      wasPrice: 119,
      currency: "KWD",
      url: "https://quadrastores.com/products/dell-s2419hgf",
      inStock: true,
    });
  });

  itFast("nextStoreHits scans Magento SSR cards through the shared scanner (REEA-238)", () => {
    // Trimmed from the captured live catalogsearch page (2026-09-08): card
    // anchor with title attr, price-box data-price amounts, brand anchor.
    const html =
      '<li><a class="product-item-link" href="https://www.nextstore.com.kw/lg-washing-machine-fh2j3qdnl02.html" title="LG Front Load Washing Machine FH2J3QDNL02">LG Front Load Washing Machine FH2J3QDNL02</a>' +
      '<span class="price-box"><span class="price" data-price-amount="119.900" data-price-type="finalPrice">KD 119.900</span>' +
      '<span class="old-price" data-price-amount="149.900" data-price-type="oldPrice">KD 149.900</span></span>' +
      '<a class="product-item-brand" href="/lg">LG</a></li>' +
      '<li><a class="product-item-link" href="https://www.nextstore.com.kw/anker-powercore.html" title="Anker PowerCore 20100">Anker PowerCore 20100</a>' +
      '<span class="price-box"><span class="price" data-price-amount="19.000" data-price-type="finalPrice">KD 19.000</span></span></li>';
    const hits = nextStoreHits(html, "lg washing machine");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      merchant: "Next Store",
      brand: "LG",
      price: 119.9,
      wasPrice: 149.9,
      currency: "KWD",
      url: "https://www.nextstore.com.kw/lg-washing-machine-fh2j3qdnl02.html",
      inStock: true,
    });
  });

  itFast("nextStoreHits marks only the explicit out-of-stock tail as unavailable", () => {
    const html =
      '<a class="product-item-link" href="https://www.nextstore.com.kw/lg-wm.html" title="LG Washing Machine F550">LG Washing Machine F550</a>' +
      '<span class="price-box"><span class="price" data-price-amount="89.000" data-price-type="finalPrice">KD 89.000</span></span>' +
      '<div class="stock unavailable">Out of stock</div>';
    const hits = nextStoreHits(html, "lg washing machine");
    expect(hits[0].inStock).toBe(false);
  });

  itFast("Quadra hop tops up the over-narrow suggest envelope from the newest page (REEA-526)", async () => {
    resetDiscoveryCache();
    // Measured live 2026-09-10: this zone's suggest answers `iPhone 17 Pro`
    // with a bare empty resources array while the phrase-titled rows sit in
    // the plain products.json feed. The shared Shopify pair hop (suggest +
    // newest-page top-up, one window) refills the shelf; the gate scores
    // every merged row against the ORIGINAL phrase.
    const seenUrls: string[] = [];
    const { notes } = await collectLiveResults("iPhone 17 Pro", {
      fetchImpl: async (url) => {
        seenUrls.push(url);
        if (url.includes("suggest.json")) {
          return new Response(JSON.stringify({ resources: { results: { products: [] } } }), {
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes("products.json")) {
          return new Response(
            JSON.stringify({
              products: [
                {
                  title: "APPLE iPhone 17 Pro Max 256GB Smartphone",
                  handle: "iphone-17-pro-max-256",
                  vendor: "Apple",
                  variants: [{ price: "459.000", option1: "Apple", available: true }],
                },
              ],
            }),
            { headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}");
      },
    });
    expect(seenUrls.some((u) => u.includes("suggest.json"))).toBe(true);
    expect(seenUrls.some((u) => u.includes("products.json"))).toBe(true);
    const quadra = notes.find((n) => n.merchant === "Quadra Stores");
    expect(quadra?.hits ?? 0).toBeGreaterThanOrEqual(1);
    expect(quadra?.error).toBeUndefined();
  });

  itFast("Blink Arabic probe re-searches the curated Latin forms on the suggest hop (REEA-416)", async () => {
    resetDiscoveryCache();
    // Measured live: suggest.json answers `دوف` with a thin fuzzy set and the
    // Arabic phrase with a bare envelope, while `dove`/`soap` answer priced
    // rows — the curated Latin forms lead the bounded re-search and the
    // shared gate scores the merged rows against the original Arabic query.
    const seenQ: string[] = [];
    const { notes } = await collectLiveResults("\u062f\u0648\u0641 \u0635\u0627\u0628\u0648\u0646", {
      fetchImpl: async (url) => {
        if (url.includes("blink.com.kw/search/suggest.json")) {
          const q = decodeURIComponent(url.match(/[?&]q=([^&]*)/)?.[1] ?? "");
          seenQ.push(q);
          const rows =
            q === "dove" || q === "soap"
              ? [
                  {
                    title: "Dove Beauty Bar Soap",
                    handle: "dove-beauty-bar-soap",
                    price: "1.77",
                    variants: [{ price: "1.77", available: true }],
                  },
                ]
              : [];
          return new Response(JSON.stringify({ resources: { results: { products: rows } } }), {
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("{}");
      },
    });
    expect(seenQ).toContain("dove");
    const note = notes.find((n) => n.merchant === "Blink");
    expect((note?.hits ?? 0)).toBeGreaterThanOrEqual(1);
    expect(note?.error).toBeUndefined();
  });

  itFast("luluHits lifts JSON-LD offers and honours schema.org availability (REEA-238)", () => {
    // Shape captured from the luluhypermarket.com SSR search page 2026-09-08:
    // ItemList wrapper, relative offer URLs, explicit InStock/OutOfStock.
    const ld = JSON.stringify({
      "@type": "ItemList",
      itemListElement: [
        {
          "@type": "Item",
          item: {
            "@type": "Product",
            name: "Apple iPhone 15 128 GB Blue",
            offers: {
              "@type": "Offer",
              price: "249.00",
              priceCurrency: "KWD",
              availability: "https://schema.org/InStock",
              url: "/en/apple-iphone-15-128-gb",
            },
          },
        },
        {
          "@type": "Item",
          item: {
            "@type": "Product",
            name: "Apple iPhone 15 Plus 128 GB",
            offers: { "@type": "Offer", price: "299.00", priceCurrency: "KWD", availability: "https://schema.org/OutOfStock" },
          },
        },
      ],
    });
    const hits = luluHits(`<script type="application/ld+json">${ld}</script>`, "iphone 15");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ merchant: "Lulu Hypermarket", price: 249, currency: "KWD", inStock: true });
    expect(hits[0].url).toBe("https://www.luluhypermarket.com/en/apple-iphone-15-128-gb");
    expect(hits[1].inStock).toBe(false);
  });

  itFast("eurekaHits maps clprc/lprc and stock quantity", () => {
    const hits = eurekaHits(
      { hits: [{ itmn: "Samsung Galaxy S26 Ultra", objectID: "9001", clprc: 380, lprc: 410, avaqt: 4 }] },
      "samsung",
    );
    // REEA-136 guardrail: canonical store route /products/details/<id>,
    // not the hard-404-ing /en/<Title>/<id> shape.
    expect(hits[0]).toMatchObject({
      price: 380,
      wasPrice: 410,
      inStock: true,
      url: "https://www.eureka.com.kw/products/details/9001",
    });
  });

  itFast("jarirHits reads Constructor metadata and keeps SAR", () => {
    const hits = jarirHits(
      { response: { results: [{ data: { url: "p/s26", price: "1499", metadata: { name: "Samsung Galaxy S26 Ultra" } } }] } },
      "samsung",
    );
    expect(hits[0]).toMatchObject({ merchant: "Jarir", price: 1499, currency: "SAR", url: "https://www.jarir.com/p/s26" });
  });

  itFast("jarirHits reads the metadata brand through the shared candidate chain (REEA-195)", () => {
    // Adapter symmetry: jarir is the only JSON contract that nests `brand`
    // inside metadata — the Arabic index ships it populated and the card's
    // brand line must not go blank for that reason.
    const hits = jarirHits(
      { response: { results: [{ data: { url: "p/ap-airpods4", price: 59, metadata: { name: "سماعة أبل AirPod Slic 4 Generate", brand: "Apple" } } }] } },
      "سماعة أبل",
    );
    expect(hits[0]).toMatchObject({ brand: "Apple", title: "سماعة أبل AirPod Slic 4 Generate" });
  });

  itFast("Arabic brand queries survive the English-index coverage gates (REEA-195)", () => {
    // Observed live: xcite's en index answers the Arabic query with Latin
    // titles. Plain cross-script substring coverage drops every one of them,
    // leaving only Jarir's Arabic listings — the QA-reported generic-speaker
    // result. The alias bridge keeps the branded hit and still cuts noise.
    const hits = xciteHits(
      {
        results: [
          {
            hits: [
              { name: "Apple Airpods 4 - White", slug: "apple-airpods-4-white", price: 34.9, currency: "KWD", inStock: true },
              { name: "Anker PowerCore 20100 mAh", slug: "anker-powercore", price: 15, currency: "KWD", inStock: true },
            ],
          },
        ],
      },
      "سماعة أبل",
    );
    expect(hits.map((h) => h.title)).toEqual(["Apple Airpods 4 - White"]);
  });

  itFast("Arabic brand queries lead with the branded offers (REEA-195)", () => {
    // Same-script filler out-scores the branded device in the symmetric fit
    // score; the brand-match partition moves the Apple offer in front while
    // everything keeps its relative order behind it. One merchant on both
    // rows keeps the retailer round-robin out of the ordering question.
    const hits: SearchHit[] = [
      { title: "سماعة القرآن الكريم للاطفال", merchant: "Jarir", country: "SA", price: 299, currency: "SAR", url: "https://www.jarir.com/arabic-books-675545.html", inStock: true },
      { title: "Apple Airpods 4 - White", merchant: "Jarir", country: "SA", brand: "Apple", price: 34.9, currency: "SAR", url: "https://www.jarir.com/p/ap-airpods4", inStock: true },
    ];
    const products = groupHits("سماعة أبل", hits);
    expect(products[0].title).toBe("Apple Airpods 4 - White");
    expect(products[0].brand).toBe("Apple");
    expect(products[1].title).toBe("سماعة القرآن الكريم للاطفال");
  });

  itFast("jarirHits keeps verbose live index titles on one-word brand queries (REEA-137)", () => {
    // Fixture trimmed from the real Constructor answer for "samsung": every
    // genuine hit carries a spec tail. Under the old symmetric title score
    // those titles fell below MIN_SCORE and the retailer silently vanished
    // from samsung results.
    const hits = jarirHits(
      {
        response: {
          results: [
            { data: { url: "samsung-galaxy-s25-ultra-256-titanium-black.html", price: 4399, metadata: { name: "Samsung Galaxy S25 Ultra, 256 GB, 12 GB RAM, Titanium Black, 5G, Snapdragon 8 Elite" } } },
            { data: { url: "anker-powercore.html", price: 10, metadata: { name: "Anker PowerCore 20100" } } },
          ],
        },
      },
      "samsung",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].merchant).toBe("Jarir");
  });

  itFast("sultanCenterHits maps product_list rows to direct store URLs", () => {
    // Fixture trimmed from the live mobile/api/search answer for "air fryer".
    const payload = {
      status: "1",
      products: {
        product_list: [
          {
            id: "79858",
            name: "Midea Air Fryer 11L MAD-110D2APK",
            sku: "303553260",
            price: "18.9900",
            spclprice: "",
            is_in_stock: "1",
            stock_quantity: "9",
            currencysymbol: "KD",
            slug: "midea-air-fryer-11l-black-11-l",
          },
          {
            id: "7",
            name: "Maggi Air Fryer Hot Buffalo Mix",
            price: "0.5000",
            spclprice: "0.4500",
            is_in_stock: "1",
            currencysymbol: "KD",
            slug: "maggi-air-fryer-hot-buffalo-mix-65-g",
          },
          { id: "8", name: "No Slug Item", price: "2.0000" },
        ],
      },
    };
    const hits = sultanCenterHits(payload, "air fryer");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      merchant: "Sultan Center",
      price: 18.99,
      currency: "KWD",
      url: "https://www.sultan-center.com/product/midea-air-fryer-11l-black-11-l",
      inStock: true,
    });
    // spclprice is the running promo: cheaper price wins, regular kept as wasPrice.
    expect(hits[1]).toMatchObject({ price: 0.45, wasPrice: 0.5 });
  });

  itFast("sultanCenterHits marks is_in_stock 0 as out of stock", () => {
    const hits = sultanCenterHits(
      { products: { product_list: [{ name: "Air Fryer Basket", slug: "basket", price: "3.0000", is_in_stock: "0" }] } },
      "air fryer",
    );
    expect(hits[0].inStock).toBe(false);
  });

  itFast("sultanCenterHits keeps English-titled grocery rows for the Arabic fixed-set query (REEA-408)", () => {
    // Fixture trimmed from the live mobile/api/search answer for
    // `أرز بسمتي` captured 2026-09-09: the zone lists its basmati stock
    // under English titles, so a cross-script zero-score drop here is the
    // silent-zero cell the deployed matrix recorded — with the curated
    // category forms the rows score on their own words and survive.
    const payload = {
      status: "1",
      products: {
        product_list: [
          { name: "Country Xl Organic Basmati Rice", sku: "1", price: "2.3100", slug: "country-xl-organic-basmati-rice-2-kg-1", is_in_stock: "1" },
          { name: "Daawat Extra Long White Basmati Rice", sku: "2", price: "1.8500", slug: "daawat-extra-long-white-basmati-rice", is_in_stock: "1" },
        ],
      },
    };
    const hits = sultanCenterHits(payload, "أرز بسمتي");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].title).toMatch(/Basmati Rice/);
  });

  itFast("brand+category Arabic queries keep the matching row and drop near-miss rows", () => {
    // `لابتوب ديل` on the Store API shape: the laptop row answers both the
    // curated category form and (via the brand alias) the brand token; the
    // tea row answers neither and the gate holds it out. Vehicle retargeted
    // to the Sultan Center Store shape after the PC Kuwait lane retired
    // (REEA-901) — the gate under test is the shared one in relevance.ts.
    const hits = sultanCenterHits(
      {
        products: {
          product_list: [
            { name: 'Latitude 5440 Laptop 14" i5', sku: "1", price: "119.000", slug: "lat-5440", is_in_stock: "1" },
            { name: "Lipton Yellow Label Black Tea", sku: "2", price: "0.450", slug: "lipton", is_in_stock: "1" },
          ],
        },
      },
      "لابتوب ديل",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].title).toBe('Latitude 5440 Laptop 14" i5');
  });

  itFast("amazonEgHits parses cards with Arabic-Indic prices", () => {
    const html =
      'x data-component-type="s-search-result" <h2 aria-label="Samsung Galaxy S26 Ultra"><span>. </span></h2> ' +
      '<span class="a-offscreen">EGP ١٬٤٩٩٫٠٠</span><a href="/dp/B1234567">y</a> z';
    const hits = amazonEgHits(html, "samsung");
    expect(hits[0]).toMatchObject({ merchant: "Amazon.eg", price: 1499, currency: "EGP", url: "https://www.amazon.eg/dp/B1234567" });
  });
});

function hit(over: Partial<SearchHit>): SearchHit {
  return {
    title: "Samsung Galaxy S26 Ultra",
    merchant: "Xcite",
    price: 399,
    currency: "KWD",
    url: "https://xcite.example/p",
    inStock: true,
    country: "KW",
    ...over,
  };
}

describe("groupHits", () => {
  itFast("merges the same title across retailers, cheapest offer first", () => {
    const products = groupHits("samsung", [
      hit({ merchant: "Jarir", price: 410, url: "https://jarir.example/s26" }),
      hit({ merchant: "Amazon.eg", price: 390, url: "https://amz.example/dp/1", currency: "EGP", inStock: false }),
      hit({ merchant: "Xcite", price: 399 }),
      hit({ title: "Samsung Monitor Odyssey", merchant: "Blink", price: 200, url: "https://blink.example/2" }),
    ]);
    expect(products).toHaveLength(2);
    const s26 = products.find((p) => p.title === "Samsung Galaxy S26 Ultra")!;
    const monitor = products.find((p) => p.title === "Samsung Monitor Odyssey")!;
    // REEA-167 §2: the canonical offer list ascends by price — cheapest
    // first; purchasable offers only break ties.
    expect(s26.offers.map((o) => o.merchant)).toEqual(["Amazon.eg", "Xcite", "Jarir"]);
    // REEA-488 item 1: alternatives list CHEAPER same-family products. The
    // monitor (200 KWD) is not cheaper than the S26's best row (~20 KWD after
    // EGP conversion), so the phone card gets none; the monitor sees the
    // cheaper phone.
    expect(s26.alternatives).toHaveLength(0);
    expect(monitor.alternatives.map((a) => a.title)).toContain("Samsung Galaxy S26 Ultra");
    expect(monitor.offers).toHaveLength(1);
    // Real collection timestamp, not a computed offset — chips age honestly.
    expect(Date.parse(s26.scrapedAt!)).toBeLessThanOrEqual(Date.now());
    expect(Date.now() - Date.parse(s26.scrapedAt!)).toBeLessThan(5_000);
  });

  itFast("REEA-168: one canonical view for two title spellings, union of offers, cheapest first", () => {
    const products = groupHits("galaxy z fold7 256gb silver", [
      hit({
        title: "Samsung Galaxy Z Fold7 Phone - Silver",
        merchant: "Xcite",
        price: 494.9,
        url: "https://xcite.example/fold7-phone",
      }),
      hit({
        title: "Samsung Galaxy Z Fold7 256GB 12GB Ram 5G Silver",
        merchant: "Xcite",
        price: 429.9,
        url: "https://xcite.example/fold7-256",
      }),
      hit({
        title: "Samsung Galaxy Z Fold7, 256 GB, 12 GB RAM, Silver Shadow, 5G, Snapdragon 8 Elite",
        merchant: "Jarir",
        price: 7699,
        currency: "SAR",
        url: "https://jarir.example/fold7",
      }),
    ]);
    // One canonical row, not split pages (REEA-167 acceptance 1/4): three
    // live listings of one device, one merged view.
    expect(products).toHaveLength(1);
    const fold = products[0];
    // REEA-192: one row per retailer at that retailer's best matched-product
    // offer — Xcite's two listings fold into its cheapest one.
    expect(fold.offers.map((o) => o.price)).toEqual([429.9, 7699]);
    expect(fold.offers.map((o) => o.merchant)).toEqual(["Xcite", "Jarir"]);
    // Canonical title = member title with the fewest tokens; the product slug
    // is derived from the MERGE IDENTITY (REEA-1140), not that title, so every
    // collection of this SKU resolves to the same `/product/...`.
    expect(fold.title).toBe("Samsung Galaxy Z Fold7 Phone - Silver");
    expect(fold.productId).toBe("samsung-galaxy-z-fold7-256gb");
  });

  itFast("REEA-280: retailer-titled and Apple-store-titled spellings of one SKU share a card", () => {
    // Mirrors the live q=iPad Air answers: Xcite writes the short spec line,
    // the Apple-store spelling adds "Tablet … Apple Intelligence …" tails —
    // both describe the same 128 GB Blue 11" M4 device and must land on one
    // card; the 64 GB Starlight listing is a different tier and stays out.
    const products = groupHits("ipad air 128gb", [
      hit({
        title: "Apple iPad Air 11 inch M4 2026 128GB 5G MH794AB/A Blue",
        merchant: "Xcite",
        price: 349,
        url: "https://xcite.example/ipad-air-128-5g",
      }),
      hit({
        title: 'Apple iPad Air 11 M4 Tablet - Wi-Fi 2026, Apple Intelligence, 11", 128 GB, Blue, 8-core CPU',
        merchant: "Jarir",
        price: 799,
        currency: "SAR",
        url: "https://jarir.example/ipad-air-128",
      }),
      hit({
        title: "Apple iPad Air (Wi-Fi, 64GB) - Starlight - 10.9in",
        merchant: "Eureka",
        price: 259,
        url: "https://eureka.example/ipad-air-64",
      }),
    ]);
    const cards = products.filter((p) => !isAccessoryTitle(p.title));
    expect(cards).toHaveLength(2);
    const shared = cards.find((p) => p.offers.length === 2)!;
    // Cheapest offer leads the merged card; both spellings ride inside it.
    // REEA-254 item B: the SAR figure wins on effective price — SAR 799 is
    // ≈KD 65.2 against the KWD 349 row, so the converted comparison leads
    // with it (raw numerics read the other way round).
    expect(shared.offers.map((o) => o.price)).toEqual([799, 349]);
    // The distinct storage tier keeps its own card.
    const solo = cards.find((p) => p.offers.length === 1)!;
    expect(solo.offers[0].merchant).toBe("Eureka");
  });

  itFast("REEA-192: fold7 live case — device card carries phone offers only, badge row cheapest phone offer, accessory cards own their rows", () => {
    // Mirrors the live q=fold7 answers: three phone listings across
    // Xcite/Eureka/Jarir plus accessory-class listings that previously folded
    // into the phone card and pushed the SAR 69 case price under the badge.
    const products = groupHitsAll("fold7", [
      hit({ title: "Samsung Galaxy Z Fold7 Phone Black", merchant: "Xcite", price: 429.9, url: "https://xcite.example/fold7-black" }),
      hit({ title: "Samsung Galaxy Z Fold7 Phone", merchant: "Eureka", price: 494.9, url: "https://eureka.example/fold7" }),
      hit({ title: "Samsung Galaxy Z Fold7 256GB 12GB Ram 5G Black", merchant: "Jarir", price: 7699, currency: "SAR", url: "https://jarir.example/fold7" }),
      hit({ title: "Araree Aero Flex Electronic Gadgets Cases For Samsung Galaxy Z Fold7", merchant: "Jarir", price: 69, currency: "SAR", url: "https://jarir.example/aero-case" }),
      hit({ title: "OtterBox Defender Series XT Cases For Samsung Galaxy Z Fold7", merchant: "Jarir", price: 99, currency: "SAR", url: "https://jarir.example/otter-case" }),
      hit({ title: "Panzerglass Screen Protector Film For Galaxy Z Fold7 PG68903", merchant: "Amazon.eg", price: 149, currency: "EGP", url: "https://amazon.example/dp/x1" }),
    ]);
    const device = products.find((p) => !isAccessoryTitle(p.title))!;
    // Phone-class offers only; one row per retailer at its best phone price;
    // cheapest phone offer first is what the LOWEST LISTED PRICE badge reads.
    expect(device.offers.map((o) => o.price)).toEqual([429.9, 494.9, 7699]);
    expect(device.offers.map((o) => o.merchant)).toEqual(["Xcite", "Eureka", "Jarir"]);
    // Accessory listings keep their own cards (REEA-180 Rule 2 tiering puts
    // them under the devices container); the case never dilutes the phone set.
    const accessories = products.filter((p) => isAccessoryTitle(p.title));
    expect(accessories.length).toBeGreaterThan(0);
    expect(accessories.every((p) => p.offers.every((o) => o.price < Math.min(...device.offers.map((x) => x.price))))).toBe(true);
  });

  itFast("REEA-192: Arabic accessory markers classify the same way (كفر / جراب)", () => {
    const products = groupHitsAll("fold7", [
      hit({ title: "Samsung Galaxy Z Fold7 Phone Black", merchant: "Xcite", price: 429.9, url: "https://xcite.example/fold7-black" }),
      hit({ title: "جراب سامسونج جلاكسي Z Fold7", merchant: "Jarir", price: 59, currency: "SAR", url: "https://jarir.example/jirab" }),
    ]);
    expect(products).toHaveLength(2);
    const device = products.find((p) => !isAccessoryTitle(p.title))!;
    const cover = products.find((p) => isAccessoryTitle(p.title))!;
    expect(device.offers.map((o) => o.price)).toEqual([429.9]);
    expect(cover.offers.map((o) => o.price)).toEqual([59]);
  });

  itFast("REEA-192: one row per retailer at its best matched-product offer", () => {
    const products = groupHits("fold7", [
      hit({ title: "Samsung Galaxy Z Fold7 Phone Black", merchant: "Xcite", price: 429.9, url: "https://xcite.example/a" }),
      hit({ title: "Samsung Galaxy Z Fold7 Phone Black", merchant: "Xcite", price: 460, url: "https://xcite.example/b" }),
      hit({ title: "Samsung Galaxy Z Fold7 Phone Black", merchant: "Jarir", price: 455, currency: "SAR", url: "https://jarir.example/c" }),
    ]);
    expect(products).toHaveLength(1);
    // REEA-254 item B — Jarir's SAR 455 is ≈KD 37.1 against Xcite's KWD
    // 429.9, so the converted-best row leads the card.
    expect(products[0].offers.map((o) => `${o.merchant}:${o.price}`)).toEqual(["Jarir:455", "Xcite:429.9"]);
  });

  itFast("REEA-168: both example spellings reduce to one canonical key", () => {
    // Worked example from the spec (§1 step 4): brand|model_line|storage|
    // color|grade, joined with "|", fields in that exact order.
    expect(canonicalKey("Samsung Galaxy Z Fold7 Phone Silver Renewed Grade B")).toBe(
      "samsung|galaxy z fold7|silver|renewed-grade-b",
    );
    // Worked example from the spec (§1 step 4): the verbose retailer title
    // lands on the same tuple as the short one; RAM restatements are the
    // only noise stripped around it.
    expect(canonicalFields("Samsung Galaxy Z Fold7 Phone Silver")).toMatchObject({
      brand: "samsung",
      modelLine: "galaxy z fold7",
      color: "silver",
      grade: "new",
    });
    expect(canonicalFields("Samsung Galaxy Z Fold7, 256 GB, 12 GB RAM, Silver Shadow, 5G, Snapdragon 8 Elite")).toMatchObject({
      brand: "samsung",
      modelLine: "galaxy z fold7",
      storage: "256gb",
      color: "silver",
      grade: "new",
    });
    const a = canonicalFields("Samsung Galaxy Z Fold7 Phone Silver");
    const b = canonicalFields("Samsung Galaxy Z Fold7, 256 GB, 12 GB RAM, Silver Shadow, 5G, Snapdragon 8 Elite");
    expect(compatibleFields(a, b)).toBe(true); // partial-match rule (§1)
    // Both live example slugs decode to compatible field sets.
    expect(
      compatibleFields(
        canonicalFields("samsung galaxy z fold7 5g 256gb phone silver"),
        canonicalFields("samsung galaxy z fold7 256gb 12gb ram 5g silver"),
      ),
    ).toBe(true);
  });

  itFast("REEA-205: inch-quote noise collapses the iPhone live pair into one card", () => {
    // Live board pair for "iphone 17 pro max": Xcite quotes the inch sign,
    // Eureka spells it out and carries a network token — one device must
    // render ONE card, cheapest offer leading (the LOWEST LISTED PRICE row).
    const products = groupHits("iphone 17 pro max", [
      hit({ title: 'Apple iPhone 17 Pro Max 6.9" 256GB - Silver', merchant: "Xcite", price: 429.9, url: "https://xcite.example/17pm-silver" }),
      hit({ title: "Apple iPhone 17 Pro Max 6.9 inch 256GB 5G Silver", merchant: "Eureka", price: 379.9, url: "https://eureka.example/17pm" }),
    ]);
    expect(products).toHaveLength(1);
    expect(products[0].offers.map((o) => [o.merchant, o.price])).toEqual([
      ["Eureka", 379.9],
      ["Xcite", 429.9],
    ]);
  });

  itFast("REEA-205: quote marks fold like separators in every encoding flavour", () => {
    // Straight inch sign, right curly quote and the prime all tokenize to
    // the same size token as the spelled "inch".
    const spelled = canonicalKey("Apple iPhone 17 Pro Max 6.9 inch 256GB Silver");
    expect(canonicalKey('Apple iPhone 17 Pro Max 6.9" 256GB - Silver')).toBe(spelled);
    expect(canonicalKey("Apple iPhone 17 Pro Max 6.9\u201D 256GB Silver")).toBe(spelled);
    expect(canonicalKey("Apple iPhone 17 Pro Max 6.9\u2033 256GB Silver")).toBe(spelled);
    // Over-merge guard survives the folding: capacities stay separate cards.
    expect(
      compatibleFields(
        canonicalFields('Apple iPhone 17 Pro Max 6.9" 256GB - Silver'),
        canonicalFields("Apple iPhone 17 Pro Max 6.9 inch 512GB Silver"),
      ),
    ).toBe(false);
  });

  itFast("REEA-205: Arabic titles merge on separator noise, capacities discriminate", () => {
    // Arabic-script listings of the same device fold across comma/dash
    // noise; an Arabic-unit capacity ("جيجابايت") keeps discriminating, so
    // 512GB never rides the 256GB card.
    const products = groupHits("آيفون 17 برو ماكس", [
      hit({ title: "أبل آيفون 17 برو ماكس 256 جيجابايت فضي", merchant: "Jarir", price: 410, url: "https://jarir.example/ar1" }),
      hit({ title: "أبل آيفون 17 برو ماكس, 256 جيجابايت - فضي", merchant: "Xcite", price: 429.9, url: "https://xcite.example/ar2" }),
      hit({ title: "أبل آيفون 17 برو ماكس 512 جيجابايت فضي", merchant: "Eureka", price: 459.9, url: "https://eureka.example/ar3" }),
    ]);
    expect(products).toHaveLength(2);
    // Cheapest group leads with both 256GB listings inside it.
    expect(products[0].offers.map((o) => o.merchant)).toEqual(["Jarir", "Xcite"]);
    expect(products[1].offers).toHaveLength(1);
  });

  itFast("REEA-168: over-merge guards keep distinct variants separate (§3)", () => {
    const base = canonicalFields("Samsung Galaxy Z Fold7 Phone Silver");
    expect(compatibleFields(base, canonicalFields("Samsung Galaxy Z Fold7 Phone Gray"))).toBe(false); // color
    expect(compatibleFields(base, canonicalFields("Samsung Galaxy S25 Phone Silver"))).toBe(false); // model line
    expect(
      compatibleFields(
        canonicalFields("Samsung Galaxy Z Fold7 Phone Silver"),
        canonicalFields("Samsung Galaxy Z Flip7 Phone Silver"),
      ),
    ).toBe(false); // fold ≠ flip
    expect(
      compatibleFields(
        canonicalFields("Samsung Galaxy Z Fold7 Phone Silver"),
        canonicalFields("Samsung Galaxy Z Fold7 Phone Gray"),
      ),
    ).toBe(false); // gray ≠ silver
    const renewed = canonicalFields("Samsung Galaxy Z Fold7 Phone Silver Renewed Grade B");
    expect(compatibleFields(base, renewed)).toBe(false); // grade is significant
    expect(renewed.grade).toBe("renewed-grade-b");
    expect(gradeBadgeLabel(renewed.grade)).toBe("Renewed Grade B");
    // Storage restatements and RAM qualify: 512GB never joins the 256GB key;
    // a subset key (no colour yet) joins the matching group — never forks it.
    expect(
      compatibleFields(
        canonicalFields("Samsung Galaxy Z Fold7 Phone Silver"),
        canonicalFields("Samsung Galaxy Z Fold7 Phone Silver 512 GB"),
      ),
    ).toBe(true); // subset (missing storage) merges
    expect(
      compatibleFields(
        canonicalFields("Samsung Galaxy Z Fold7 Phone Silver 256 GB"),
        canonicalFields("Samsung Galaxy Z Fold7 Phone Silver 512 GB"),
      ),
    ).toBe(false); // present fields must agree
    expect(compatibleFields(canonicalFields("Samsung Galaxy Z Fold7"), base)).toBe(true);
  });

  itFast("REEA-254: colours ride inside one model+storage card as best-price swatches", () => {
    // REEA-254 supersedes the REEA-169 per-colour card split: one card per
    // model+storage tier; colours become swatches carrying each colour's
    // best effective price when they differ. Colourless listings still join
    // through the partial-match rule.
    const products = groupHits("galaxy z fold7 silver", [
      hit({ title: "Samsung Galaxy Z Fold7 Phone", merchant: "Blink", price: 460, url: "https://blink.example/seed" }),
      hit({ title: "Samsung Galaxy Z Fold7 Phone Silver", merchant: "Eureka", price: 494.9, url: "https://eureka.example/silver" }),
      hit({ title: "Samsung Galaxy Z Fold7 Phone Silver", merchant: "Xcite", price: 429.9, url: "https://xcite.example/silver" }),
      hit({ title: "Samsung Galaxy Z Fold7 Phone Jet Black", merchant: "Jarir", price: 455, url: "https://jarir.example/black" }),
    ]);
    // Every listing of the tier lands on the ONE collapsed card.
    expect(products).toHaveLength(1);
    const fold = products[0];
    // Cheapest offer first; one row per retailer at its best price.
    expect(fold.offers.map((o) => `${o.merchant}:${o.price}`)).toEqual([
      "Xcite:429.9",
      "Jarir:455",
      "Blink:460",
      "Eureka:494.9",
    ]);
    // Canonical title: fewest tokens among members — the colourless seed.
    expect(fold.title).toBe("Samsung Galaxy Z Fold7 Phone");
    // Swatches: cheapest colour first; delta rides off the card's best.
    expect(fold.variations).toEqual([
      { id: "silver", label: "Silver", priceDelta: 0 },
      { id: "black", label: "Black", priceDelta: 25.1 },
    ]);
    // Jet Black collapses to base black without polluting the model line.
    expect(canonicalFields("Samsung Galaxy Z Fold7 Phone Jet Black").modelLine).toBe("galaxy z fold7");    // Accessory listings stay out of the device's offer list (REEA-169 f1):
    // the accessory noun keeps the variant label distinct.
    expect(
      compatibleFields(
        canonicalFields("Samsung Galaxy Z Fold7 Phone Silver"),
        canonicalFields("Samsung Galaxy Z Fold7 Case"),
      ),
    ).toBe(false);
  });

  itFast("REEA-254: swatch bests compare in KWD-space across currencies (item B)", () => {
    // Live QA case reproduced: one card carries a KWD listing and a SAR
    // listing; the swatch chips must read in one unit. Raw numerics would
    // put black first (140 < 1500) and bridge the SAR figure straight into
    // the delta; converted, silver's SAR 1500 is ≈KD 122.4 and leads.
    const products = groupHits("iphone 17 pro", [
      hit({ title: "Apple iPhone 17 Pro 256GB Silver", merchant: "Jarir", currency: "SAR", price: 1500, url: "https://jarir.example/256-s" }),
      hit({ title: "Apple iPhone 17 Pro 256GB Black", merchant: "Xcite", price: 140, url: "https://xcite.example/256-b" }),
    ]);
    expect(products).toHaveLength(1);
    const card = products[0];
    // Converted-cheapest colour leads; deltas are KWD-space cents.
    expect(card.variations).toEqual([
      { id: "silver", label: "Silver", priceDelta: 0 },
      { id: "black", label: "Black", priceDelta: Math.round((140 - 1500 * 0.0816) * 100) / 100 },
    ]);
    // The card header base follows the same comparison: silver's row leads.
    expect(card.offers.map((o) => o.merchant)).toEqual(["Jarir", "Xcite"]);
  });

  itFast("REEA-254: storage tiers still split; a single colour keeps the plain card", () => {
    // No fuzzy merge across capacities: 512GB is its own decision unit.
    const products = groupHitsAll("iphone 17 pro", [
      hit({ title: 'Apple iPhone 17 Pro 6.3" 256GB - Silver', merchant: "Xcite", price: 429.9, url: "https://xcite.example/256" }),
      hit({ title: "Apple iPhone 17 Pro, 256 GB, Silver, 5G, Apple A19 Pro", merchant: "Jarir", currency: "SAR", price: 1500, url: "https://jarir.example/256" }),
      hit({ title: 'Apple iPhone 17 Pro Max 6.9" 512GB Silver', merchant: "Eureka", price: 520, url: "https://eureka.example/512" }),
    ]);
    expect(products).toHaveLength(2);
    const pro256 = products.find((p) => p.title.includes("6.3"))!;
    // Both spellings of the 256GB tier collapse into the merged card — and
    // the converted-cheapest SAR row leads it (REEA-254 item B: SAR 1500 is
    // ≈KD 122.4 against the KWD 429.9 row).
    expect(pro256.offers.map((o) => o.merchant)).toEqual(["Jarir", "Xcite"]);
    // …one colour only → no swatches (plain single-price card).
    expect(pro256.variations).toEqual([]);
    // The cheapest offer of each tier sits inside its own collapsed card —
    // compared in KWD-space (REEA-254 item B), the card-leading row is the
    // converted-cheapest one across the whole result set.
    const lead = products[0].offers[0];
    expect(toKwdNumeric(lead.price, lead.currency)).toBeLessThanOrEqual(
      Math.min(...products.flatMap((p) => p.offers.map((o) => toKwdNumeric(o.price, o.currency)))),
    );
  });

  itFast("REEA-254: unbranded spellings share the branded card — the brand role needs a known-brand word", () => {
    // The old fallback consumed the first token as brand even when it was
    // really the model-family opener, so an unbranded "iPhone 17 Pro Max …"
    // (brand `iphone17`) never merged with the branded spelling (brand
    // `apple`) — two cards for one device. With no vocabulary brand the
    // field stays empty and the partial-match rule converges both spellings.
    const products = groupHits("iphone 17 pro max", [
      hit({ title: 'iPhone 17 Pro Max 6.9" 256GB - Deep Blue', merchant: "Xcite", price: 379.9, url: "https://xcite.example/max" }),
      hit({ title: "Apple iPhone 17 Pro Max, 256 GB, Deep Blue, 5G, Apple A19 Pro", merchant: "Jarir", currency: "SAR", price: 1549, url: "https://jarir.example/max" }),
    ]);
    expect(products).toHaveLength(1);
    // Converted-cheapest first: Jarir SAR 1549 ≈KD 126.4 < Xcite KWD 379.9.
    expect(products[0].offers.map((o) => o.merchant)).toEqual(["Jarir", "Xcite"]);
    // An empty brand field does not turn everything into one merge — storage
    // still discriminates across tiers.
    const tiers = groupHits("iphone 17 pro max", [
      hit({ title: 'iPhone 17 Pro Max 6.9" 512GB Deep Blue', merchant: "Xcite", price: 459.9, url: "https://xcite.example/512" }),
      hit({ title: "Apple iPhone 17 Pro Max, 256 GB, Deep Blue", merchant: "Jarir", currency: "SAR", price: 1549, url: "https://jarir.example/256" }),
    ]);
    expect(tiers).toHaveLength(2);
  });

  itFast("REEA-254: brackets and pipe tails normalize away, so bracketed spellings merge", () => {
    // Live case from the benchmark: Jarir writes the capacity inside brackets
    // and tails the title with "| Tax Paid | 2 Years Official Warranty".
    // Without bracket/pipe normalization the model line forks
    // (`iphone17 pro (256` ≠ `iphone17 pro`) and one SKU shows two cards.
    const products = groupHits("iphone 17 pro", [
      hit({ title: 'Apple iPhone 17 Pro 6.3" 256GB - Silver', merchant: "Xcite", price: 339.9, url: "https://xcite.example/256s" }),
      hit({ title: "Apple iPhone 17 Pro (256 GB) - Silver with Face ID | Tax Paid | 2 Years Official Warranty", merchant: "Jarir", currency: "SAR", price: 1500, url: "https://jarir.example/256s" }),
    ]);
    expect(products).toHaveLength(1);
    // Converted-cheapest leads: Jarir SAR 1500 ≈KD 122.4 < Xcite KWD 339.9.
    expect(products[0].offers.map((o) => o.price)).toEqual([1500, 339.9]);
    // The bracketed capacity still discriminates the tier after normalization.
    expect(canonicalFields("Apple iPhone 17 Pro (256 GB)").storage).toBe("256gb");
    // Cosmic Orange closes on the colour through the widened vocabulary.
    expect(canonicalFields("Apple iPhone 17 Pro Max 6.9 inch 1TB 5G Cosmic Orange").color).toBe("orange");
  });

  itFast("REEA-254: the same fetched set merges identically regardless of adapter arrival order", () => {
    const base: SearchHit[] = [
      hit({ title: "Apple iPhone 17 Pro Max, 256 GB, Silver, 5G", merchant: "Jarir", currency: "SAR", price: 1500, url: "https://jarir.example/a" }),
      hit({ title: 'Apple iPhone 17 Pro Max 6.9" 256GB Silver', merchant: "Xcite", price: 379.9, url: "https://xcite.example/b" }),
      hit({ title: "Apple iPhone 17 Pro Max 6.9 inch 256GB Deep Blue", merchant: "Eureka", price: 375, url: "https://eureka.example/c" }),
    ];
    // Two consecutive loads: retailers answered in different completion
    // orders; grouping must be a pure function of the fetched set. The card
    // projection (identity, title, offers, swatches) must match exactly —
    // scrapedAt is the run's own completion stamp and stays out of it.
    const shape = (ps: typeof first) =>
      JSON.stringify(
        ps.map((p) => [p.productId, p.title, p.offers, p.variations, p.alternatives]),
      );
    const first = groupHits("iphone 17 pro max", base);
    const second = groupHits("iphone 17 pro max", [base[2], base[0], base[1]]);
    expect(shape(second)).toBe(shape(first));
    // The spec pair merges: verbose and short spellings of one device.
    expect(first).toHaveLength(1);
    // Swatch colours differ → both ride the single card, cheapest in
    // KWD-space first (Jarir SAR 1500 ≈KD 122.4 silver beats Eureka's
    // KWD 375 blue).
    expect(first[0].variations.map((v) => v.id)).toEqual(["silver", "blue"]);
  });

  itFast("REEA-254 + REEA-488: staged flushes share one alternatives entry", async () => {
    resetDiscoveryCache();
    const fetchImpl = async (url: string): Promise<Response> => {
      if (url.includes("xcite.com")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                hits: [
                  { name: "Apple AirPods Pro 2", slug: "app2", price: 74, currency: "KWD", inStock: true },
                  { name: "Apple AirPods Max", slug: "apm", price: 189, currency: "KWD", inStock: true },
                ],
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}");
    };
    const staged = collectLiveResultsStaged("airpods", { fetchImpl, country: "KW" });
    const first = await firstPaintedFlush(staged);
    // Intermediate flush: row identity + offers survive, and the card now
    // reads `alternatives` off every flush too — the payload trim is ENTRY
    // SHARING (one object per referenced group), not emptied arrays.
    expect(first.products.length).toBeGreaterThan(0);
    expect(first.products.some((p) => p.alternatives.length > 0)).toBe(true);
    const finalSnap = await staged.final;
    expect(finalSnap.products.some((p) => p.alternatives.length > 0)).toBe(true);
  });

  itFast("REEA-835: fresh runs stamp the honesty flags on every flush and the converged snapshot", async () => {
    resetDiscoveryCache();
    // Only Blink answers (a Kuwait-SECONDARY merchant): the rendered set has
    // zero offers from the Kuwait-primary four, which is exactly the state
    // the results shell reads to withhold the unqualified Best-price flag.
    // REEA-793 stamped the flags only on cached replays (skuLeadSnap) — a
    // cold run never carried them, so the pending states could not fire on a
    // first paint at all.
    const blinkOnly = async (url: string): Promise<Response> => {
      if (url.includes("blink.com.kw/search/suggest.json")) {
        return new Response(
          JSON.stringify({
            resources: {
              results: {
                products: [
                  {
                    title: "Apple iPhone 17 Pro 256GB",
                    handle: "ip17p-256",
                    price: "389.000",
                    available: true,
                    vendor: "Apple",
                  },
                ],
              },
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}");
    };
    const staged = collectLiveResultsStaged("iphone 17 pro", { fetchImpl: blinkOnly });
    const first = await firstPaintedFlush(staged);
    expect(first.kuwaitPendingStatus).toBe(true);
    const finalSnap = await staged.final;
    expect(finalSnap.products.length).toBeGreaterThan(0);
    expect(finalSnap.kuwaitPendingStatus).toBe(true);
  });
});

describe("collectLiveResults", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  itFast("collects from every retailer and survives one failure", async () => {
    const { products, notes } = await collectLiveResults("samsung", {
      fetchImpl: async (url) => {
        if (url.includes("blink.com.kw")) throw new Error("blink down");
        if (url.includes("xcite.com")) {
          return jsonResponse({
            results: [{ hits: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: 399, currency: "KWD", inStock: true }] }],
          });
        }
        if (url.includes("cnstrc.com") || url === "https://www.jarir.com/") {
          if (url.endsWith("jarir.com/")) {
            return new Response('x searchProviderKeys "key_test123456" y', { headers: { "content-type": "text/html" } });
          }
          return jsonResponse({ response: { results: [{ data: { url: "p/s26", price: 1499, metadata: { name: "Samsung Galaxy S26 Ultra" } } }] } });
        }
        if (url.endsWith("eureka.com.kw/")) {
          // Realistic Eureka shape: Algolia app ids are upper-case in the
          // wild ("5GPHMAA239" on the live homepage), so fixtures must be.
          return new Response('<input id="cky" value="A1B2C3D4"><input id="srcapk" value="keyA1b2c3">', { headers: { "content-type": "text/html" } });
        }
        if (url.includes("algolia.net")) {
          return jsonResponse({ hits: [{ itmn: "Samsung Galaxy S26 Ultra", objectID: "9001", clprc: 380, avaqt: 2 }] });
        }
        if (url.includes("sultan-center.com")) {
          return jsonResponse({
            status: "1",
            products: { product_list: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: "385.0000", is_in_stock: "1", currencysymbol: "KD" }] },
          });
        }
        return new Response('data-component-type="s-search-result" <h2 aria-label="Samsung Galaxy S26 Ultra"></h2><span class="a-offscreen">EGP 1,499</span><a href="/dp/B1234567">z</a>');
      },
    });
    expect(notes.some((n) => n.error === "blink down")).toBe(true);
    expect(products).toHaveLength(1);
    // Same exact title across retailers → one card carrying every live offer.
    // REEA-1770 — the fan-out is Kuwait-only now, so the answering set is the
    // three Kuwait lanes the stub feeds (Xcite, Eureka, Sultan Center); the
    // disabled lanes never answer, so they cannot pad this count.
    expect(products[0].offers.length).toBeGreaterThanOrEqual(3);
    const merchants = new Set(products[0].offers.map((o) => o.merchant));
    expect(merchants.size).toBeGreaterThanOrEqual(3);
    // AC-1/AC-2 guard: the grocery + electronics depth merchants ship on the
    // same live path as the incumbents.
    expect(merchants.has("Eureka")).toBe(true);
    expect(merchants.has("Sultan Center")).toBe(true);
    expect(merchants.has("Xcite")).toBe(true);
  });

  itFast("Jarir keeps serving through the validated last-resort key when every discovery route is challenged (REEA-1051)", async () => {
    resetDiscoveryCache();
    // Measured box-egress shape: homepage, pass-through and the whole
    // identity rotation answer the Cloudflare interstitial. The Constructor
    // search zone is not challenged, so the lane must still produce live hits.
    // REEA-1770 — Jarir is a DISABLED lane, so the run never asks it; the
    // adapter is driven through the shared settle point to keep the contract
    // under test for the day Jarir Kuwait lands.
    const seen: string[] = [];
    const fetchImpl = async (url: string): Promise<Response> => {
      seen.push(url);
      if (url.includes("ac.cnstrc.com")) {
        return jsonResponse({
          response: {
            results: [
              { data: { url: "p/s26", price: 1499, metadata: { name: "Samsung Galaxy S26 Ultra" } } },
            ],
          },
        });
      }
      if (url.includes("jarir.com")) return new Response("<title>Just a moment...</title>", { status: 403 });
      return jsonResponse({});
    };
    const settled = await collectSettled(laneCollector("Jarir"), "samsung", fetchImpl);
    expect(settled.hits.length).toBeGreaterThan(0);
    expect(seen.some((u) => u.includes(`key=${jarirFallbackKey("en")}`))).toBe(true);
  });

  itFast("caches only the hop; offer queries re-run on every call (REEA-141)", async () => {
    resetDiscoveryCache();
    const calls: string[] = [];
    const fetchImpl = async (url: string): Promise<Response> => {
      calls.push(url);
      if (url === "https://www.jarir.com/") {
        return new Response('x searchProviderKeys "key_cached01" y', { headers: { "content-type": "text/html" } });
      }
      if (url.endsWith("eureka.com.kw/")) {
        return new Response('<input id="cky" value="APPC9"><input id="srcapk" value="keyCkeyC1">', { headers: { "content-type": "text/html" } });
      }
      if (url.includes("cnstrc.com")) {
        return jsonResponse({ response: { results: [{ data: { url: "p/s26", price: 1499, metadata: { name: "Samsung Galaxy S26 Ultra" } } }] } });
      }
      if (url.includes("algolia.net")) {
        return jsonResponse({ hits: [{ itmn: "Samsung Galaxy S26 Ultra", objectID: "9001", clprc: 380, avaqt: 2 }] });
      }
      if (url.includes("xcite.com")) {
        return jsonResponse({ results: [{ hits: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: 399, currency: "KWD", inStock: true }] }] });
      }
      return jsonResponse({});
    };

    await collectLiveResults("samsung", { fetchImpl });
    const afterFirst = calls.length;
    await collectLiveResults("samsung", { fetchImpl });

    // REEA-1770 — Jarir and Nahdi are disabled lanes, so the surviving
    // discovery hop is Eureka's own homepage. It is read once and cached.
    const homeRuns = calls.filter((u) => u.endsWith("eureka.com.kw/")).length;
    expect(homeRuns).toBe(1); // one discovery chain total, not one per call
    expect(afterFirst).toBeGreaterThan(homeRuns);
    // Offers stay live: every call re-queries the retailer's search endpoint.
    expect(calls.filter((u) => u.includes("algolia.net"))).toHaveLength(2);
  });

  itFast("fails discovery on crafted credentials and never interpolates them into hop URLs (REEA-152)", async () => {
    resetDiscoveryCache();
    const calls: string[] = [];
    const fetchImpl = async (url: string): Promise<Response> => {
      calls.push(url);
      if (url.endsWith("eureka.com.kw/")) {
        // Crafted homepage: appId carries an origin + query + fragment; the
        // searchKey is well-formed so only the allowlist check can trip here.
        return new Response(
          '<input id="cky" value="evil.example/?a#"><input id="srcapk" value="validkey12">',
          { headers: { "content-type": "text/html" } },
        );
      }
      if (url.includes("algolia.net")) return jsonResponse({ hits: [] });
      return jsonResponse({});
    };

    const first = await collectLiveResults("samsung", { fetchImpl });
    const second = await collectLiveResults("samsung", { fetchImpl });

    // Discovery failed closed on both calls…
    expect(first.notes.find((n) => n.merchant === "Eureka")?.error).toBeTruthy();
    expect(second.notes.find((n) => n.merchant === "Eureka")?.error).toBeTruthy();
    // …without poisoning the cache: the mismatch skipped writeDiscovery, so
    // every call re-ran the homepage hop (old code cached after one hop).
    // REEA-290: each call answers with the bounded retry pair — attempt +
    // retry. REEA-437: a fully silent answer additionally gets the ONE
    // widened zero-result round, so two calls land eight hops total, still
    // none from a cached entry.
    // REEA-1466 — the coupon feed read is a separate concurrent hop, not part
    // of the discovery ladder, so count only the homepage hops here.
    expect(
      calls.filter(
        (u) =>
          u.startsWith("https://www.eureka.com.kw/") && !u.includes("/home/GetOffers"),
      ),
    ).toHaveLength(8);
    // The crafted value never interpolated into a follow-up fetch URL.
    expect(calls.filter((u) => u.includes("evil.example"))).toHaveLength(0);
  });

  itFast("survives a transient amazon.eg HTTP 503 with one backed-off retry (REEA-149)", async () => {
    resetDiscoveryCache();
    let amazonCalls = 0;
    const cardsHtml =
      'data-component-type="s-search-result" <h2 aria-label="LG gram 16 Notebook"></h2>' +
      '<span class="a-offscreen">EGP 45,900</span><a href="/dp/B1LGGRM">z</a>';
    const fetchImpl = async (url: string): Promise<Response> => {
      if (url.includes("amazon.eg")) {
        amazonCalls++;
        if (amazonCalls === 1) return new Response("busy", { status: 503 });
        return new Response(cardsHtml, { headers: { "content-type": "text/html" } });
      }
      return jsonResponse({});
    };

    // REEA-1770 — Amazon.eg is a DISABLED lane, so the run never asks it; the
    // adapter's own bounded retry is driven through the settle point.
    const settled = await collectSettled(laneCollector("Amazon.eg"), "lg gram", fetchImpl);

    // The 503 no longer throws past the retry loop: exactly one backed-off
    // retry, and the lane settles with its own live hit.
    expect(amazonCalls).toBe(2);
    expect(settled.error).toBeFalsy();
    expect(settled.hits.length).toBeGreaterThanOrEqual(1);
    expect(settled.hits[0]).toMatchObject({ price: 45900, currency: "EGP" });
  });

  itFast("pins an explicit empty accept-encoding on the amazon.eg hop (REEA-397)", async () => {
    resetDiscoveryCache();
    const cardsHtml =
      'data-component-type="s-search-result" <h2 aria-label="LG gram 16 Notebook"></h2>' +
      '<span class="a-offscreen">EGP 45,900</span><a href="/dp/B1LGGRM">z</a>';
    let amazonHeaders: Headers | undefined;
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.includes("amazon.eg")) {
        amazonHeaders = new Headers(init?.headers);
        return new Response(cardsHtml, { headers: { "content-type": "text/html" } });
      }
      return jsonResponse({});
    };

    // REEA-1770 — driven through the settle point (disabled lane, not dispatched).
    await collectSettled(laneCollector("Amazon.eg"), "lg gram", fetchImpl);

    // The header must be PRESENT and empty: absent, the Node runtime injects
    // `br, gzip, deflate`, and amazon.eg's edge answers that shape with
    // instant HTTP 503s on most queries from the deployed runtime.
    expect(amazonHeaders?.has("accept-encoding")).toBe(true);
    expect(amazonHeaders?.get("accept-encoding")).toBe("");
  });
});

describe("collectLiveResults depth pass (REEA-149)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  // Fixture shaped from live answers: the Constructor endpoint answers the
  // bare code "WH-1000XM6" with filler titles that fail relevance, but the
  // brand+code form "Sony WH-1000XM6 ..." returns the real headphone hits.
  function modelCodeFetch(calls: string[]) {
    return async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push(url);
      if (url === "https://www.jarir.com/") {
        return new Response('x searchProviderKeys "key_reea149x" y', { headers: { "content-type": "text/html" } });
      }
      if (url.includes("cnstrc.com")) {
        const path = decodeURIComponent(url.split("?")[0].replace("https://ac.cnstrc.com/search/", ""));
        if (path.toLowerCase().startsWith("sony")) {
          return jsonResponse({
            response: {
              results: [
                { data: { url: "sony-mark-6", price: 1699, metadata: { name: "Sony Mark 6 Over-Ear Headphones, Active Noise Cancelling, Bluetooth, Wireless, Black" } } },
              ],
            },
          });
        }
        return jsonResponse({ response: { results: [{ data: { url: "ebook", price: 24, metadata: { name: "W W W, eBook" } } }] } });
      }
      if (url.endsWith("eureka.com.kw/")) {
        return new Response('<input id="cky" value="appr"><input id="srcapk" value="keyr149abc">', { headers: { "content-type": "text/html" } });
      }
      if (url.includes("xcite.com")) {
        // REEA-1770 — Xcite is the served lane that answers ONLY on the
        // enriched brand+code spelling, so the depth pass is visible in a
        // Kuwait lane (Jarir, which used to play this role, is disabled).
        const body = typeof init?.body === "string" ? init.body : "";
        const enriched = /Sony/i.test(body);
        return jsonResponse({
          results: [{ hits: enriched ? [{ name: "Sony WH-1000XM6 Wireless Noise Cancelling Headphones", slug: "xm6", price: 449, currency: "KWD", inStock: true }] : [] }],
        });
      }
      if (url.includes("algolia.net")) {
        return jsonResponse({ hits: [{ itmn: "Sony WH-1000XM6 Headphones", objectID: "7001", clprc: 439, avaqt: 3 }] });
      }
      if (url.includes("blink.com.kw")) {
        return jsonResponse({ products: [{ title: "Sony WH-1000XM6", handle: "xm6", variants: [{ price: "430.00", available: true }] }] });
      }
      if (url.includes("sultan-center.com")) {
        return jsonResponse({ status: "1", products: { product_list: [{ name: "Sony WH-1000XM6", slug: "xm6", price: "425.0000", is_in_stock: "1" }] } });
      }
      return new Response('data-component-type="s-search-result" <h2 aria-label="Sony WH-1000XM6 Headphones"></h2><span class="a-offscreen">EGP 15,900</span><a href="/dp/XM612345">z</a>');
    };
  }

  itFast("re-queries silent retailers under the enriched brand+code form", async () => {
    resetDiscoveryCache();
    const calls: string[] = [];
    const { products } = await collectLiveResults("WH-1000XM6", { fetchImpl: modelCodeFetch(calls) });

    // Count the SEARCH hop only: the lane's live coupon hop reads the PDP
    // after the answer (REEA-1466), which is not a re-query of the query.
    const xciteCalls = calls.filter((u) => u.includes("/api/algolia/proxy"));
    // Raw code first, then exactly one enriched retry — bounded, not per-form.
    expect(xciteCalls).toHaveLength(2);

    // The silent lane's live offer now renders beside the round-one merchants.
    const merchants = new Set(products.flatMap((p) => p.offers.map((o) => o.merchant)));
    expect(merchants.has("Xcite")).toBe(true);
  });

  itFast("merchants that answered in round one are not re-fetched", async () => {
    resetDiscoveryCache();
    const calls: string[] = [];
    await collectLiveResults("WH-1000XM6", { fetchImpl: modelCodeFetch(calls) });
    // REEA-1466 — count the SEARCH hop only: the lane's live coupon hop reads
    // the product page after the answer, which is not a re-fetch of the query.
    // REEA-1770 — Blink is the lane that answered round one here (Xcite plays
    // the silent-then-enriched role in this fixture).
    const blinkCalls = calls.filter((u) => u.includes("blink.com.kw")).length;
    expect(blinkCalls).toBe(1);
  });

  itFast("answered merchants keep single round-trip chains", async () => {
    resetDiscoveryCache();
    const calls: string[] = [];
    await collectLiveResults("WH-1000XM6", { fetchImpl: modelCodeFetch(calls) });
    const eurekaHops = calls.filter((u) => u.endsWith("eureka.com.kw/")).length;
    expect(eurekaHops).toBe(1);
  });

  itFast("skips the enriched round when round one collects nothing at all", async () => {
    resetDiscoveryCache();
    const calls: string[] = [];
    const fetchImpl = async (url: string): Promise<Response> => {
      calls.push(url);
      if (url === "https://www.jarir.com/") {
        return new Response('x searchProviderKeys "key_empty01" y', { headers: { "content-type": "text/html" } });
      }
      if (url.endsWith("eureka.com.kw/")) {
        return new Response('<input id="cky" value="appe"><input id="srcapk" value="keye149abc">', { headers: { "content-type": "text/html" } });
      }
      return jsonResponse({});
    };
    const { products } = await collectLiveResults("quiet-widget", { fetchImpl });
    expect(products).toHaveLength(0);
    // Round one plus the ONE REEA-437 widened round; the enriched REEA-149
    // depth pass still stays skipped when round one collected nothing.
    // REEA-1770 — Xcite is a served lane, so it carries this count (Jarir,
    // the lane this used to count, is disabled).
    expect(calls.filter((u) => u.includes("xcite.com"))).toHaveLength(2);
  });
});

describe("collectLiveResults page width (REEA-156)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  // Thin tail-model fixture: every retailer answers "lg gram" with one
  // relevant hit, so no enriched retry runs and each endpoint is seen once.
  function widthFetch(seen: { url: string; body?: BodyInit | null }[]) {
    return async (url: string, init?: RequestInit): Promise<Response> => {
      seen.push({ url, ...(init?.body != null ? { body: init.body } : {}) });
      if (url === "https://www.jarir.com/") {
        return new Response('x searchProviderKeys "key_width001" y', { headers: { "content-type": "text/html" } });
      }
      if (url.includes("cnstrc.com")) {
        return jsonResponse({ response: { results: [{ data: { url: "lg-gram-16", price: 429, metadata: { name: "LG gram 16 Notebook" } } }] } });
      }
      if (url.endsWith("eureka.com.kw/")) {
        return new Response('<input id="cky" value="appw"><input id="srcapk" value="keywidth1">', { headers: { "content-type": "text/html" } });
      }
      if (url.includes("xcite.com")) {
        return jsonResponse({ results: [{ hits: [{ name: "LG gram 16 Notebook", slug: "lgg16", price: 399, currency: "KWD", inStock: true }] }] });
      }
      if (url.includes("algolia.net")) {
        return jsonResponse({ hits: [{ itmn: "LG gram 16 Notebook", objectID: "8001", clprc: 389, avaqt: 2 }] });
      }
      if (url.includes("blink.com.kw")) {
        return jsonResponse({ products: [{ title: "LG gram 16 Notebook", handle: "lgg16", variants: [{ price: "395.00", available: true }] }] });
      }
      if (url.includes("sultan-center.com")) {
        return jsonResponse({ status: "1", products: { product_list: [{ name: "LG gram 16 Notebook", slug: "lgg16", price: "379.0000", is_in_stock: "1" }] } });
      }
      return new Response('data-component-type="s-search-result" <h2 aria-label="LG gram 16 Notebook"></h2><span class="a-offscreen">EGP 12,900</span><a href="/dp/LGG16161">z</a>');
    };
  }

  itFast("carries the widened page on every retailer's page-size parameter", async () => {
    resetDiscoveryCache();
    const seen: { url: string; body?: BodyInit | null }[] = [];
    await collectLiveResults("lg gram", { fetchImpl: widthFetch(seen) });
    const n = LIVE_SEARCH_HITS_PER_PAGE;
    const bodyOf = (match: (url: string) => boolean) => {
      const hit = seen.find((s) => match(s.url));
      return typeof hit?.body === "string" ? JSON.parse(hit.body) : undefined;
    };

    const xciteBody = bodyOf((u) => u.includes("xcite.com"));
    expect(xciteBody?.requests?.[0]?.params?.hitsPerPage).toBe(n);
    // REEA-1603 — Nahdi now shares the `-dsn.algolia.net` host family with
    // Eureka, so the Eureka hop is matched by its own index path instead of
    // the bare host.
    const eurekaBody = bodyOf((u) => u.includes("/indexes/instant_records/"));
    expect(String(eurekaBody?.params)).toContain(`hitsPerPage=${n}`);
    const sultanBody = bodyOf((u) => u.includes("sultan-center.com"));
    expect(sultanBody?.pagesize).toBe(n);

    const blink = seen.find((s) => s.url.includes("blink.com.kw"));
    // Shopify hops nest the param (`resources[limit]=24`), the plain hop does
    // not (`limit=24`); assert the number behind either shape.
    expect(blink?.url.match(/limit\D*(\d+)/)?.[1]).toBe(String(n));
    // REEA-1770 — Jarir is a disabled lane, so it is not asked here. Its
    // adapter keeps its own width test (jarirHits / Constructor hop).
  });

  itFast("Sultan Center re-searches per word when the whole phrase answers empty (REEA-408)", async () => {
    resetDiscoveryCache();
    // Measured live shape 2026-09-09: the mobile API answers `iPhone 17 Pro`
    // and `لابتوب ديل` with an EMPTY product_list while single words answer
    // rows — the collector must ride the same window with a bounded per-word
    // re-search instead of recording the phrase-shaped zero.
    const calls: string[] = [];
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.includes("sultan-center.com")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { search_data?: string };
        const q = String(body.search_data ?? "");
        calls.push(q);
        const rows =
          q === "inspiron" || q === "dell"
            ? [{ name: "Dell Inspiron 15 Laptop", slug: "dl-i15", price: "299.0000", is_in_stock: "1" }]
            : [];
        return jsonResponse({ status: "1", products: { product_list: rows } });
      }
      return jsonResponse({});
    };
    const { notes } = await collectLiveResults("dell inspiron laptop", { fetchImpl });
    expect(calls[0]).toBe("dell inspiron laptop");
    expect(calls).toContain("dell");
    const sultan = notes.find((n) => n.merchant === "Sultan Center");
    expect((sultan?.hits ?? 0)).toBeGreaterThan(0);
  });

  itFast("keeps the widened page above the thin 12-hit window it replaces", () => {
    // The old 12-hit page measured binding on tail queries (xcite answered a
    // full 12-item page for "airpods pro 2" / "lg gram"); the replacement
    // must stay strictly wider so the depth-of-list fix does not regress.
    expect(LIVE_SEARCH_HITS_PER_PAGE).toBeGreaterThanOrEqual(24);
  });

  itFast("holds the fan-out window no stricter than the per-retailer budget", () => {
    // REEA-156: deployed loads showed retailers answering inside the page's
    // own ~4 s floor being discarded by a stricter attempt window. The
    // attempt ceiling must stay at or above the product-page collection
    // runner's per-retailer budget it is meant to mirror.
    expect(LIVE_SEARCH_TIMEOUT_MS).toBeGreaterThanOrEqual(PER_RETAILER_TIMEOUT_MS);
    // Two bounded rounds (parallel fan-out + enriched retry), each at most
    // the doubled two-step chain — the documented ceiling covers them both.
    expect(LIVE_SEARCH_BUDGET_MS).toBeGreaterThanOrEqual(LIVE_SEARCH_TIMEOUT_MS * 2 * 2);
  });

  itFast("covers the SC window and the follow-up wait inside the run budget (REEA-1001)", () => {
    // The Sultan Center collector's window is its own measured constant (the
    // shared 4 s per-attempt ceiling aborted the lane on the cold ~5.1 s hop
    // shape): it must stay above the measured cold bound and inside the chain
    // ceiling — a window past the budget would be decided by the budget
    // signal anyway, so a wider constant would be dead configuration.
    expect(SULTAN_CENTER_WINDOW_MS).toBeGreaterThan(5_100); // measured cold edge
    expect(SULTAN_CENTER_WINDOW_MS).toBeLessThanOrEqual(LIVE_SEARCH_BUDGET_MS);
    // The follow-up feed's wait must cover the run's convergence ceiling —
    // the previous standalone 8 s literal predated the budget raise, lost the
    // race on every serve, and late offers never folded into the page
    // (REEA-1001). Derived, not independent: a future budget raise carries
    // the wait with it.
    expect(FOLLOW_UP_WAIT_MS).toBe(LIVE_SEARCH_BUDGET_MS);
  });

  describe("country filter (REEA-170)", () => {
    function jsonResponse(body: unknown): Response {
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    }

    itFast("parsers tag hits with their adapter's storefront country", () => {
      const xcite = xciteHits(
        { results: [{ hits: [{ name: "Apple AirPods Pro 2", slug: "app2", price: 74, currency: "KWD", inStock: true }] }] },
        "airpods",
      );
      expect(xcite[0].country).toBe("KW");
      const jarir = jarirHits(
        { response: { results: [{ data: { url: "p/ap2", price: 909, metadata: { name: "Apple AirPods Pro 2" } } }] } },
        "airpods",
      );
      expect(jarir[0].country).toBe("SA");
      const amz = amazonEgHits(
        'x data-component-type="s-search-result" <h2 aria-label="Apple AirPods Pro 2"></h2><span class="a-offscreen">EGP 11,900</span><a href="/dp/AP1234567">y</a>',
        "airpods",
      );
      expect(amz[0].country).toBe("EG");
    });

    itFast("Kuwait selection serves only Kuwait-country hits and skips foreign adapters", async () => {
      resetDiscoveryCache();
      const seen: string[] = [];
      const fetchImpl = async (url: string): Promise<Response> => {
        seen.push(url);
        if (url.includes("xcite.com")) {
          return jsonResponse({ results: [{ hits: [{ name: "Apple AirPods Pro 2", slug: "app2", price: 74, currency: "KWD", inStock: true }] }] });
        }
        if (url.includes("sultan-center.com")) {
          return jsonResponse({ status: "1", products: { product_list: [{ name: "Apple AirPods Pro 2", slug: "app2", price: "69.9000", is_in_stock: "1" }] } });
        }
        return new Response("nope");
      };
      const { products } = await collectLiveResults("airpods", { fetchImpl, country: "KW" });
      expect(products).toHaveLength(1);
      const merchants = products[0].offers.map((o) => o.merchant);
      expect(merchants).toContain("Xcite");
      expect(merchants).toContain("Sultan Center");
      expect(merchants).not.toContain("Jarir");
      expect(merchants).not.toContain("Amazon.eg");
      // Rate-limit citizenship: foreign adapters are not even contacted when
      // their hits could only be filtered out.
      expect(seen.some((u) => u.includes("cnstrc.com"))).toBe(false);
      expect(seen.some((u) => u.includes("amazon.eg"))).toBe(false);
    });

    itFast("Lulu falls through to the Static-IPs hop when both identity paths land on the interstitial (REEA-416)", async () => {
      resetDiscoveryCache();
      // REEA-1051 — this case starts the real jsdom clearance tier (dynamic
      // import + JSDOM construction + the clearance poll) alongside the two
      // identity hops. Measured 9.1 s in a loaded local run, so the vitest 5 s
      // default timeout false-failed on slower hardware while the assertion
      // itself passed. 20 s covers the tier's own 4 s poll bound plus jsdom
      // startup; the test never touches the network (fake fetch).
      // Measured shape 2026-09-10: from cloud egress every rotating identity
      // on the hostname hop returns the CF interstitial, while the per-IP
      // passes (fresh challenge decision per connection) can answer the real
      // JSON-LD page. The Arabic grocery probe must then score the basmati
      // row through the shared gate (ارز/بسمتي → rice/basmati).
      const seen: string[] = [];
      const ld = JSON.stringify({
        "@type": "ItemList",
        itemListElement: [
          {
            "@type": "Item",
            item: {
              "@type": "Product",
              name: "Country Xl Organic Basmati Rice",
              offers: {
                "@type": "Offer",
                price: "2.3100",
                priceCurrency: "KWD",
                availability: "https://schema.org/InStock",
                url: "/en/country-xl-organic-basmati-rice-2-kg",
              },
            },
          },
        ],
      });
      const fetchImpl = async (url: string): Promise<Response> => {
        seen.push(url);
        if (url.startsWith("http://")) {
          return new Response(`<html><head><script type="application/ld+json">${ld}</script></head><body>ok</body></html>`);
        }
        return new Response('<html><head><script>document.cookie="cf_clearance=t"</script></head><body>cf-error-details</body></html>');
      };
      const { notes } = await collectLiveResults("\u0627\u0631\u0632 \u0628\u0633\u0645\u062a\u064a", { fetchImpl, country: "KW" });
      const lulu = notes.find((n) => n.merchant === "Lulu Hypermarket");
      expect(lulu?.hits ?? 0).toBeGreaterThanOrEqual(1);
      expect(seen.some((u) => /^http:\/\/\d/.test(u))).toBe(true);
    }, 20_000);

    itFast("Lulu keeps hopping past a JSON-LD-less CF shell without an error marker (REEA-526)", async () => {
      resetDiscoveryCache();
      // Measured shape on the deployed path 2026-09-10: the CF interstitial
      // (~5.5 KB) carries ZERO application/ld+json blocks and no
      // cf-error-details marker, so a length-and-marker check alone returns
      // it as an answer and the column goes silently zero. Presence of the
      // contract's ld+json blocks is what qualifies a body for the parse;
      // until then the bounded clearance / per-IP hops keep running.
      const seen: string[] = [];
      const ld = JSON.stringify({
        "@type": "ItemList",
        itemListElement: [
          {
            "@type": "Item",
            item: {
              "@type": "Product",
              name: "Country Xl Organic Basmati Rice",
              offers: {
                "@type": "Offer",
                price: "2.3100",
                priceCurrency: "KWD",
                availability: "https://schema.org/InStock",
                url: "/en/country-xl-organic-basmati-rice-2-kg",
              },
            },
          },
        ],
      });
      const fetchImpl = async (url: string): Promise<Response> => {
        seen.push(url);
        if (url.startsWith("http://")) {
          return new Response(`<html><head><script type="application/ld+json">${ld}</script></head><body>ok</body></html>`);
        }
        // Interstitial shell: no ld+json block, no error marker. The inline
        // cookie script lets the bounded clearance pass settle quickly.
        return new Response('<html><head><script>document.cookie="cf_clearance=t"</script></head><body>Verifying your browser</body></html>');
      };
      const { notes } = await collectLiveResults("\u0627\u0631\u0632 \u0628\u0633\u0645\u062a\u064a", { fetchImpl, country: "KW" });
      const lulu = notes.find((n) => n.merchant === "Lulu Hypermarket");
      expect(lulu?.hits ?? 0).toBeGreaterThanOrEqual(1);
      expect(lulu?.error).toBeUndefined();
      expect(seen.some((u) => /^http:\/\/\d/.test(u))).toBe(true);
      // Timeout sizing: the hop chain behind this assertion (identity hop ->
      // bounded JSD clearance poll -> per-IP passes) rides fixed 250/700 ms
      // cadences after the completion clock, measured ~5-6 s on the Vercel
      // builder (REEA-572 pickup log: this case red at 5005 ms there while
      // green on a local shell). Give it a window above the default 5 s so
      // the deploy gate measures the hop logic, not runner speed.
    }, 15000);

    itFast("keeps every Kuwait adapter serving and drops the disabled foreign lanes (REEA-1770)", async () => {
      resetDiscoveryCache();
      const fetchImpl = async (url: string): Promise<Response> => {
        if (url.endsWith("jarir.com/")) {
          return new Response('x searchProviderKeys "key_test123456" y', { headers: { "content-type": "text/html" } });
        }
        if (url.includes("cnstrc.com")) {
          return jsonResponse({ response: { results: [{ data: { url: "p/ap2", price: 909, metadata: { name: "Apple AirPods Pro 2" } } }] } });
        }
        if (url.includes("xcite.com")) {
          return jsonResponse({ results: [{ hits: [{ name: "Apple AirPods Pro 2", slug: "app2", price: 74, currency: "KWD", inStock: true }] }] });
        }
        if (url.includes("amazon.eg")) {
          return new Response('data-component-type="s-search-result" <h2 aria-label="Apple AirPods Pro 2"></h2><span class="a-offscreen">EGP 11,900</span><a href="/dp/AP1234567">y</a>');
        }
        return new Response("nope");
      };
      const { products } = await collectLiveResults("airpods", { fetchImpl });
      expect(products).toHaveLength(1);
      const merchants = products[0].offers.map((o) => o.merchant);
      // The Kuwait store that answered is on the page …
      expect(merchants).toContain("Xcite");
      // … and the disabled lanes never even answered (they were not asked),
      // so their SAR/EGP rows cannot reach the shelf.
      expect(merchants).not.toContain("Jarir");
      expect(merchants).not.toContain("Amazon.eg");
    });
  });
});

describe("collectLiveResultsStaged (REEA-178)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  // Fast KW electronics retailers answer immediately; the two-step Eureka
  // chain and the slow Sultan storefront answer after a short delay — so the
  // first flush must already serve while those hops are still in flight.
  function mixedSpeedFetch(): FetchImplLike {
    return async (url: string): Promise<Response> => {
      if (url.endsWith("eureka.com.kw/")) {
        return new Promise((res) =>
          setTimeout(
            () => res(new Response('<input id="cky" value="APPS1"><input id="srcapk" value="keyStage01">', { headers: { "content-type": "text/html" } })),
            30,
          ),
        );
      }
      if (url.includes("algolia.net")) {
        return new Promise((res) =>
          setTimeout(
            () =>
              res(
                jsonResponse({ hits: [{ itmn: "Samsung Galaxy S26 Ultra", objectID: "9101", clprc: 379, avaqt: 3 }] }),
              ),
            30,
          ),
        );
      }
      if (url.includes("sultan-center.com")) {
        return new Promise((res) =>
          setTimeout(
            () =>
              res(
                jsonResponse({
                  status: "1",
                  products: { product_list: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: "385.0000", is_in_stock: "1" }] },
                }),
              ),
            30,
          ),
        );
      }
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [{ hits: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: 399, currency: "KWD", inStock: true }] }],
        });
      }
      if (url.includes("blink.com.kw")) {
        return jsonResponse({ products: [{ title: "Samsung Galaxy S26 Ultra", handle: "s26u", variants: [{ price: "390.00", available: true }] }] });
      }
      return jsonResponse({});
    };
  }

  type FetchImplLike = (url: string, init?: RequestInit) => Promise<Response>;

  itFast("the first offer lands with the first answer while late merchants stream into the final flush (REEA-277)", async () => {
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", { fetchImpl: mixedSpeedFetch(), country: "KW" });

    // One boundary per KW retailer in the run (the full live rotation).
    expect(staged.stages).toHaveLength(KW_ADAPTER_COUNT);

    const first = await firstPaintedFlush(staged);
    expect(first.products).toHaveLength(1);
    // REEA-277: stage 0 opens when the FIRST round-one answer lands — a fast
    // KW hop is on screen while the delayed Eureka/Sultan hops are still in
    // flight. Each flush renders the tier ladder over everything answered so
    // far, and the converged final carries the full-ranked union.
    // REEA-1466: the lane's answer now includes its live coupon hop, so the
    // first painted flush is whichever fast KW lane completed its own answer
    // first (Xcite or Blink); what REEA-277 pins is that a real answer is on
    // screen while the two-step/delayed lanes are still in flight.
    expect(
      first.products[0].offers.some((o) => o.merchant === "Xcite" || o.merchant === "Blink"),
    ).toBe(true);
    expect(first.notes.some((n) => n.merchant === "Eureka")).toBe(false);
    // AC-3: every snapshot carries its own real completion stamp.
    expect(Date.now() - Date.parse(first.products[0].scrapedAt!)).toBeLessThan(5_000);

    const finalSnap = await staged.final;
    const merchants = new Set(finalSnap.products.flatMap((p) => p.offers.map((o) => o.merchant)));
    // AC-2 on the data side: the early card survives into the final flush as
    // the FIRST card, carrying the merged union (cheapest first).
    expect(finalSnap.products[0].productId).toBe(first.products[0].productId);
    expect(finalSnap.products[0].offers.map((o) => o.price)).toEqual([379, 385, 390, 399]);
    expect(merchants.has("Eureka")).toBe(true);
    expect(merchants.has("Sultan Center")).toBe(true);
    // Merchants whose mocks never answer are all reported as notes (every
    // retailer in the run).
    expect(finalSnap.notes).toHaveLength(KW_ADAPTER_COUNT);
  });

  // REEA-871 — the adapter attempts/failures counters read off the run's own
  // round-one telemetry: one attempt per retailer in the fan-out, a failure
  // only where the adapter returned an error outcome.
  itFast("reports one attempt per round-one adapter and failures only for errored hops (REEA-871)", async () => {
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", { fetchImpl: mixedSpeedFetch(), country: "KW" });
    await staged.final;
    const telemetry = await staged.adapterTelemetry;
    // One attempt per retailer in the fan-out — the same merchants the
    // coverage notes name.
    expect(Object.values(telemetry.attempts).reduce((a, b) => a + b, 0)).toBe(KW_ADAPTER_COUNT);
    expect(Object.keys(telemetry.attempts)).toHaveLength(KW_ADAPTER_COUNT);
    expect(Object.keys(telemetry.attempts)).toEqual(
      expect.arrayContaining(["Xcite", "Blink", "Eureka", "Sultan Center"]),
    );
    // REEA-1207 AC 7B-3 — the fixture answers every hop with a body, but the
    // lanes that cannot prove they parsed a payload settle as blocked failures
    // (that is the defect this AC names: 0 offers was reading as 0 failures).
    // Every lane that DID parse a payload keeps a clean 0-failure record.
    for (const merchant of ["Xcite", "Blink", "Eureka", "Sultan Center", "Jarir", "Amazon.eg"]) {
      expect(telemetry.failures[merchant] ?? 0, `${merchant} has no failure`).toBe(0);
    }
    // The lanes whose hop swallows a shell settle as blocked failures. The set
    // is asserted lane-by-lane rather than as one rigid list: REEA-1221 keeps
    // re-admitting lanes (Next Store rejoined, Lulu's hop shapes are
    // WAF-blocked from every egress), so a lane that starts answering must be
    // free to leave this list without a test rewrite.
    // REEA-1221 — Bomai / Hobby Center / YasO left the fan-out under PM's
    // REEA-1225 ruling ("no addressable catalogue"), so they are not dispatched
    // and cannot record a failure; the lanes still in the fan-out that swallow a
    // shell are the ones asserted here.
    // REEA-1770 — BinSina is a DISABLED lane, so it is never dispatched and
    // cannot record a failure; the served silent-shell lanes are the ones
    // asserted here.
    for (const lane of [
      "Lulu Hypermarket",
      "Nest",
    ]) {
      expect(telemetry.failures[lane], `${lane} counted as a failure`).toBeGreaterThan(0);
    }
    for (const lane of Object.keys(telemetry.failures)) {
      expect(
        ["Lulu Hypermarket", "Nest", "Next Store"],
        `${lane} is a silent-empty lane`,
      ).toContain(lane);
    }

  });

  itFast("counts a failing adapter as attempt + failure after its bounded retry (REEA-871)", async () => {
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: async (url) => {
        if (url.includes("blink.com.kw")) throw new Error("blink down");
        return mixedSpeedFetch()(url);
      },
      country: "KW",
    });
    await staged.final;
    const telemetry = await staged.adapterTelemetry;
    expect(telemetry.attempts["Blink"]).toBe(1);
    expect(telemetry.failures["Blink"]).toBe(1);
    // The healthy lanes keep their clean 1 attempt / 0 failures record.
    expect(telemetry.attempts["Xcite"]).toBe(1);
    expect(telemetry.failures["Xcite"]).toBeUndefined();
  });

  itFast("a memo hit reports empty adapter telemetry — no fan-out ran (REEA-871)", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();
    await collectLiveResultsStaged("xm6", { fetchImpl: mixedSpeedFetch(), cache }).final;
    const warm = collectLiveResultsStaged("xm6", { fetchImpl: mixedSpeedFetch(), cache });
    const telemetry = await warm.adapterTelemetry;
    expect(telemetry).toEqual({ attempts: {}, failures: {} });
  });

  itFast("the final flush equals the blocking path on the same live answers", async () => {
    resetDiscoveryCache();
    const staged = await collectLiveResultsStaged("samsung", { fetchImpl: mixedSpeedFetch(), country: "KW" }).final;
    const blocking = await collectLiveResults("samsung", { fetchImpl: mixedSpeedFetch(), country: "KW" });
    const shape = (s: typeof staged) => s.products.map((p) => [p.productId, p.offers.map((o) => `${o.merchant}:${o.price}`)]);
    expect(shape(staged)).toEqual(shape(blocking));
  });

  // REEA-1070 — the served snapshot now carries the structured partial-
  // response truth, the named savings baseline and epoch collection stamps.
  itFast("stamps responders, savings baseline and epoch collection timestamps (REEA-1070)", async () => {
    resetDiscoveryCache();
    const fetchImpl: FetchImplLike = async (url: string): Promise<Response> => {
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [
            {
              hits: [
                {
                  name: "Apple iPhone 17 Pro 256GB",
                  slug: "iphone-17-pro",
                  price: 189.9,
                  currency: "KWD",
                  inStock: true,
                  unmodifiedPrice: 214,
                },
              ],
            },
          ],
        });
      }
      if (url.includes("blink.com.kw")) {
        return jsonResponse({
          products: [
            {
              title: "Apple iPhone 17 Pro 256GB",
              handle: "iphone-17-pro",
              variants: [{ price: "214.90", available: true }],
            },
          ],
        });
      }
      if (url.includes("sultan-center.com")) throw new Error("sultan down");
      return jsonResponse({});
    };
    const snap = await collectLiveResultsStaged("iphone 17 pro", {
      fetchImpl,
      country: "KW",
    }).final;

    // AC2 — every queried adapter is named, and the answered/no-response
    // groups are structured rather than left for the UI to parse from prose.
    expect(snap.responders).toBeDefined();
    expect(snap.responders!.queried.length).toBe(snap.notes.length);
    expect(snap.responders!.answered).toContain("Xcite");
    expect(snap.responders!.noResponse).toContain("Sultan Center");

    // AC10 — the snapshot carries both the ISO and the epoch moment.
    expect(snap.collectedAt).toBeTruthy();
    expect(typeof snap.collectedAtEpochMs).toBe("number");
    expect(snap.collectedAtEpochMs).toBe(Date.parse(snap.collectedAt!));

    const xcite = snap.products
      .flatMap((p) => p.offers)
      .find((o) => o.merchant === "Xcite");
    expect(xcite).toBeDefined();
    // AC7 — struck − current ±0.01 with the retailer/listed price named.
    expect(xcite!.savings).toEqual({
      amount: 24.1,
      struckPrice: 214,
      currentPrice: 189.9,
      currency: "KWD",
      baseline: {
        merchant: "Xcite",
        listedPrice: 214,
        currency: "KWD",
        kind: "was_price",
        observedAt: xcite!.collectedAt,
        url: xcite!.url,
      },
    });
    expect(typeof xcite!.collectedAtEpochMs).toBe("number");
    expect(snap.products[0].scrapedAtEpochMs).toBe(Date.parse(snap.products[0].scrapedAt!));
  });
});

describe("completion-budget finalize (REEA-398)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  type FetchImplLike = (url: string, init?: RequestInit) => Promise<Response>;

  // The fast hops (Xcite, Blink, the plain-archive retailers) answer at
  // once; the two-step Eureka chain and the Sultan Center storefront land
  // AFTER the finalize deadline but inside the hop window — so the stream
  // closes on budget with the landed offers plus honest coverage notes,
  // while the late ones converge into the follow-up feed right after.
  function lateTailFetch(delayMs = 120): FetchImplLike {
    return async (url: string): Promise<Response> => {
      if (url.endsWith("eureka.com.kw/")) {
        return new Promise((res) =>
          setTimeout(
            () =>
              res(
                new Response('<input id="cky" value="APPS1"><input id="srcapk" value="keyStage01">', {
                  headers: { "content-type": "text/html" },
                }),
              ),
            delayMs,
          ),
        );
      }
      if (url.includes("algolia.net")) {
        return new Promise((res) =>
          setTimeout(
            () =>
              res(
                jsonResponse({ hits: [{ itmn: "Samsung Galaxy S26 Ultra", objectID: "9101", clprc: 379, avaqt: 3 }] }),
              ),
            delayMs,
          ),
        );
      }
      if (url.includes("sultan-center.com")) {
        return new Promise((res) =>
          setTimeout(
            () =>
              res(
                jsonResponse({
                  status: "1",
                  products: { product_list: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: "385.0000", is_in_stock: "1" }] },
                }),
              ),
            delayMs,
          ),
        );
      }
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [{ hits: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: 399, currency: "KWD", inStock: true }] }],
        });
      }
      if (url.includes("blink.com.kw")) {
        return jsonResponse({ products: [{ title: "Samsung Galaxy S26 Ultra", handle: "s26u", variants: [{ price: "390.00", available: true }] }] });
      }
      return jsonResponse({});
    };
  }

  itFast("finalizes on the completion budget with honest coverage notes while late hops are still in flight", async () => {
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", { fetchImpl: lateTailFetch(), country: "KW", deadlineMs: 40 });

    const snap = await staged.final;
    // The finalized document carries everything that landed inside the budget…
    const merchants = new Set(snap.products.flatMap((p) => p.offers.map((o) => o.merchant)));
    expect(merchants.has("Xcite")).toBe(true);
    expect(merchants.has("Eureka")).toBe(false);
    // …plus one honest budget note per still-silent merchant: the coverage
    // line of the FINALIZED page names every gap, with the budget as its
    // reason — across every KW retailer in the run.
    expect(snap.notes).toHaveLength(KW_ADAPTER_COUNT);
    expect(snap.notes.find((n) => n.merchant === "Eureka")?.error).toMatch(/completion budget/);
    expect(snap.notes.find((n) => n.merchant === "Sultan Center")?.error).toMatch(/completion budget/);
    // The page clock sits inside the REEA-693 item-1 first-paint bar: the
    // finalize timer is what caps the worst-case first-offer visibility, so
    // it stays under the 3 s acceptance line (the landing window behind the
    // closed document is widened in lockstep — see STAGE_TAIL_HEADROOM_MS).
    expect(RESULTS_COMPLETION_BUDGET_MS).toBeLessThanOrEqual(3_000);
    // …and the behind-the-response landing window keeps its ~8 s from the run
    // start (REA-645 tier alignment with FOLLOW_UP_WAIT_MS): moving the close
    // clock earlier must not shrink the window late hops may still LAND in.
    expect(RESULTS_COMPLETION_BUDGET_MS + STAGE_TAIL_HEADROOM_MS).toBeGreaterThanOrEqual(7_500);
    // REEA-1516 AC-2 — and the landing window stays inside the documented ~8 s
    // ceiling the follow-up feed and the metrics recording cap assume.
    expect(RESULTS_COMPLETION_BUDGET_MS + STAGE_TAIL_HEADROOM_MS).toBeLessThanOrEqual(8_000);
  });

  itFast("late offers land through the follow-up feed from the SAME run, no second fan-out", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: lateTailFetch(),
      cache,
      country: "KW",
      deadlineMs: 40,
    });

    // Finalized at the budget: only the immediate hops are on the page.
    const finalized = await staged.final;
    expect(finalized.products[0].offers).toHaveLength(2);

    // The follow-up feed reads the SAME in-flight chain: the late Eureka and
    // Sultan hops fold in without any re-fetch of the retailers that already
    // answered — the feed hands over the run's own converged snapshot.
    const late = await followUpSnapshot("samsung");
    expect(late).not.toBeNull();
    const lateMerchants = new Set(late!.products.flatMap((p) => p.offers.map((o) => o.merchant)));
    expect(lateMerchants.has("Eureka")).toBe(true);
    expect(lateMerchants.has("Sultan Center")).toBe(true);
    expect(late!.products[0].offers.map((o) => o.price)).toEqual([379, 385, 390, 399]);

    // REEA-1068 D4 — once this run's converged chain lands, the memo is
    // upgraded from the truncated finalize to the COMPLETE live answer, FRESH
    // (REEA-674 fix 4's truncated-write rule stays for the pre-convergence
    // window). A repeat — including a different spelling of the same
    // dispatched query — is then served the same set the open page reaches
    // through this follow-up, instead of a new partial fan-out. The first
    // document still served the truncated 2-offer shape (asserted above).
    const memo = cache.read<{ products: { offers: unknown[] }[] }>("samsung");
    expect(memo).not.toBeNull();
    expect(memo!.stale).toBe(false);
    expect(memo!.value.products[0].offers).toHaveLength(4);
  });

  itFast("records a usable answer that lands after the finalize deadline as an answered attempt", async () => {
    // REEA-1659 — the clock hypothesis said the page records attempts only
    // inside the finalize + tail window, so a Next Store answer at 7-21 s was
    // "lost". This pins the opposite at the settle point: a hop that answers
    // AFTER the deadline is still one answered attempt in the telemetry (the
    // recording reads the run's own settle, not the closed document), and it
    // is flagged as a late answer so the payload can report it.
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: lateTailFetch(),
      country: "KW",
      deadlineMs: 40,
    });
    await staged.allSettled;
    const telemetry = await staged.adapterTelemetry;
    expect(telemetry.attempts.Eureka).toBe(1);
    expect(telemetry.failures.Eureka ?? 0).toBe(0);
    expect(telemetry.answeredAfterFinalize?.Eureka).toBe(1);
    // The scored basis keeps the same answered attempt; the late counter is a
    // subset, never an extra attempt.
    expect(telemetry.attempts.Eureka).toBeGreaterThanOrEqual(
      telemetry.answeredAfterFinalize?.Eureka ?? 0,
    );
  });
});

describe("query memo window (REEA-291 AC5)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  // Every hop answers instantly; Xcite is the one retailer with an offer so
  // the converged snapshot is non-empty and rides the write-through.
  function countingFetch(calls: string[]) {
    return async (url: string): Promise<Response> => {
      calls.push(url);
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [{ hits: [{ name: "Sony WH-1000XM6", slug: "xm6", price: 120, currency: "KWD", inStock: true }] }],
        });
      }
      return jsonResponse({});
    };
  }

  itFast("a repeat inside the fresh window serves the cached live answer with no second hop", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();
    const calls: string[] = [];
    const fetchImpl = countingFetch(calls);

    const cold = await collectLiveResultsStaged("xm6", { fetchImpl, cache }).final;
    expect(cold.products).toHaveLength(1);
    const coldCalls = calls.length;
    expect(cache.size()).toBe(1);

    // Repeat of the SAME query inside the fresh window: the last live answer
    // serves immediately and NO hop runs — the AC5 ≤50% ratio rides on this
    // being zero-hop. The memo keys on the NORMALIZED QUERY STRING ONLY, so
    // a differently-cased/padded repeat shares the entry (no fork).
    const warm = await collectLiveResultsStaged(" XM6 ", { fetchImpl, cache }).final;
    expect(calls.length).toBe(coldCalls);
    expect(warm.products).toEqual(cold.products);
  });

  itFast("the explicit Refresh re-runs the live fan-out inside the fresh window", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();
    const calls: string[] = [];
    const fetchImpl = countingFetch(calls);

    await collectLiveResultsStaged("xm6", { fetchImpl, cache }).final;
    const coldCalls = calls.length;

    // AC4's Refresh: no fresh-window shortcut. The cached answer still leads
    // as the served document, the live fan-out re-runs behind it, and the
    // fresh stamps ride the converged write-through.
    // REEA-1516 AC-2 — the served document closes on the replay (one stage);
    // the deepening arrives through the registered follow-up, not by holding
    // the stream open for the live chain.
    const refreshed = collectLiveResultsStaged("xm6", { fetchImpl, cache, refresh: true });
    expect(refreshed.stages.length).toBe(1);
    const finalSnap = await refreshed.final;
    expect(calls.length).toBeGreaterThan(coldCalls);
    expect(finalSnap.products).toHaveLength(1);
  });
});

describe("memo stabilize guard (REA-674 AC4 round 2)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  // One query, per-round card shape: `count` merchants answer (Xcite first,
  // then Blink, then the Sultan hop), optionally behind a small hop delay so
  // two overlapping rounds finish in a fixed order. All three titles merge
  // into ONE REEA-486 card whose offer rows tell the rounds apart — same
  // cross-merchant merge the late-tail fixture above pins.
  function shapedFetch(count: number, delayMs = 0) {
    return async (url: string): Promise<Response> => {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [{ hits: [{ name: "Sony WH-1000XM6", slug: "xm6", price: 199, currency: "KWD", inStock: true }] }],
        });
      }
      if (count >= 2 && url.includes("blink.com.kw")) {
        return jsonResponse({
          resources: { results: { products: [{ title: "Sony WH-1000XM6", handle: "xm6", available: true, price: "189.000" }] } },
        });
      }
      if (count >= 3 && url.includes("algolia.net")) {
        return jsonResponse({ hits: [{ itmn: "Sony WH-1000XM6", objectID: "xm6-s", clprc: 179, avaqt: 2 }] });
      }
      return jsonResponse({});
    };
  }

  // Card shape read the way the shopper sees it: the offer rows behind the
  // merged identities (same series titles merge into one REEA-486 card, so
  // identity count alone would not tell the rounds apart).
  function offerCount(snap: { products: { offers: unknown[] }[] } | null): number {
    return snap === null ? -1 : snap.products.reduce((n, p) => n + p.offers.length, 0);
  }

  itFast("the later FINAL of overlapping rounds preserves the fresh write, riding the feed instead", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();

    // Two GETs of the SAME cold query in one tick (page load + follow-up,
    // or two shoppers): both miss, both run live. Round A answers instantly
    // with two offer rows; round B answers 30 ms later with one row.
    const a = collectLiveResultsStaged("xm6", { fetchImpl: shapedFetch(2), cache });
    const b = collectLiveResultsStaged("xm6", { fetchImpl: shapedFetch(1, 30), cache });

    const aFinal = await a.final;
    expect(offerCount(aFinal)).toBe(2);
    const bFinal = await b.final;
    expect(offerCount(bFinal)).toBe(1);

    // preserveFreshWrite: round A's FINAL owns the fresh window, round B's
    // differently-shaped FINAL does NOT swap it underneath the repeats that
    // are already serving A — the round-2 ~49/~20 alternation came exactly
    // from that swap. B's own answer still closes its caller and lands in
    // this round's follow-up feed for the OPEN page.
    const memo = cache.read<{ products: { offers: unknown[] }[] }>("xm6");
    expect(memo).not.toBeNull();
    expect(offerCount(memo!.value)).toBe(2);
    const feed = await followUpSnapshot("xm6");
    expect(feed).not.toBeNull();
    expect(offerCount(feed)).toBe(1);

    // And the guard is STABLE, not a one-shot: a plain repeat inside the
    // fresh window serves round A's shape with no second hop at all.
    const repeat = await collectLiveResultsStaged("xm6", { fetchImpl: shapedFetch(2), cache }).final;
    expect(offerCount(repeat)).toBe(2);
  });

  itFast("the deliberate stamp movers keep their teeth: Refresh past a fresh write, stale rounds past the window", async () => {
    resetDiscoveryCache();
    let nowMs = 0;
    const cache = createQueryCache(() => nowMs);

    // Round 1 writes the entry at t=0 with one row.
    await collectLiveResultsStaged("xm6", { fetchImpl: shapedFetch(1), cache }).final;

    // Inside the SAME fresh window, the explicit Refresh is the deliberate
    // restamper (REA-291 AC4): its round re-runs live and its FINAL writes
    // past the guard on intent.
    nowMs = 1_000;
    const refreshed = await collectLiveResultsStaged("xm6", { fetchImpl: shapedFetch(2), cache, refresh: true }).final;
    expect(offerCount(refreshed)).toBe(2);
    expect(offerCount(cache.read<{ products: { offers: unknown[] }[] }>("xm6")!.value)).toBe(2);

    // Past the fresh edge a plain round refreshes honestly, so age never
    // exceeds the documented serving band — the guard protects a FRESH
    // entry, not a stale one. (Age is measured against the Refresh write
    // at t=1_000, so the clock steps just past FRESH + that stamp.)
    nowMs = QUERY_CACHE_FRESH_MS + 1_001;
    await collectLiveResultsStaged("xm6", { fetchImpl: shapedFetch(1), cache }).final;
    expect(offerCount(cache.read<{ products: { offers: unknown[] }[] }>("xm6")!.value)).toBe(1);
  });
});

describe("brand chain (REEA-189)", () => {
  itFast("reads the retailer brand field into hits when the contract carries one", () => {
    const hits = xciteHits(
      { results: [{ hits: [{ name: "Sony WH-1000XM6 Wireless Headphones", slug: "xm6", price: 120, currency: "KWD", inStock: true, brand: "SONY" }] }] },
      "wh-1000xm6",
    );
    expect(hits[0].brand).toBe("SONY");
  });

  itFast("Shopify vendor rides into the hit brand", () => {
    const hits = blinkHits(
      { products: [{ title: "Bose QuietComfort Ultra Earbuds", handle: "qcues", vendor: "Bose", variants: [{ price: "89.00", available: true }] }] },
      "bose quietcomfort",
    );
    expect(hits[0].brand).toBe("Bose");
  });

  itFast("a retailer without a brand field inherits the merged group's first brand", () => {
    const products = groupHits("bose qc", [
      { title: "Bose QuietComfort Ultra Earbuds", merchant: "Xcite", country: "KW", price: 90, currency: "KWD", url: "https://www.xcite.com/qc/p", inStock: true, brand: "BOSE" },
      { title: "Bose QuietComfort Ultra Earbuds Black", merchant: "Eureka", country: "KW", price: 85, currency: "KWD", url: "https://www.eureka.com.kw/qc", inStock: true },
    ]);
    const card = products.find((p) => p.offers.some((o) => o.merchant === "Eureka"));
    expect(card?.brand).toBe("Bose");
  });

  itFast("artifact stop-values and missing fields fall back to the curated title match, never a first word", () => {
    const products = groupHits("compatible airfryer", [
      { title: "Airfryer XL Basket Non-Stick", merchant: "Xcite", country: "KW", price: 25, currency: "KWD", url: "https://www.xcite.com/af/p", inStock: true, brand: "Case" },
      { title: "Compatible with Philips Airfryer XL", merchant: "Eureka", country: "KW", price: 22, currency: "KWD", url: "https://www.eureka.com.kw/af", inStock: true },
    ]);
    // "Case"/missing brand → curated whole-word match on the title, not the first word.
    expect(products.find((p) => p.title.startsWith("Compatible"))?.brand).toBe("Philips");
    // No curated brand anywhere and a stop-value field → honest "no brand line".
    const plain = groupHits("basket", [
      { title: "Basket Non-Stick 5L", merchant: "Xcite", country: "KW", price: 9, currency: "KWD", url: "https://www.xcite.com/b/p", inStock: true, brand: "Privacy" },
    ]);
    expect(plain[0].brand).toBe("");
  });
});

describe("relevance-first ranking (REEA-213 Bet 1, REEA-211 acceptance)", () => {
  itFast("query `iPhone 17 Pro`: phone cards lead, plain Pro before Pro Max, the cheap case sits below", () => {
    const products = groupHitsAll("iPhone 17 Pro", [
      hit({ title: "Techpick Bundle Pack for Apple iPhone 17 Pro Series", merchant: "Blink", price: 19.9, url: "https://blink.example/pack", brand: "Techpick" }),
      hit({ title: "Apple iPhone 17 Pro Max 512GB Black", merchant: "Jarir", country: "SA", currency: "SAR", price: 470, url: "https://jarir.example/17pm", brand: "Apple" }),
      hit({ title: "Case for iPhone 17 Pro Silicone Cover Black", merchant: "Amazon.eg", country: "EG", currency: "EGP", price: 9.9, url: "https://amazon.example/dp/c1", brand: "RINGKE" }),
      hit({ title: "Apple iPhone 17 Pro Max 256GB Black", merchant: "Eureka", price: 429.9, url: "https://eureka.example/17pm", brand: "Apple" }),
      hit({ title: "Apple iPhone 17 Pro, 256 GB Black", merchant: "Xcite", price: 449.9, url: "https://xcite.example/17p", brand: "Apple" }),
      hit({ title: "Razer Viper V4 Pro Wireless Gaming Mouse for iPhone", merchant: "Blink", price: 29, url: "https://blink.example/mouse", brand: "Razer" }),
    ]);
    // Tier 1 (head-name phones) before tier 2 (accessories) before tier 3
    // (single-token cross-category); price never blends the blocks: the cheap
    // case and bundle outrank nothing above the phone block. REEA-1068 — a
    // "bundle" pack is an accessory class, so it sorts inside the accessory
    // block (cross-retailer breadth puts Blink's bundle ahead of Amazon.eg's
    // case) instead of competing with the phones on price.
    expect(products.map((p) => p.title)).toEqual([
      "Apple iPhone 17 Pro, 256 GB Black",
      "Apple iPhone 17 Pro Max 256GB Black",
      "Apple iPhone 17 Pro Max 512GB Black",
      "Techpick Bundle Pack for Apple iPhone 17 Pro Series",
      "Case for iPhone 17 Pro Silicone Cover Black",
      "Razer Viper V4 Pro Wireless Gaming Mouse for iPhone",
    ]);
    // Single badge: the first in-stock card of the final order is a phone,
    // never the cheaper Amazon.eg case card.
    expect(bestBadgeIndex(products)).toBe(0);
  });

  itFast("query `غسالة`: branded washers beat the toy, paint variants last, badge on the washer", () => {
    const washer = hit({ title: "غسالة فريش 10 كجم حوض واحد", merchant: "Xcite", price: 89, url: "https://xcite.example/w1", brand: "Fresh" });
    const toy = hit({ title: "غسالة، لعب الاطفال التظاهر", merchant: "Jarir", country: "SA", currency: "SAR", price: 12, url: "https://jarir.example/toy", brand: "Non Branded" });
    const paint = hit({ title: "Marabu Air Top Color 250ml آمن للغسل في غسالة الاطباق", merchant: "Sultan Center", price: 4, url: "https://sultan.example/p1", brand: "Marabu" });
    const products = groupHitsAll("غسالة", [paint, toy, washer]);
    expect(products.map((p) => p.title)).toEqual([
      "غسالة فريش 10 كجم حوض واحد",
      "غسالة، لعب الاطفال التظاهر",
      "Marabu Air Top Color 250ml آمن للغسل في غسالة الاطباق",
    ]);
    // Accepted tradeoff: the branded washer keeps the badge though the toy
    // and the paint are cheaper.
    expect(bestBadgeIndex(products)).toBe(0);
  });

  itFast("query `iPhone 17 Pro Max`: Pro Max phones lead, plain Pro falls below them", () => {
    const products = groupHitsAll("iPhone 17 Pro Max", [
      hit({ title: "Clear Case for iPhone 17 Pro Max Silicone", merchant: "Blink", price: 9.9, url: "https://blink.example/c2", brand: "RINGKE" }),
      hit({ title: "Apple iPhone 17 Pro Max, 512 GB Black", merchant: "Jarir", country: "SA", currency: "SAR", price: 470, url: "https://jarir.example/17pm5", brand: "Apple" }),
      hit({ title: "Apple iPhone 17 Pro Max 256GB Black", merchant: "Eureka", price: 429.9, url: "https://eureka.example/17pm", brand: "Apple" }),
      hit({ title: "Apple iPhone 17 Pro, 256 GB Black", merchant: "Xcite", price: 449.9, url: "https://xcite.example/17p", brand: "Apple" }),
    ]);
    expect(products.map((p) => p.title)).toEqual([
      "Apple iPhone 17 Pro Max 256GB Black",
      "Apple iPhone 17 Pro Max, 512 GB Black",
      "Clear Case for iPhone 17 Pro Max Silicone",
      "Apple iPhone 17 Pro, 256 GB Black",
    ]);
    expect(bestBadgeIndex(products)).toBe(0);
  });

  itFast("REEA-222: a zero-token cross-category card sits below the phones, badge on the cheapest Pro Max", () => {
    // Live-shape repro from QA (REEA-222 Q3): the cheap Instax camera
    // answers none of the query tokens; it must not ride the lead bucket on
    // its low price and steal the single badge from the phones.
    const products = groupHitsAll("iPhone 17 Pro Max", [
      hit({ title: "Fujifilm Instax Mini 41 Instant Camera, Classic Design", merchant: "Blink", price: 44, url: "https://blink.example/instax", brand: "Fujifilm" }),
      hit({ title: "Apple iPhone 17 Pro Max 256GB Orange", merchant: "Xcite", price: 379.9, url: "https://xcite.example/17pmo", brand: "Apple" }),
      hit({ title: "Apple iPhone 17 Pro Max 512GB Black", merchant: "Jarir", country: "SA", currency: "SAR", price: 429.9, url: "https://jarir.example/17pm5", brand: "Apple" }),
    ]);
    expect(products.map((p) => p.title)).toEqual([
      "Apple iPhone 17 Pro Max 256GB Orange",
      "Apple iPhone 17 Pro Max 512GB Black",
      "Fujifilm Instax Mini 41 Instant Camera, Classic Design",
    ]);
    // The badge follows the lead phone card, never the cheaper camera.
    expect(bestBadgeIndex(products)).toBe(0);
  });

  itFast("query `Case for iPhone 17 Pro`: the ladder flips — case cards lead the phones", () => {
    const products = groupHits("Case for iPhone 17 Pro", [
      hit({ title: "Apple iPhone 17 Pro Max, 256 GB Black", merchant: "Jarir", country: "SA", currency: "SAR", price: 470, url: "https://jarir.example/17pm", brand: "Apple" }),
      hit({ title: "Case for iPhone 17 Pro Silicone Cover Black", merchant: "Amazon.eg", country: "EG", currency: "EGP", price: 9.9, url: "https://amazon.example/dp/c1", brand: "RINGKE" }),
    ]);
    expect(products.map((p) => p.title)).toEqual([
      "Case for iPhone 17 Pro Silicone Cover Black",
      "Apple iPhone 17 Pro Max, 256 GB Black",
    ]);
    // REEA-1142 — the badge is market-scoped: the EG case card is the local
    // lead under an Egypt surface.
    expect(bestBadgeIndex(products, "EG")).toBe(0);
  });

  itFast("query `غسّالة` with shadda returns the identical order of `غسالة`", () => {
    const fixtures = [
      hit({ title: "Marabu Air Top Color 250ml آمن للغسل في غسالة الاطباق", merchant: "Sultan Center", price: 4, url: "https://sultan.example/p1", brand: "Marabu" }),
      hit({ title: "غسالة، لعب الاطفال التظاهر", merchant: "Jarir", country: "SA", currency: "SAR", price: 12, url: "https://jarir.example/toy", brand: "Non Branded" }),
      hit({ title: "غسالة فريش 10 كجم حوض واحد", merchant: "Xcite", price: 89, url: "https://xcite.example/w1", brand: "Fresh" }),
    ];
    const plain = groupHits("غسالة", fixtures);
    const vowelled = groupHits("غسّالة", fixtures);
    expect(vowelled.map((p) => p.title)).toEqual(plain.map((p) => p.title));
    expect(vowelled.length).toBeGreaterThan(0);
  });
});

describe("whole-chain budget signal (REEA-224 F4)", () => {
  itFast("threads a signal into every hop fetch of the blocking path", async () => {
    const signals: unknown[] = [];
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      signals.push(init?.signal);
      return new Response("<html>no cards</html>");
    };
    // REEA-1770 — the served market is Kuwait; a country: "EG" run would
    // dispatch only Amazon.eg, which is a disabled lane (zero collectors).
    await collectLiveResults("airpods", { fetchImpl, country: "KW" });
    expect(signals.length).toBeGreaterThan(0);
    // Every hop carried the joined budget|attempt signal — the abort path
    // exists end to end, not just on the per-attempt windows.
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });

  itFast("cuts a stalled retailer at the bounded hop window instead of hanging", async () => {
    resetDiscoveryCache();
    // Stall-until-abort fixture: the promise only settles when the threaded
    // signal fires. Without budget threading through fetchChecked there is no
    // event at all and this call would hang until the harness timeout.
    const stalled = (_url: string, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((resolve) => {
        const signal = init?.signal;
        const settle = () => resolve(new Response(JSON.stringify({ hits: [], products: [], results: [] })));
        if (!signal) return;
        if (signal.aborted) settle();
        else signal.addEventListener("abort", settle, { once: true });
      });
    // REEA-1906 — the same stalled-hop fixture with an INJECTED short window
    // (the production chain threads its own 16 s budget through every hop; the
    // test injects 600 ms so the boundary is asserted without an 8 s wait).
    const injectedWindowMs = 600;
    const t0 = Date.now();
    const { notes } = await collectLiveResults("samsung", {
      fetchImpl: stalled,
      country: "KW",
      signal: AbortSignal.timeout(injectedWindowMs),
      deadlineMs: injectedWindowMs,
    });
    const elapsed = Date.now() - t0;
    // The stalled chain settles on the injected window, never drifting past
    // the documented LIVE_SEARCH_BUDGET_MS ceiling.
    expect(elapsed).toBeLessThan(injectedWindowMs + 2_000);
    expect(elapsed).toBeLessThan(LIVE_SEARCH_BUDGET_MS + 2_000);
    // Graceful degradation: every silent retailer is still reported (all
    // KW collectors are stalled here, REEA-378 included).
    expect(notes).toHaveLength(KW_ADAPTER_COUNT);
  }, 25_000);
});

describe("REA-290 — retry once with backoff + per-query coverage line", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  itFast("retries a 403-blipped retailer once and serves its offers", async () => {
    resetDiscoveryCache();
    let xciteCalls = 0;
    const fetchImpl = async (url: string): Promise<Response> => {
      if (url.includes("xcite.com")) {
        // REEA-1466 — the coupon hop reads the PDP after the answer; it is not
        // part of the REEA-290 retry ladder, so only the search hop counts.
        if (!url.includes("/api/algolia/proxy")) return jsonResponse({});
        xciteCalls++;
        if (xciteCalls === 1) return new Response("forbidden", { status: 403 });
        return jsonResponse({
          results: [{ hits: [{ name: "AirPods Pro", slug: "app", price: 74, currency: "KWD", inStock: true }] }],
        });
      }
      return new Response("{}");
    };
    const { products, notes } = await collectLiveResults("airpods pro", { fetchImpl, country: "KW" });
    // Exactly one bounded retry — attempt + backoff + attempt, then served.
    expect(xciteCalls).toBe(2);
    expect(notes.find((n) => n.merchant === "Xcite")?.error).toBeFalsy();
    expect(products.some((p) => p.offers.some((o) => o.merchant === "Xcite"))).toBe(true);
  });

  itFast("names a stuck 403 retailer in the note after the retry, others keep serving", async () => {
    resetDiscoveryCache();
    let blinkCalls = 0;
    const fetchImpl = async (url: string): Promise<Response> => {
      if (url.includes("blink.com.kw")) {
        blinkCalls++;
        return new Response("forbidden", { status: 403 });
      }
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [{ hits: [{ name: "AirPods Pro", slug: "app", price: 74, currency: "KWD", inStock: true }] }],
        });
      }
      return new Response("{}");
    };
    const { products, notes } = await collectLiveResults("airpods pro", { fetchImpl, country: "KW" });
    // REEA-1695 — Blink rides the shared Shopify edge and now owns its retry
    // (`ownsRetry`): its hop answers the transient 429/503 class with one
    // polite pause and a single retry, and the settle point must not stack a
    // second full round on top of it — that second round is what kept the
    // shared per-IP throttle hot for all six lanes. A 403 is a terminal block,
    // so ONE attempt is the honest request count (the REEA-149 deepen round
    // answers the enriched query too — title equals the query here, so it
    // stays out).
    expect(blinkCalls).toBe(1);
    expect(notes.find((n) => n.merchant === "Blink")).toMatchObject({ error: "HTTP 403", hits: 0 });
    // Graceful degradation: the failing retailer never blanks the others.
    expect(products.some((p) => p.offers.some((o) => o.merchant === "Xcite"))).toBe(true);
  });

  itFast("states who answered and who did not, in fixed adapter order", () => {
    // Arrival order (Blink first) must not leak into the sentence — the same
    // settled set reads identically on consecutive loads (REEA-254 rule).
    expect(
      coverageLine([
        { merchant: "Blink", hits: 3 },
        { merchant: "Jarir", hits: 0, error: "HTTP 403" },
        { merchant: "Xcite", hits: 2 },
      ]),
    ).toBe(
      // REEA-1143 — every page now leads with the aggregate run scale, then
      // the named lane detail. Counts only in the aggregate (no per-store
      // identifiers); the names stay in the shipped sentences.
      "3 stores checked · 2 carry this · 1 failed. No response from Jarir. Prices from Xcite and Blink.",
    );
    // REEA-574 R1 — a success-but-empty answer renders no offer row, so the
    // merchant is named NOWHERE: not a contributor, not a gap. Kept offers
    // (hits ≥ 1) still ride the sentence in fixed adapter order. REEA-1143:
    // the aggregate still states the scale ("1 store checked · none carry
    // this") — counts are not the lane noise R1 forbids.
    expect(coverageLine([{ merchant: "Eureka", hits: 0 }])).toBe(
      "1 store checked · none carry this.",
    );
    expect(coverageLine([{ merchant: "Eureka", hits: 1 }])).toBe(
      "1 store checked · 1 carries this. Prices from Eureka.",
    );
    expect(coverageLine([{ merchant: "Xcite", hits: 2 }, { merchant: "Blink", hits: 1 }])).toBe(
      "2 stores checked · 2 carry this. Prices from Xcite and Blink.",
    );
    expect(coverageLine([{ merchant: "Blink", hits: 0, error: "timeout" }, { merchant: "Xcite", hits: 0, error: "timeout" }])).toBe(
      "2 stores checked · none carry this · 2 failed. No response from Xcite and Blink.",
    );
    // Empty contributor set hides the contributor sentence — an empty page
    // shows no phantom merchant list (R1/R3). Errored adapters keep their own
    // truthful half with unchanged semantics.
    expect(coverageLine([{ merchant: "Blink", hits: 0, error: "timeout" }, { merchant: "Xcite", hits: 0 }])).toBe(
      "2 stores checked · none carry this · 1 failed · 1 empty. No response from Blink.",
    );
    // Nothing collected yet: no line, no flicker.
    expect(coverageLine([])).toBe("");
  });

  itFast("lists contributors from the rendered rows themselves, AR join byte-stable (REEA-574 R1)", () => {
    const product = (id: string, merchants: string[]): NormalizedProduct => ({
      productId: id,
      title: `Product ${id}`,
      brand: "B",
      offers: merchants.map((m) => ({ merchant: m, price: 1, currency: "KWD", url: `https://${m}.example`, inStock: true })),
      coupons: [],
      variations: [],
      alternatives: [],
    });
    const notes = [
      { merchant: "Xcite", hits: 2 },
      { merchant: "Eureka", hits: 1 },
      { merchant: "Sultan Center", hits: 4 },
    ];
    // Only Eureka + Sultan Center carry rows on this paint (Xcite's offers
    // filtered away by the country selection): Eureka ranks first in adapter
    // order even though Xcite answered more elsewhere.
    // REEA-1294 AC1 — the aggregate counts the merchants whose rows RENDER
    // (Eureka + Sultan Center); Xcite answered but its rows are not on this
    // shelf, so it is the honest "similar" bucket, not a promised carrier.
    expect(coverageLine(notes, "en", [product("p", ["Sultan Center", "Eureka"])])).toBe(
      "3 stores checked · 2 carry this · 1 store had similar items, none matched. Prices from Eureka and Sultan Center.",
    );
    // AR: same helper, Arabic connective before the last name, half-width commas.
    expect(coverageLine(notes, "ar", [product("p", ["Sultan Center", "Eureka"])]).trim()).toBe(
      "تم فحص 3 متاجر · متجران يوفّران هذا · متجر واحد لديه عناصر مشابهة، لا مطابقة. الأسعار من Eureka وSultan Center.",
    );
    // REEA-1238 AC 7B-4 — a merchant whose rows RENDERED is a contributor even
    // when its note carries an error: it counts as answered, never as a failed
    // lane above the named gap list, so the aggregate and the sentence agree.
    // REEA-1294 AC1 — the aggregate counts only the rows this shelf paints
    // (Jarir); the three lanes that answered without a rendered row are the
    // honest "similar" bucket, so the count cannot promise them.
    expect(coverageLine([...notes, { merchant: "Jarir", hits: 0, error: "timeout" }], "en", [product("p", ["Jarir"])])).toBe(
      "4 stores checked · 1 carries this · 3 stores had similar items, none matched. Prices from Jarir.",
    );
    // Zero rendered rows, no failures, no empty answers → the contributor
    // half stays hidden (REEA-574 R1). REEA-1247 AC1 — those lanes answered
    // with hits but none of them reached the shelf, so the aggregate says
    // "none carry this" and names what they returned instead of claiming
    // three stores carry a query whose page renders zero offers.
    expect(coverageLine(notes, "en", [])).toBe(
      "3 stores checked · none carry this · 3 stores had similar items, none matched.",
    );
  });

  itFast("REEA-1068 D1 — a zero-row page names the lanes that failed or answered empty", () => {
    // QA live repro on `panadol`: Aster Pharmacy and BinSina missed the
    // completion budget, Nahdi answered with zero hits, and Danube Home's
    // four Panadol rows were outside the Kuwait scope. The page said only
    // "No match found" and the coverage line was empty — a shopper had no
    // way to tell a real zero from a lane outage.
    const notes = [
      { merchant: "Aster Pharmacy", hits: 0, error: "no response within budget" },
      { merchant: "Nahdi", hits: 0 },
      { merchant: "BinSina", hits: 0, error: "no response within budget" },
      // Answered with rows, but the Kuwait-scoped settled view dropped them:
      // it must NOT appear as a contributor on a zero-row page.
      { merchant: "Danube Home", hits: 4 },
    ];
    expect(coverageLine(notes, "en", [])).toBe(
      // REEA-1143 — the thin/zero page states the aggregate scale first, then
      // names the lanes. REEA-1247 AC1 — Danube Home's four rows never reached
      // the shelf, so it is a "similar items" lane, not a "carries this" lane.
      "4 stores checked · none carry this · 1 store had similar items, none matched · 2 failed · 1 empty. No response from Aster Pharmacy and BinSina. No match at Nahdi.",
    );
    expect(coverageLine(notes, "en", [])).not.toContain("Prices from");
    // AR/RTL — same facts, Arabic sentence shapes, isolated Latin names.
    expect(coverageLine(notes, "ar", []).trim()).toBe(
      "تم فحص 4 متاجر · لا أحد يوفّر هذا · متجر واحد لديه عناصر مشابهة، لا مطابقة · لم يستجب 2 · 1 بلا مطابقة. لم تستجب Aster Pharmacy وBinSina هذه المرة. لا توجد مطابقة لدى Nahdi.",
    );
    // One statement per lane: an unreachable lane is not also "no response".
    expect(coverageLine(notes, "en", [], ["Aster Pharmacy"])).toBe(
      "4 stores checked · none carry this · 1 store had similar items, none matched · 2 failed · 1 empty. Unreachable: Aster Pharmacy. No response from BinSina. No match at Nahdi.",
    );
    // A GENUINE zero (every lane answered, all with nothing) keeps the lane
    // list quiet — naming twenty empty lanes would just be noise — but the
    // aggregate scale still states the check was thorough (REEA-1143).
    expect(
      coverageLine(
        [
          { merchant: "Xcite", hits: 0 },
          { merchant: "Blink", hits: 0 },
          { merchant: "Eureka", hits: 0 },
        ],
        "en",
        [],
      ),
    ).toBe("3 stores checked · none carry this.");
  });
});

describe("REEA-270 — Kuwait batch two adapters", () => {
  itFast("switchHits reads the suggest envelope with KWD figures and the KW tag", () => {
    // Live shape (switch.com.kw/search/suggest.json, captured 2026-09-08):
    // price/availability ride the product itself in the suggest envelope —
    // the fold feeds them into the same guard chain as blink's hop.
    const hits = switchHits(
      {
        resources: {
          results: {
            products: [
              { title: "Nike Air Max Dn Mens Shoes", handle: "nike-air-max-dn", available: true, price: "25.000", vendor: "Nike" },
              { title: "Cotton Pads 50g", handle: "cotton-pads", available: true, price: "1.000" },
            ],
          },
        },
      },
      "nike",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      merchant: "Switch",
      country: "KW",
      brand: "Nike",
      price: 25,
      currency: "KWD",
      url: "https://switch.com.kw/products/nike-air-max-dn",
      inStock: true,
    });
  });

  itFast("switchHits folds the classic products.json envelope too, compare-at becomes wasPrice", () => {
    // The newest-page hop answers the classic {products:[{variants:[…]}]}
    // shape; the shared fold keeps the wasPrice convention of quadraHits.
    const hits = switchHits(
      {
        products: [
          {
            title: "Adidas Gazelle Trainer",
            handle: "gazelle",
            variants: [{ price: "19.00", compare_at_price: "29.00", available: false }],
          },
        ],
      },
      "adidas gazelle",
    );
    expect(hits[0]).toMatchObject({ merchant: "Switch", price: 19, wasPrice: 29, inStock: false });
  });

  itFast("wibiHits and zayoomHits read their suggest envelopes with store-native URLs", () => {
    const payload = {
      resources: {
        results: {
          products: [
            { title: "Dyson V15 Detect Absolute", handle: "dyson-v15", available: true, price: "120.000", vendor: "Dyson" },
          ],
        },
      },
    };
    expect(wibiHits(payload, "dyson v15")[0]).toMatchObject({
      merchant: "Wibi",
      country: "KW",
      price: 120,
      currency: "KWD",
      url: "https://wibi.com.kw/products/dyson-v15",
    });
    expect(zayoomHits(payload, "dyson v15")[0]).toMatchObject({
      merchant: "Zayoom",
      country: "KW",
      price: 120,
      url: "https://zayoom.com/products/dyson-v15",
    });
  });

  itFast("astoreHits drops handle-less rows like the other Shopify parsers", () => {
    const hits = astoreHits(
      {
        products: [
          { title: "Nescafe Classic 200g", variants: [{ price: "2.50" }] },
          { title: "Nescafe Gold 50g", handle: "nescafe-gold", variants: [{ price: "1.25", available: true }] },
        ],
      },
      "nescafe",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ merchant: "Astore", country: "KW", price: 1.25, currency: "KWD" });
  });

  itFast("yousifiHits reads WooCommerce archive cards off the product search page", () => {
    // Same WooCommerce/Electro card shape as the PC Kuwait archive hop (the
    // shared scanWooCards scanner): loop link wraps the h2 title, lone price
    // span when no promo runs, KD spelled as KWD.
    const html =
      '<li class="product"><a href="https://www.yousifi.com.kw/shop/nestle-nescafe-classic/" class="woocommerce-loop-product__link">' +
      '<h2 class="woocommerce-loop-product__title">Nescafe Classic Coffee 200g</h2></a>' +
      '<span class="price"><span class="woocommerce-Price-amount amount"><span class="woocommerce-Price-currencySymbol">KD</span>&nbsp;2.250</span></span></li>';
    const hits = yousifiHits(html, "nescafe coffee");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      merchant: "Yousifi",
      country: "KW",
      price: 2.25,
      currency: "KWD",
      url: "https://www.yousifi.com.kw/shop/nestle-nescafe-classic/",
    });
  });

  itFast("asterHits reads hydration records off the Aster search SSR payload", () => {
    // Record shape measured live 2026-09-09 off the myaster.com search hop:
    // inline sku/name/brand/inStock records, promo price as special_price
    // under the list price, productUrl as a /p/<slug>/<sku> path, titles
    // carrying \u0026 escapes. A second record with no query coverage must
    // stay out of the hits.
    const html =
      '<div id="__next"><script>{"sku":"1068110","name":"Vichy Dercos Serum 90ml \\u0026 more",' +
      '"brand":"Vichy","quantity":3,"inStock":true,' +
      '"productUrl":"/p/vichy-serum/1068110","itemLabels":["NONRX"],"currency":"KD",' +
      '"price":9.9,"special_price":7.4,"media_gallery_entries":[{"url":"https://media.myaster.com/x.jpg"}]},' +
      '{"sku":"1068111","name":"Duracell batteries AA","brand":"Duracell","quantity":2,"inStock":false,' +
      '"productUrl":"/p/duracell/1068111","currency":"KD","price":4}</script></div>';
    const hits = asterHits(html, "vichy serum");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      title: "Vichy Dercos Serum 90ml & more",
      merchant: "Aster Pharmacy",
      country: "KW",
      brand: "Vichy",
      price: 7.4,
      wasPrice: 9.9,
      currency: "KD",
      url: "https://www.myaster.com/p/vichy-serum/1068110",
      inStock: true,
    });
  });

  itFast("nahdiHits pairs price-anchor records with nearest names both directions", () => {
    // Record shapes measured live 2026-09-09 off the ar-sa search hop: the
    // bilingual payload puts names either before the price object (with a
    // trailing strike price) or after it; the sku rides whichever side. The
    // scanner must take the LATIN title nearest each price anchor and keep
    // each record's own sku — no bleeding across neighbours.
    const html =
      '<script>{"name":"صيدلية النهدي","seoName":"Nahdi Pharmacy United","items":[' +
      '{"name":"Nescafe Classic Coffee 200g","name_ar":"نسكافي كلاسيك","categoryIds":["8"],' +
      '"price":{"SAR":{"default":2.25,"default_formated":"2.25 ر س","default_original_formated":"3.00 ر س"}},' +
      '"sku":"103830664"},' +
      '{"sku":"103635949","brand":"NESCAFE","is_out_of_stock":"No","display_flag":true,' +
      '"price":{"SAR":{"default":4,"default_formated":"4.00"}},"name":"NESCAFE Classic Coffee Jar 100g",' +
      '"keyword_enrichment":{"arabic":["نسكافي"]}}]}</script>';
    const hits = nahdiHits(html, "nescafe coffee");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      title: "Nescafe Classic Coffee 200g",
      merchant: "Nahdi",
      country: "KW",
      price: 2.25,
      wasPrice: 3,
      currency: "SAR",
      url: "https://ecombe.nahdionline.com/ar/103830664",
      inStock: true,
    });
    expect(hits[1]).toMatchObject({
      title: "NESCAFE Classic Coffee Jar 100g",
      price: 4,
      currency: "SAR",
      url: "https://ecombe.nahdionline.com/ar/103635949",
    });
    expect(hits[1].wasPrice).toBeUndefined();
  });

  itFast("asterApiHits reads the storefront's own search service and drops default-catalogue rows", () => {
    // REEA-1603 — record shape measured live 2026-12-03 off
    // `api.myaster.com/uae/ae/search/api/search?text=panadol` (the service the
    // search page's own getServerSideProps calls): sku/name/brand/inStock/
    // currency/price/special_price/productUrl, AED prices. The second record
    // is the unrelated default-catalogue row the rendered `?q=` shell ships
    // for every term — the query gate must drop it.
    const payload = {
      searchText: "panadol",
      resultSize: 2,
      data: [
        {
          sku: "101234567",
          name: "Panadol Advance Paracetamol 500mg Tablets, Pack of 24's",
          brand: "Panadol",
          inStock: true,
          productUrl: "/p/panadol-advance-24/101234567",
          currency: "AED",
          price: 14,
          special_price: 12.6,
        },
        {
          sku: "1068171",
          name: "NeoCell Grassfed Collagen + Vit C & Biotin Tablets, Pack of 180's",
          brand: "NeoCell",
          inStock: true,
          productUrl: "/p/neocell-collagen/1068171",
          currency: "AED",
          price: 199,
          special_price: 79.6,
        },
      ],
    };
    const hits = asterApiHits(payload, "panadol");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      title: "Panadol Advance Paracetamol 500mg Tablets, Pack of 24's",
      merchant: "Aster Pharmacy",
      country: "KW",
      brand: "Panadol",
      price: 12.6,
      wasPrice: 14,
      currency: "AED",
      url: "https://www.myaster.com/p/panadol-advance-24/101234567",
      inStock: true,
    });
  });

  itFast("asterApiHits keeps the list price when no promo is running and respects stock", () => {
    const payload = {
      data: [
        {
          sku: "102345678",
          name: "Nurofen Cold & Flu Tablets, Pack of 24's",
          inStock: false,
          productUrl: "/p/nurofen-cold-flu-24/102345678",
          currency: "AED",
          price: 19,
        },
      ],
    };
    const hits = asterApiHits(payload, "nurofen");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ price: 19, currency: "AED", inStock: false });
    expect(hits[0].wasPrice).toBeUndefined();
  });

  itFast("nahdiAlgoliaHits reads the storefront's own Algolia index and drops non-answers", () => {
    // REEA-1603 — hit shape measured live 2026-12-03 off Nahdi's own index
    // (`prod_en_products`): sku/name/url/image_url/manufacturer and the
    // currency-keyed price block the storefront's client renders. The second
    // record is the unrelated default-catalogue row the rendered `?q=` shell
    // ships for every term — the query gate must drop it, which is exactly
    // what the old SSR hop failed to do (0/7 on the pharmacy panel).
    const payload = {
      nbHits: 2,
      hits: [
        {
          sku: "100015980",
          objectID: "469768",
          name: "Panadol Extra Tablet 24 pcs",
          url: "https://ecombe.nahdionline.com/en/panadol-extra-tablet-24-pcs",
          manufacturer: "Panadol",
          price: {
            SAR: {
              default: 8,
              default_formated: "8.00 SAR",
              default_original_formated: "10.00 SAR",
            },
          },
        },
        {
          sku: "104311209",
          objectID: "470001",
          name: "باقة العناية المتكاملة بالقلب",
          url: "https://ecombe.nahdionline.com/ar/heart-care-package",
          price: { SAR: { default: 71.6, default_formated: "71.60 ر س" } },
        },
      ],
    };
    const hits = nahdiAlgoliaHits(payload, "panadol");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      title: "Panadol Extra Tablet 24 pcs",
      merchant: "Nahdi",
      country: "KW",
      price: 8,
      wasPrice: 10,
      currency: "SAR",
      url: "https://ecombe.nahdionline.com/en/panadol-extra-tablet-24-pcs",
      inStock: true,
    });
  });

  itFast("nahdiAlgoliaHits skips records with no numeric price in the currency block", () => {
    const payload = {
      hits: [
        { sku: "1", name: "Panadol 24 Tablets", price: {} },
        { sku: "2", name: "Panadol Cold & Flu 24 Caplets", price: { SAR: { default: 16.05 } } },
      ],
    };
    const hits = nahdiAlgoliaHits(payload, "panadol");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ title: "Panadol Cold & Flu 24 Caplets", price: 16.05 });
    expect(hits[0].wasPrice).toBeUndefined();
  });

  itFast("ounassHits keeps priced island records and skips label records", () => {
    // Measured shape off the working `/?q=` hop (2026-09-09): inline islands
    // pair a name with a numeric price and a categoryUrl; the shell's own
    // i18n labels ride the same keys with string prices and must not join.
    const html =
      '<script>{"contentTypeId":"shelf","name":"Nescafe Classic Coffee 200g","price":2.5,' +
      '"categoryUrl":"women/gifts","analyticsId":"x1"},' +
      '{"name":"Nescafe Coffee Blend","price":"Price","categoryUrl":"women"}</script>';
    const hits = ounassHits(html, "nescafe coffee");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      title: "Nescafe Classic Coffee 200g",
      merchant: "Ounass",
      country: "KW",
      price: 2.5,
      currency: "KWD",
      url: "https://kuwait.ounass.com/women/gifts",
      inStock: true,
    });
  });

  itFast("danubeHomeHits reads Algolia records with bilingual names and sale flags", () => {
    // Measured shape off the spree_products index hop (2026-09-09): bilingual
    // names with the Latin first, numeric price/original_price, on_sale as
    // the strike-price flag, url_en relative to the danube.sa host. Records
    // without a numeric price or without query coverage stay out.
    const payload = {
      hits: [
        {
          master_id: 58784,
          name_en: "iPhone 17 Pro Max Cosmic Orange",
          full_name_en: "Apple iPhone 17 Pro Max Cosmic Orange",
          full_name_ar: "ابل آيفون 17 برو ماكس",
          price: 6699,
          original_price: 6899,
          on_sale: true,
          url_en: "/en/products/iphone-17-pro-max-cosmic-orange",
          image: "https://d1c124wpoew66.cloudfront.net/spree/images/x.png",
        },
        {
          master_id: 58785,
          full_name_en: "Samsung The Frame 55",
          price: 3299,
          original_price: 3299,
          on_sale: false,
          url_en: "/en/products/samsung-frame",
        },
        { master_id: 58786, full_name_en: "Apple Care Bundle", price: 0, url_en: "/en/" },
      ],
    };
    const hits = danubeHomeHits(payload, "iphone 17 pro");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      title: "Apple iPhone 17 Pro Max Cosmic Orange",
      merchant: "Danube Home",
      country: "SA",
      price: 6699,
      wasPrice: 6899,
      currency: "SAR",
      url: "https://danube.sa/en/products/iphone-17-pro-max-cosmic-orange",
      image: "https://d1c124wpoew66.cloudfront.net/spree/images/x.png",
      inStock: true,
    });
  });
});

describe("REEA-437 — cold-start zero gets one widened retry + honest empty state", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });
  }
  const xciteEnvelope = (hits: Record<string, unknown>[]) => ({ results: [{ hits }] });
  const xciteQuery = (init?: RequestInit): string => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      requests?: { params?: { query?: string } }[];
    };
    return body.requests?.[0]?.params?.query ?? "";
  };

  itFast("widerQuery trims one trailing token; single-token codes keep their form", () => {
    expect(widerQuery("iPhone 17 Pro")).toBe("iPhone 17");
    expect(widerQuery("WH-1000XM6")).toBe("WH-1000XM6");
    expect(widerQuery("  lg   gram  ")).toBe("lg");
  });

  itFast("a zero whole-query answer gets one trimmed-token retry whose live hits become the served cards", async () => {
    resetDiscoveryCache();
    const queries: string[] = [];
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      const query = xciteQuery(init);
      queries.push(query);
      // The whole phrase answers thin on the cold hop; the widened form
      // carries the real listings (the REEA-357 near-exact-match quirk).
      if (query === "lg gram mini") return jsonResponse(xciteEnvelope([]));
      if (query === "lg gram") {
        return jsonResponse(
          xciteEnvelope([
            { name: "LG gram 16 Notebook", slug: "lg16", price: 299, currency: "KWD", inStock: true },
          ]),
        );
      }
      return jsonResponse({});
    };

    const { products, notes, attemptedQueries } = await collectLiveResults("lg gram mini", { fetchImpl });

    // The widened retry's LIVE hits are the served answer — the page never
    // shows its own zero while a broader live fetch still had cards.
    expect(products.length).toBeGreaterThan(0);
    expect(products[0].title).toContain("LG gram");
    // The zero path names BOTH forms the run actually issued.
    expect(attemptedQueries).toEqual(["lg gram mini", "lg gram"]);
    // Coverage honesty: Xcite's answering retry note replaces its round-one zero.
    expect(notes.find((n) => n.merchant === "Xcite")?.hits).toBe(1);
    // One widening round only: the whole phrase runs at most once more than
    // the trimmed form, which never re-widens itself.
    const wholeRuns = queries.filter((q) => q === "lg gram mini").length;
    const wideRuns = queries.filter((q) => q === "lg gram").length;
    expect(wideRuns).toBeGreaterThanOrEqual(1);
    expect(wholeRuns - wideRuns).toBeLessThanOrEqual(1);
  });

  itFast("a single-token model code keeps its form and still gets its one bounded second attempt", async () => {
    resetDiscoveryCache();
    let xciteCalls = 0;
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      if (xciteQuery(init) !== "WH-1000XM6") return jsonResponse({});
      xciteCalls++;
      // Cold first hop comes back thin (handshake/discovery window); the
      // second bounded attempt behind warmed hop caches answers fine — the
      // measured cold-first-load shape of the curated chips.
      if (xciteCalls === 1) return jsonResponse(xciteEnvelope([]));
      return jsonResponse(
        xciteEnvelope([
          { name: "Sony WH-1000XM6 Wireless Headphones", slug: "xm6", price: 74.9, currency: "KWD", inStock: true },
        ]),
      );
    };

    const { products, attemptedQueries } = await collectLiveResults("WH-1000XM6", { fetchImpl });

    expect(xciteCalls).toBe(2);
    expect(products.length).toBeGreaterThan(0);
    expect(products.some((p) => /WH-1000XM6/i.test(p.title))).toBe(true);
    // Single token: the widening IS the retry — one form, named once.
    expect(attemptedQueries).toEqual(["WH-1000XM6"]);
  });

  itFast("zero after the widened retry stays a real zero — one bounded retry, nothing invented", async () => {
    resetDiscoveryCache();
    const queries: string[] = [];
    const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
      queries.push(xciteQuery(init));
      return jsonResponse(xciteEnvelope([]));
    };

    const { products, attemptedQueries } = await collectLiveResults("zzxwq kvqpl", { fetchImpl });

    expect(products).toHaveLength(0);
    // The whole phrase answered once; the widened form answered once; done.
    expect(attemptedQueries).toEqual(["zzxwq kvqpl", "zzxwq"]);
    expect(queries.filter((q) => q === "zzxwq kvqpl").length).toBeLessThanOrEqual(2);
  });
});

describe("coverage order parity (REEA-437 split)", () => {
  itFast("COVERAGE_ORDER mirrors the COLLECTORS declaration order exactly", () => {
    // coverage.ts keeps a plain name list so the browser bundle never needs
    // the COLLECTORS object graph; this pins the list to the real adapter
    // order, so adding or reordering an adapter cannot silently desync the
    // coverage sentence from the REEA-254 determinism contract.
    expect([...COVERAGE_ORDER]).toEqual(COLLECTORS.map((c) => c.merchant));
  });
});

describe("REEA-486 grouped offer cards — one card per product identity", () => {
  itFast("`iPhone 17 Pro` shows one Pro card, one Pro Max card, the case after them", () => {
    // The exact shape from the brief: five near-duplicate listings for two
    // devices plus a case. The Japanese-Version tails fold onto their own
    // line (eSIM / plain), never onto a sibling model and never away from
    // the row they label.
    const products = groupHitsAll("iPhone 17 Pro", [
      hit({ title: "Apple iPhone 17 Pro - Japanese Version (eSIM)", merchant: "Eureka", price: 429.9, url: "https://eureka.example/17p-jp", collectedAt: "2026-09-10T08:00:02.000Z" }),
      hit({ title: "Apple iPhone 17 Pro Silicone Case", merchant: "Blink", price: 12.9, url: "https://blink.example/case" }),
      hit({ title: "Apple iPhone 17 Pro Max - Japanese Version", merchant: "Jarir", country: "SA", currency: "SAR", price: 1900, url: "https://jarir.example/17pm-jp", collectedAt: "2026-09-10T08:00:03.000Z" }),
      hit({ title: "Apple iPhone 17 Pro Max - eSIM", merchant: "Xcite", price: 489.9, url: "https://xcite.example/17pm", collectedAt: "2026-09-10T08:00:01.000Z" }),
      hit({ title: "Apple iPhone 17 Pro - eSIM", merchant: "Xcite", price: 449.9, url: "https://xcite.example/17p", collectedAt: "2026-09-10T08:00:01.000Z" }),
    ]);
    expect(products).toHaveLength(3);
    // Pro and Pro Max keep their own cards; the case keeps its own and
    // renders AFTER the devices (Devices/Accessories tiering, REEA-189).
    const tier = partitionForQuery(products);
    expect(tier.tiered).toBe(true);
    expect(tier.devices.map((p) => p.title)).toEqual([
      // Non-extended model match leads its extension (REEA-213), and each
      // card shows its shortest member title — the qualifier survives below
      // it, on the row it labels.
      "Apple iPhone 17 Pro - eSIM",
      "Apple iPhone 17 Pro Max - eSIM",
    ]);
    expect(tier.accessories.map((p) => p.title)).toEqual(["Apple iPhone 17 Pro Silicone Case"]);

    // One Pro card: both spellings merged, every retailer that carries it.
    const pro = tier.devices.find((p) => !p.title.includes("Max"))!;
    expect(pro.offers.map((o) => `${o.merchant}:${o.price}`)).toEqual(["Eureka:429.9", "Xcite:449.9"]);
    // The qualifier survives inside the card on the row it labels …
    expect(pro.offers.find((o) => o.merchant === "Eureka")?.label).toBe("Japanese Version");
    // … and the plain listing keeps no label; both rows carry their hop stamp.
    expect(pro.offers.find((o) => o.merchant === "Xcite")?.label).toBeUndefined();
    expect(pro.offers.find((o) => o.merchant === "Eureka")?.collectedAt).toBe("2026-09-10T08:00:02.000Z");
    expect(pro.offers.every((o) => typeof o.collectedAt === "string")).toBe(true);

    // Pro Max card: same fold on its own line, case never joins a phone card.
    const max = tier.devices.find((p) => p.title.includes("Max"))!;
    expect(max.offers.map((o) => o.merchant).sort()).toEqual(["Jarir", "Xcite"]);
    expect(tier.accessories[0].offers.map((o) => o.merchant)).toEqual(["Blink"]);
  });

  itFast("Arabic locale mirrors the structure exactly (AC-5)", () => {
    const products = groupHits("آيفون 17 برو", [
      hit({ title: "آيفون 17 برو - نسخة يابانية (eSIM)", merchant: "Jarir", country: "SA", currency: "SAR", price: 1550, url: "https://jarir.example/ar-jp" }),
      hit({ title: "آيفون 17 برو (eSIM)", merchant: "Jarir", country: "SA", currency: "SAR", price: 1500, url: "https://jarir.example/ar" }),
    ]);
    expect(products).toHaveLength(1);
    const card = products[0];
    // Same two distinct listings, labels mirroring the Arabic tail.
    expect(card.offers.map((o) => `${o.price}:${o.label ?? ""}`)).toEqual([
      "1500:",
      "1550:نسخة يابانية",
    ]);
    // Max keeps its own card in Arabic too.
    const withMax = groupHits("آيفون 17 برو", [
      hit({ title: "آيفون 17 برو ماكس", merchant: "Jarir", country: "SA", currency: "SAR", price: 1700, url: "https://jarir.example/ar-max" }),
      hit({ title: "آيفون 17 برو", merchant: "Jarir", country: "SA", currency: "SAR", price: 1500, url: "https://jarir.example/ar" }),
    ]);
    expect(withMax).toHaveLength(2);
  });

  itFast("live chain stamps each retailer row with its own collected-at (AC-2/AC-4)", async () => {
    resetDiscoveryCache();
    function jsonResponse(body: unknown): Response {
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    }
    // Xcite answers with the two Pro spellings, Blink with the plain one:
    // one card per model must come out of the REAL chain (collectSettled →
    // groupHits), every row carrying its hop stamp so later retailer stages
    // append rows to the SAME grouped card instead of forking it.
    const fetchImpl = async (url: string): Promise<Response> => {
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [
            {
              hits: [
                { name: "Apple iPhone 17 Pro - Japanese Version (eSIM)", slug: "jp", price: 105, currency: "KWD", inStock: true },
                { name: "Apple iPhone 17 Pro - eSIM", slug: "eu", price: 110, currency: "KWD", inStock: true },
              ],
            },
          ],
        });
      }
      // Blink is the only merchant whose hop is this suggest.json shape;
      // every other retailer answers the empty object, so the card carries
      // exactly the two stubbed merchants.
      if (url.includes("blink.com.kw")) {
        return jsonResponse({ products: [{ title: "Apple iPhone 17 Pro - eSIM", handle: "p1", variants: [{ price: "99", available: true }] }] });
      }
      return new Response("{}");
    };
    const { products } = await collectLiveResults("iphone 17 pro", { fetchImpl });
    const proCards = products.filter((p) => p.title.includes("iPhone 17 Pro") && !p.title.includes("Max"));
    expect(proCards).toHaveLength(1);
    const rows = proCards[0].offers;
    // Both retailers on the one Pro card; the qualifier rides the row it
    // labels, and Xcite's two distinct listings keep their own rows.
    expect(rows.map((o) => `${o.merchant}:${o.price}`)).toEqual([
      "Blink:99",
      "Xcite:105",
      "Xcite:110",
    ]);
    expect(rows.every((o) => typeof o.collectedAt === "string")).toBe(true);
    const xciteRow = rows.find((o) => o.merchant === "Xcite")!;
    expect(xciteRow.label).toBe("Japanese Version");
  });
});

describe("REEA-592 — category-aware Alternatives ranking (REEA-575 spec R1-R4)", () => {
  const PHONE = "Apple iPhone 17 Pro 256GB";

  itFast("R1/R2: comparables lead, accessories pair below, off-job noise is dropped", () => {
    const products = groupHits("iphone 17 pro", [
      hit({ title: PHONE, merchant: "Xcite", price: 419, url: "https://xcite.example/p1" }),
      hit({ title: "Apple iPhone Air 256GB", merchant: "Jarir", price: 389, url: "https://jarir.example/p2" }),
      hit({ title: "Apple iPhone 16 Plus 128GB", merchant: "Jarir", price: 349, url: "https://jarir.example/p3" }),
      hit({ title: "Apple Silicone Case for iPhone 17 Pro", merchant: "Jarir", price: 14.9, url: "https://jarir.example/c1" }),
      hit({ title: "Grabist Clear Case for iPhone 17 Pro", merchant: "Blink", price: 75, url: "https://blink.example/c2" }),
      hit({ title: "Nescafe Original Coffee 200g", merchant: "Sultan Center", price: 2.5, url: "https://sultan.example/n1" }),
    ]);
    const phone = products.find((p) => p.title === PHONE)!;
    // R1 — phones for phones: cheaper same-family devices, cheapest-first.
    expect(phone.alternatives.map((a) => a.title)).toEqual([
      "Apple iPhone 16 Plus 128GB",
      "Apple iPhone Air 256GB",
    ]);
    // R2 — the KD 14.90 case never out-ranks a real phone comparison; it
    // rides the secondary capped row, cheapest-first.
    expect(phone.pairsWith?.map((a) => a.title)).toEqual([
      "Apple Silicone Case for iPhone 17 Pro",
      "Grabist Clear Case for iPhone 17 Pro",
    ]);
    // R3 — the coffee is neither comparable nor complementary: absent from
    // BOTH rows rather than demoted into one.
    expect(phone.alternatives.some((a) => a.title.includes("Coffee"))).toBe(false);
    expect(phone.pairsWith?.some((a) => a.title.includes("Coffee"))).toBe(false);
  });

  itFast("R1: an accessory-only query compares accessories in the top row", () => {
    const products = groupHits("iphone case", [
      hit({ title: "Apple Silicone Case for iPhone 17 Pro", merchant: "Jarir", price: 14.9, url: "https://jarir.example/c1" }),
      hit({ title: "Apple Clear Case for iPhone Air", merchant: "Xcite", price: 12, url: "https://xcite.example/c2" }),
      hit({ title: PHONE, merchant: "Xcite", price: 419, url: "https://xcite.example/p1" }),
    ]);
    const cardCase = products.find((p) => p.title === "Apple Silicone Case for iPhone 17 Pro")!;
    // The queried job is a case, so cheaper cases are the comparables —
    // the phone is NOT an alternative to the case it is paired with.
    expect(cardCase.alternatives.map((a) => a.title)).toEqual(["Apple Clear Case for iPhone Air"]);
    // Accessories up top already cover the complement role: the secondary
    // row is empty, and R4 hides it entirely.
    expect(cardCase.pairsWith).toEqual([]);
  });

  itFast("R1 cap 5 / R2 cap 3 hold; R4 empty rows stay empty arrays", () => {
    const cheap: SearchHit[] = [8, 9, 10, 11, 12, 13].map((n) =>
      hit({ title: `Apple iPhone ${n} 128GB`, merchant: "Jarir", price: 90 + n, url: `https://jarir.example/n${n}` }),
    );
    const products = groupHitsAll("iphone 17 pro", [
      hit({ title: PHONE, merchant: "Xcite", price: 419, url: "https://xcite.example/p1" }),
      ...cheap,
      hit({ title: "Apple Clear Case for iPhone Air", merchant: "Xcite", price: 12, url: "https://xcite.example/c2" }),
    ], true);
    const phone = products.find((p) => p.title === PHONE)!;
    // Six cheaper devices in-family; the row caps at five, cheapest-first.
    expect(phone.alternatives).toHaveLength(5);
    expect(phone.alternatives.map((a) => a.fromPrice)).toEqual([98, 99, 100, 101, 102]);
    expect(phone.pairsWith).toHaveLength(1);
    // R4 — a pair of accessories is a full secondary row for the case card:
    // the phone card's pairs row caps at three while the third absent slot
    // adds no nodes, checked on the card itself in ProductResultCard tests.
    const caseCard = products.find((p) => p.title === "Apple Clear Case for iPhone Air")!;
    expect(caseCard.pairsWith).toEqual([]);
  });
});

describe("REEA-592 — QA handback classes on real queries (REEA-610 handback)", () => {
  itFast("Philips air fryer: cookbooks and Avent soothers never lead Alternatives", () => {
    const products = groupHitsAll("philips airfryer", [
      hit({ title: "Philips Airfryer Essential Line HD9200", merchant: "Xcite", price: 39.9, url: "https://xcite.example/af1" }),
      hit({ title: "Philips Airfryer HD9257 Compact", merchant: "Xcite", price: 32.5, url: "https://xcite.example/af2" }),
      hit({ title: "Philips Avent Natural Soother", merchant: "Jarir", price: 6.9, url: "https://jarir.example/av1" }),
      hit({ title: "Paleo Cooking with Your Air Fryer: 75 Recipes", merchant: "Blink", price: 4.5, url: "https://blink.example/bk1" }),
    ], true);
    const fryer = products.find((p) => p.title === "Philips Airfryer Essential Line HD9200")!;
    // R1 — the air-fryer comparables lead; the soother (different named job,
    // shared brand notwithstanding) and the recipe book stay out entirely.
    expect(fryer.alternatives.map((a) => a.title)).toEqual(["Philips Airfryer HD9257 Compact"]);
    expect(fryer.alternatives.every((a) => !/Soother|Recipes/.test(a.title))).toBe(true);
    const soother = products.find((p) => p.title === "Philips Avent Natural Soother")!;
    expect(soother.alternatives.every((a) => !/Airfryer Essential/.test(a.title))).toBe(true);
  });

  itFast("Sony headphones: hanger racks leave the rows; real comparables lead", () => {
    const products = groupHits("sony wh-1000xm6", [
      hit({ title: "Sony WH-1000XM6 Wireless Headphones", merchant: "Xcite", price: 75, url: "https://xcite.example/hp1" }),
      hit({ title: "Sony WH-CH720N Wireless Headphones", merchant: "Jarir", price: 45, url: "https://jarir.example/hp2" }),
      hit({ title: "Clothes Hanger Rack Foldable", merchant: "Blink", price: 9.9, url: "https://blink.example/rk1" }),
      hit({ title: "USB-C Adapter for Laptops", merchant: "Blink", price: 3.9, url: "https://blink.example/ad1" }),
    ]);
    const hp = products.find((p) => p.title === "Sony WH-1000XM6 Wireless Headphones")!;
    // Only the cheaper same-family headphone answers the job; the rack and
    // the laptop adapter share no content token with the card and get
    // dropped from BOTH rows rather than padded into one.
    expect(hp.alternatives.map((a) => a.title)).toEqual(["Sony WH-CH720N Wireless Headphones"]);
    expect(hp.pairsWith).toEqual([]);
  });
});

describe("REEA-721 — family-led first card, merged twins, bounded head lists", () => {
  itFast("a cheaper accessory answering the exact phrase does not lead the family card", () => {
    // The served-shape check behind the >=9/10 bar: "Apple iPhone 17 Pro
    // Silicone Case" is a tier-1 head match for `iPhone 17 Pro` (the phrase
    // sits right behind the leading brand word), and its KD 2.90 figure used
    // to win the inside-tier price tiebreak — the shopper's first card read
    // as a case. The family row leads its tier; the case follows it.
    const products = groupHitsAll("iPhone 17 Pro", [
      hit({ title: "Apple iPhone 17 Pro Silicone Case", merchant: "Blink", price: 2.9, url: "https://blink.example/case" }),
      hit({ title: "Apple iPhone 17 Pro 256GB", merchant: "Xcite", price: 419.9, url: "https://xcite.example/17p" }),
    ]);
    expect(products.map((p) => p.title)).toEqual([
      "Apple iPhone 17 Pro 256GB",
      "Apple iPhone 17 Pro Silicone Case",
    ]);
  });

  itFast("a query naming the accessory itself still leads with the accessory", () => {
    // EF PS931CBEGWW (Samsung's clear-case SKU): the accessory carries the
    // stated code at the head (tier 1); the phone row only answers through
    // weaker tiers and must not jump the accessory it ships with.
    const products = groupHits("EF PS931CBEGWW", [
      hit({ title: "Samsung Galaxy S25 Smartphone 128GB Black", merchant: "Jarir", country: "SA", currency: "SAR", price: 399, url: "https://jarir.example/s25", brand: "Samsung" }),
      hit({ title: "Samsung EF PS931CBEGWW Clear Hard Case for Galaxy S25", merchant: "Xcite", price: 3.9, url: "https://xcite.example/case" }),
    ]);
    expect(products.length).toBeGreaterThan(0);
    expect(isAccessoryTitle(products[0].title)).toBe(true);
    expect(products[0].title).toContain("PS931CBEGWW");
  });

  itFast("two groups sharing one normalized card title fold into one card, stamps kept", () => {
    // Both capacity groups collected the short spelling, so BOTH cards
    // display "Apple iPhone 17 Pro Max" — visually one product page
    // duplicated. The twin folds into the lead slot with its full offer set;
    // every row keeps the collected-at its hop stamped.
    const products = groupHits("iPhone 17 Pro Max", [
      hit({ title: "Apple iPhone 17 Pro Max 256GB Black", merchant: "Xcite", price: 499, url: "https://xcite.example/max-256", collectedAt: "2026-09-11T08:00:01.000Z" }),
      hit({ title: "Apple iPhone 17 Pro Max", merchant: "Blink", price: 505, url: "https://blink.example/max-a", collectedAt: "2026-09-11T08:00:02.000Z" }),
      hit({ title: "Apple iPhone 17 Pro Max 512GB Black", merchant: "Eureka", price: 460, url: "https://eureka.example/max-512", collectedAt: "2026-09-11T08:00:03.000Z" }),
      hit({ title: "Apple iPhone 17 Pro Max", merchant: "Jarir", country: "SA", currency: "SAR", price: 480, url: "https://jarir.example/max-b", collectedAt: "2026-09-11T08:00:04.000Z" }),
    ]);
    expect(products).toHaveLength(1);
    const card = products[0];
    expect(card.title).toBe("Apple iPhone 17 Pro Max");
    expect(card.offers).toHaveLength(4);
    // Per-offer freshness survives the fold: each row carries its hop's clock.
    expect(card.offers.every((o) => typeof o.collectedAt === "string")).toBe(true);
    expect(card.offers.find((o) => o.merchant === "Xcite")?.collectedAt).toBe("2026-09-11T08:00:01.000Z");
    expect(card.offers.find((o) => o.merchant === "Jarir")?.collectedAt).toBe("2026-09-11T08:00:04.000Z");
  });

  itFast("head queries serve a bounded shortlist of distinct cards", () => {
    const hits = Array.from({ length: 14 }, (_, i) =>
      hit({ title: `LG Monitor M${i + 1}Q`, merchant: "Xcite", price: 90 + i, url: `https://xcite.example/m${i + 1}` }),
    );
    const products = groupHits("lg monitor", hits);
    expect(products.length).toBeLessThanOrEqual(10);
    expect(products.length).toBeGreaterThan(0);
  });
});

describe("REEA-721 QA follow-up — exact-SKU lead (grade item 2)", () => {
  itFast("a hyphenated SKU query leads with the code-bearing card over unrelated filler", () => {
    // The shape QA measured: the accessory-exact query rendered a Smeg mini
    // fridge first because every answer sat in the same weak bucket and the
    // price tiebreak dressed the fridge up as the result. The code token
    // carries the intent — rows carrying it lead, the rest never outranks.
    const products = groupHits("EF PS931CBEGWW", [
      hit({ title: "Smeg Mini Refrigerator ,34 L,Blue", merchant: "Sultan Center", price: 59, url: "https://sc.example/smeg" }),
      hit({ title: "Samsung EF-PS931CBEGWW Clear Hard Case for Galaxy S25", merchant: "Xcite", price: 3.9, url: "https://xcite.example/case" }),
    ]);
    expect(products.map((p) => p.title)).toEqual([
      "Samsung EF-PS931CBEGWW Clear Hard Case for Galaxy S25",
    ]);
  });

  itFast("descriptive queries without a distinctive code token keep the plain ladder", () => {
    // `anker charger` has no SKU-shaped token — both matching Anker rows keep
    // their slots exactly like before; only the relevance ladder orders them.
    const products = groupHits("anker charger", [
      hit({ title: "Anker 310 Compact Charger", merchant: "Xcite", price: 12, url: "https://xcite.example/c1" }),
      hit({ title: "Anker Nano II 65W Charger", merchant: "Jarir", price: 18, url: "https://jarir.example/c2" }),
      hit({ title: "Smeg Mini Refrigerator ,34 L,Blue", merchant: "Sultan Center", price: 59, url: "https://sc.example/smeg" }),
    ]);
    expect(products.length).toBeGreaterThanOrEqual(2);
    expect(products[0]?.title).toContain("Anker");
  });
});

/**
 * REEA-921 — cold-query pending→full gap. Two pins, per the REEA-902 root
 * cause: (1) a budget-finalized TRUNCATED snapshot (settled:false WITH
 * products) must not own a FRESH memo entry — the repeat takes the
 * stale-while-revalidate path (byte-identical cached first paint, live
 * re-run behind the response, registered follow-up the page converges
 * through); (2) deepenSilent excludes terminally-errored merchants (the
 * bounded REEA-290 retry already burned two attempts) so the converged
 * chain is not pinned to a third round-trip against a dead hop.
 */
describe("REEA-921 memo stale-write (pending class killed at the memo)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  function offerCount(snap: { products: { offers: unknown[] }[] }): number {
    return snap.products.reduce((n, p) => n + p.offers.length, 0);
  }

  // Xcite + Blink answer instantly; Eureka's algolia hop answers with a
  // third row SLOWLY — past the injected completion deadline, so the serve
  // finalizes truncated (settled:false WITH products), the exact REEA-902
  // shape. Everything else answers empty instantly (silent, no error).
  function shapedFetch(opts: { slowMs?: number; calls?: string[] } = {}) {
    return async (url: string): Promise<Response> => {
      opts.calls?.push(url);
      if (opts.slowMs && url.includes("algolia.net")) {
        await new Promise((resolve) => setTimeout(resolve, opts.slowMs));
      }
      if (url.includes("eureka.com.kw")) {
        // Eureka's discovery page: the credentials the query hop needs.
        return new Response(
          `<html><body><input id="cky" value="eurekatestapp"><input id="srcapk" value="eurekasearchkey1"></body></html>`,
          { headers: { "content-type": "text/html" } },
        );
      }
      if (url.includes("xcite.com")) {
        return jsonResponse({
          results: [{ hits: [{ name: "Sony WH-1000XM6", slug: "xm6", price: 199, currency: "KWD", inStock: true }] }],
        });
      }
      if (url.includes("blink.com.kw")) {
        return jsonResponse({
          resources: { results: { products: [{ title: "Sony WH-1000XM6", handle: "xm6", available: true, price: "189.000" }] } },
        });
      }
      if (url.includes("algolia.net")) {
        return jsonResponse({ hits: [{ itmn: "Sony WH-1000XM6", objectID: "xm6-s", clprc: 179, avaqt: 2 }] });
      }
      return jsonResponse({});
    };
  }

  it("a truncated finalize with products is written STALE — the repeat takes the SWR path and converges", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();
    const calls: string[] = [];
    const fetchImpl = shapedFetch({ slowMs: 250, calls });

    // SERVE-1 (cold): finalizes truncated at the budget with 2 offer rows.
    const first = collectLiveResultsStaged("xm6", { fetchImpl, cache, deadlineMs: 60 });
    const firstFinal = await first.final;
    expect(firstFinal.settled).toBe(false);
    expect(offerCount(firstFinal)).toBe(2);

    // The memo entry must NOT be fresh: a fresh entry would send every
    // 60s-window repeat to the early return with no follow-up — the exact
    // pending-forever population (77/274 = 28.1% of cold serves).
    const memo = cache.read<unknown>("xm6");
    expect(memo).not.toBeNull();
    expect(memo!.stale).toBe(true);

    // SERVE-2 (repeat, same window): stale path — the cached replay IS the
    // served document (REEA-1516 AC-2 closes on it), a LIVE re-run still runs
    // behind the response, and the run's converged chain is registered as this
    // serve's follow-up.
    const before = calls.length;
    const repeat = collectLiveResultsStaged("xm6", { fetchImpl, cache, deadlineMs: 60 });
    expect(repeat.stages.length).toBe(1);

    // First paint byte-identical to what SERVE-1's document served (REEA-674
    // AC4 restated for the stale path: only the follow-up fold differs).
    const firstPaint = await repeat.stages[0];
    expect(firstPaint.products).toEqual(firstFinal.products);

    // The live re-run really ran behind the response (SWR, not a fresh hit).
    await repeat.final;
    expect(calls.length).toBeGreaterThan(before);

    // The page reaches full offers: the registered follow-up carries the
    // converged chain — SERVE-2's late hop folded in (3 offer rows).
    const followUp = followUpSnapshot("xm6");
    expect(followUp).not.toBeNull();
    const converged = await followUp!;
    expect(converged?.settled === false).toBe(false);
    expect(offerCount(converged!)).toBe(3);
  });

  itFast("REEA-1068 D4 — a converged run upgrades the truncated memo to the full live answer", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();
    const calls: string[] = [];
    const fetchImpl = shapedFetch({ slowMs: 120, calls });

    // SERVE-1 finalizes truncated at the budget (2 offers), then converges
    // (3 offers). The converged tail must upgrade the memo to the complete
    // snapshot FRESH, so a repeat is served the same answer — not a new
    // partial fan-out.
    const first = collectLiveResultsStaged("xm6", { fetchImpl, cache, deadlineMs: 40 });
    await first.final;
    const converged = await first.converged;
    expect(offerCount(converged)).toBe(3);
    const memo = cache.read<{ products: { offers: unknown[] }[] }>("xm6");
    expect(memo).not.toBeNull();
    expect(memo!.stale).toBe(false);
    expect(offerCount(memo!.value)).toBe(3);

    // A second spelling of the same dispatched query hits the SAME fresh
    // entry: one stage, the converged set, and no new retailer call.
    const before = calls.length;
    const repeat = collectLiveResultsStaged("XM6", { fetchImpl, cache, deadlineMs: 40 });
    expect(repeat.stages.length).toBe(1);
    const served = await repeat.stages[0];
    expect(offerCount(served)).toBe(3);
    expect(calls.length).toBe(before);
  });

  itFast("the follow-up registry key folds the locale exactly like the memo key (one answer per dispatch)", async () => {
    resetDiscoveryCache();
    const cache = createQueryCache();
    const fetchImpl = shapedFetch();

    // The route resolves the ui locale ("en" | "ar") and passes it verbatim;
    // the staged path normalizes "en" to undefined for its memo key. The
    // registry read must fold the SAME way or the English fast path never
    // finds the page's own run (pre-fix: every en serve re-collected).
    collectLiveResultsStaged("xm6", { fetchImpl, cache, locale: "en" });
    expect(followUpSnapshot("xm6", "en")).not.toBeNull();

    // REEA-1154 / D4 — the locale no longer forks the entry: the dispatch
    // identity is locale-independent, so a run registered under one locale is
    // the same live answer for the other. The AR spelling of a dispatched
    // query must not re-collect into a second, differently-shaped snapshot.
    collectLiveResultsStaged("xm7", { fetchImpl, cache, locale: "ar" });
    expect(followUpSnapshot("xm7", "ar")).not.toBeNull();
    expect(followUpSnapshot("xm7", "en")).not.toBeNull();
  });
});

describe("REEA-921 deepenSilent error exclusion (dead lanes off the convergence tail)", () => {
  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }

  const answered: SearchHit = {
    title: "Sony WH-1000XM6",
    merchant: "Xcite",
    price: 199,
    currency: "KWD",
    url: "https://www.xcite.com/sony-xm6",
    inStock: true,
    country: "KW",
  };

  itFast("skips terminally-errored merchants (bounded REEA-290 retry already ran), still deepens genuinely-silent ones", async () => {
    resetDiscoveryCache();
    const calls: string[] = [];
    const fetchImpl = (async (url: string): Promise<Response> => {
      calls.push(String(url));
      return jsonResponse({});
    }) as never;
    const settled = [
      { merchant: "Xcite", hits: [answered] },
      { merchant: "Blink", hits: [], error: "503 after both attempts" },
      { merchant: "Lulu Hypermarket", hits: [], error: undefined },
    ];
    await deepenSilent("xm6", settled, fetchImpl);

    // The answered merchant is not re-collected at all.
    expect(calls.filter((u) => u.includes("xcite.com"))).toHaveLength(0);
    // The ERRORED merchant gets no third round-trip against the dead hop.
    expect(calls.filter((u) => u.includes("blink.com.kw"))).toHaveLength(0);
    // The genuinely-silent merchant still deepens under the enriched form.
    // (call count is the collector own business — challenge hops etc.; the
    // pin is that the deepen round REACHED it at all)
    expect(calls.filter((u) => u.includes("luluhypermarket.com")).length).toBeGreaterThan(0);
  });
});

describe("REEA-1784 — a model code in the card title wins over a fuzzy slug", () => {
  itFast("does not swap the M70H/M80H slugs across two TV cards", () => {
    const products = groupHits("samsung tv 55", [
      hit({
        title: "Samsung 55 Inch Mini LED 4K Vision AI TV 2026 UA55M80HAUXZN",
        merchant: "Eureka",
        price: 179.9,
        url: "https://eureka.example/m80h",
      }),
      hit({
        title: "Samsung 55 Mini LED M70H 4K Samsung Vision AI Smart TV 2026",
        merchant: "Blink",
        price: 179.9,
        url: "https://blink.example/m70h",
      }),
    ]);
    expect(products).toHaveLength(1);
    // The representative title prints UA55M80HAUXZN; the slug must name that
    // code, not the M70H model line the shortest member title contributed.
    expect(products[0].title).toContain("UA55M80HAUXZN");
    expect(products[0].productId).toContain("ua55m80hauxzn");
  });
});

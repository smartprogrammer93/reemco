import { describe, expect, it } from "vitest";
import {
  BINSINA_GRAPHQL_URL,
  COLLECTORS,
  binsinaGraphqlHits,
  binsinaGraphqlSearchBody,
} from "@/lib/collect/live-search";

/**
 * REEA-1685 — BinSina pharmacy-subset coverage. REEA-1668 §6.2 measured the
 * lane at 1/7 (panadol) with `window_abort` on the other six terms: the Luma
 * HTML hop spends the whole collection budget on the cache-first replay, the
 * identity handshake and the JSD clearance tier before it can parse, while the
 * storefront's own GraphQL search answers the same index in ~1 s of JSON.
 *
 * These cases pin the new contract: the lane leads with the JSON search, reads
 * its records (AED verbatim, promo strike price, stock), keeps the HTML hop as
 * the fallback, and never turns a failed read into a fake empty answer.
 */
const lane = COLLECTORS.find((c) => c.merchant === "BinSina");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function graphqlAnswer(items: unknown[]): Response {
  return jsonResponse({ data: { products: { items } } });
}

const panadolRows = [
  {
    name: "Panadol Extra Optizorb Tablets 24's",
    url_key: "buy-panadol-extra-optizorb-tablets-24-s",
    canonical_url: "buy-panadol-extra-optizorb-tablets-24-s.html",
    stock_status: "IN_STOCK",
    price_range: {
      minimum_price: {
        final_price: { value: 17.5, currency: "AED" },
        regular_price: { value: 20, currency: "AED" },
      },
    },
  },
  {
    name: "Panadol Actifast Tablets 20's",
    url_key: "buy-panadol-actifast-tablets-20-s",
    canonical_url: "buy-panadol-actifast-tablets-20-s.html",
    stock_status: "OUT_OF_STOCK",
    price_range: {
      minimum_price: {
        final_price: { value: 14.5, currency: "AED" },
        regular_price: { value: 14.5, currency: "AED" },
      },
    },
  },
];

describe("REEA-1685 BinSina GraphQL search", () => {
  it("reads the storefront's own priced records with AED and the canonical link", () => {
    // Measured live 2026-12-04: `panadol` answers 19 priced records from
    // www.binsina.ae/graphql, e.g. final 17.5 AED against a 20 AED strike.
    const hits = binsinaGraphqlHits({ data: { products: { items: panadolRows } } }, "panadol");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      merchant: "BinSina",
      country: "KW",
      title: "Panadol Extra Optizorb Tablets 24's",
      price: 17.5,
      currency: "AED",
      wasPrice: 20,
      inStock: true,
      url: "https://www.binsina.ae/en/buy-panadol-extra-optizorb-tablets-24-s.html",
    });
    // No promo: the strike price must not invent a wasPrice, and the served
    // stock flag passes through.
    expect(hits[1].wasPrice).toBeUndefined();
    expect(hits[1].inStock).toBe(false);
  });

  it("drops a row the storefront's loose search returned for another term", () => {
    // Magento's `search` is loose: `panadol` also answers beauty bundles. The
    // shared coverage gate is what keeps them off the pharmacy column.
    const hits = binsinaGraphqlHits(
      {
        data: {
          products: {
            items: [
              ...panadolRows,
              {
                name: "Beesline Facial Purifying Soap 85g",
                url_key: "buy-beesline-facial-purifying-soap-85g",
                canonical_url: "buy-beesline-facial-purifying-soap-85g.html",
                stock_status: "IN_STOCK",
                price_range: { minimum_price: { final_price: { value: 15, currency: "AED" } } },
              },
            ],
          },
        },
      },
      "panadol",
    );
    expect(hits.map((h) => h.title)).toEqual([
      "Panadol Extra Optizorb Tablets 24's",
      "Panadol Actifast Tablets 20's",
    ]);
  });

  it("keeps an empty items array as the storefront's own no-match", () => {
    // The search is query-filtered, so `items: []` is a real "we do not stock
    // this" — not a failed read. It must not throw (which would fall through to
    // the expensive HTML hop) and must not be dressed as an error.
    expect(binsinaGraphqlHits({ data: { products: { items: [] } } }, "cucumber")).toEqual([]);
  });

  it("throws on a payload without a products block so the lane can fall back", () => {
    // A GraphQL `errors` answer, an edge stub or a shape change is a FAILED
    // read. Returning [] would silently claim the store has no match.
    expect(() => binsinaGraphqlHits({ errors: [{ message: "Internal server error" }] }, "soap")).toThrow(
      /no products block/,
    );
    expect(() => binsinaGraphqlHits(null, "soap")).toThrow(/no products block/);
  });

  it("leads the lane with the JSON search instead of the challenge-fronted HTML hop", async () => {
    // The served head measured six of seven subset terms dying on
    // `window_abort` inside the HTML hop. One POST must be enough to answer.
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return graphqlAnswer(panadolRows);
    }) as never;
    const hits = await lane!.collect("panadol", fakeFetch);
    expect(hits).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(BINSINA_GRAPHQL_URL);
    expect(calls[0].init.method).toBe("POST");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.variables).toEqual({ q: "panadol", n: 24 });
    // REEA-1712 — Latin queries use the default (English) store view with no
    // `Store` header: the deployed echo matrix showed that header getting a
    // Fastly 405 on this egress.
    expect((calls[0].init.headers as Record<string, string>).store).toBeUndefined();
  });

  it("asks the Arabic store view for an Arabic-script query", async () => {
    // The English store view does not index the Arabic titles (`بانادول` → 0
    // records), while the Arabic view answers them bilingual — the same
    // per-locale split the Nahdi index rides in REEA-1603.
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return graphqlAnswer([
        {
          name: "Panadol بانادول أكتيفاست أقراص 20 قرص",
          url_key: "panadol-20",
          canonical_url: "panadol-20.html",
          stock_status: "IN_STOCK",
          price_range: { minimum_price: { final_price: { value: 14.5, currency: "AED" } } },
        },
      ]);
    }) as never;
    const hits = await lane!.collect("بانادول", fakeFetch);
    expect(hits).toHaveLength(1);
    expect((calls[0].init.headers as Record<string, string>).store).toBe("ar");
  });

  it("falls back to the Luma grid when the JSON search fails", async () => {
    // A GraphQL outage must degrade to the REEA-557/REEA-1221 hop, not zero the
    // lane. The grid below is the measured card shape (`product-item-link` +
    // escaped-space price class).
    const calls: string[] = [];
    const grid =
      '<a class="product-item-link" href="https://www.binsina.ae/en/buy-dettol-soap-165g.html">' +
      "Dettol Original Bar Soap, Pine Scent, 165g</a>" +
      '<div class="price&#x20;price-cust"> 9.10 </div>';
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      if (url.startsWith(BINSINA_GRAPHQL_URL)) throw new Error("network down");
      return new Response(grid, { status: 200, headers: { "content-type": "text/html" } });
    }) as never;
    const hits = await lane!.collect("soap", fakeFetch);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ merchant: "BinSina", price: 9.1, currency: "AED" });
    // REEA-1712 — the JSON hop tries the POST, then the REST repository, before
    // the fallback; the fallback is still the hop that answers.
    expect(calls.filter((u) => u.startsWith(BINSINA_GRAPHQL_URL))).toHaveLength(1);
    expect(calls.at(-1)).toContain("/en/catalogsearch/result/");
  });

  it("falls back when the JSON search answers an HTTP error", async () => {
    const calls: string[] = [];
    const grid =
      '<a class="product-item-link" href="https://www.binsina.ae/en/buy-colgate-toothpaste-100ml.html">' +
      "Colgate Toothpaste 100ml</a>" +
      '<div class="price&#x20;price-cust"> 12.00 </div>';
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      if (url.startsWith(BINSINA_GRAPHQL_URL)) return jsonResponse({ message: "upstream" }, 500);
      return new Response(grid, { status: 200, headers: { "content-type": "text/html" } });
    }) as never;
    const hits = await lane!.collect("toothpaste", fakeFetch);
    expect(hits).toHaveLength(1);
    // REEA-1712 — a 5xx on the POST falls to the REST repository, then the
    // HTML fallback answers.
    expect(calls.filter((u) => u.startsWith(BINSINA_GRAPHQL_URL))).toHaveLength(1);
    expect(calls.at(-1)).toContain("/en/catalogsearch/result/");
  });

  it("carries the store view and page size the storefront's own client sends", () => {
    const body = binsinaGraphqlSearchBody("vitamin c");
    expect(body.variables).toEqual({ q: "vitamin c", n: 24 });
    expect(body.query).toContain("products(search: $q, pageSize: $n)");
    expect(body.query).toContain("canonical_url");
    expect(body.query).toContain("regular_price");
  });
});

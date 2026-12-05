import { describe, expect, it } from "vitest";
import {
  BINSINA_GRAPHQL_URL,
  BINSINA_VERIFIED_HEADERS,
  BINSINA_XHR_HEADERS,
  COLLECTORS,
  binsinaGraphqlHits,
  binsinaRestHits,
  binsinaRestUrl,
  collectSettled,
  filterNotes,
} from "@/lib/collect/live-search";

/**
 * REEA-1712 — the REEA-1685 JSON hop was not winning on the box: the served
 * notes showed 39/40-hit HTML answers (a 24-row GraphQL answer cannot exceed
 * 24), so the fallback carried the lane. The REEA-1712 stamps then narrowed it
 * down: the box egress gets Fastly's 405 on the POST, the GET and every
 * `Store`-header shape, while the HTML hop — whose lead identity is the
 * verified-crawler (Googlebot) UA — answers. The JSON hop now keeps the XHR
 * POST as its lead and falls to the public product-search REST route on the
 * verified-crawler identity, carrying which hop answered (plus the lead
 * failure) onto the served lane note.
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

function restAnswer(items: unknown[]): Response {
  return jsonResponse({ items });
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

const restRows = [
  {
    name: "Panadol Joint Tablets 24's",
    price: 32,
    custom_attributes: [
      { attribute_code: "url_key", value: "buy-panadol-joint-tablets-24-s" },
      { attribute_code: "image", value: "https://www.binsina.ae/media/catalog/product/m/73093_1.jpg" },
    ],
  },
];

const soapGrid =
  '<a class="product-item-link" href="https://www.binsina.ae/en/buy-dettol-soap-165g.html">' +
  "Dettol Original Bar Soap, Pine Scent, 165g</a>" +
  '<div class="price&#x20;price-cust"> 9.10 </div>';

const htmlResponse = (): Response =>
  new Response(soapGrid, { status: 200, headers: { "content-type": "text/html" } });

function isGraphql(url: string): boolean {
  return url.startsWith(BINSINA_GRAPHQL_URL);
}

function isRest(url: string): boolean {
  return url.startsWith("https://www.binsina.ae/rest/");
}

function timeoutError(): Error {
  const err = new Error("The operation was aborted due to timeout");
  err.name = "TimeoutError";
  return err;
}

describe("REEA-1712 BinSina JSON hop identity, REST fallback and provenance", () => {
  it("leads the POST with the verified-crawler identity the HTML hop proves", async () => {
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
    const headers = calls[0].init.headers as Record<string, string>;
    // REEA-1712 — the deployed matrix measured the verified-crawler POST at
    // 200 / 19 items while the XHR/Chrome/plain shapes all got Fastly's 405,
    // so the verified identity is the lane's POST lead.
    expect(headers["user-agent"]).toContain("Googlebot");
    expect(headers.accept).toBe("application/json");
    expect(headers["content-type"]).toBe("application/json");
    // The Latin path uses the default (English) store view with no `Store`
    // header — every header twin 405'd on this egress.
    expect(headers.store).toBeUndefined();
    expect(BINSINA_VERIFIED_HEADERS["user-agent"]).toContain("Googlebot");
    expect(BINSINA_XHR_HEADERS["sec-fetch-mode"]).toBe("cors");
  });

  it("falls to the REST repository on the verified-crawler identity when the POST is refused", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (isGraphql(url)) return new Response("method not allowed", { status: 405 });
      if (isRest(url)) return restAnswer(restRows);
      return htmlResponse();
    }) as never;

    const settled = await collectSettled(lane!, "panadol", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(settled.hits).toHaveLength(1);
    expect(settled.hop).toBe("rest");
    // The POST was refused, the REST answered: the lead failure is named.
    expect(settled.hopError).toBe("HTTP 405");
    const posts = calls.filter((c) => c.init.method === "POST");
    const rests = calls.filter((c) => isRest(c.url));
    expect(posts).toHaveLength(1);
    expect(rests).toHaveLength(1);
    const headers = rests[0].init.headers as Record<string, string>;
    // The verified-crawler identity is the one the lane's HTML hop proves on
    // this egress; the REST path carries the store code, so no `Store` header.
    expect(headers["user-agent"]).toContain("Googlebot");
    expect(headers.accept).toBe("application/json");
    expect(headers.store).toBeUndefined();
    expect(BINSINA_VERIFIED_HEADERS["user-agent"]).toContain("Googlebot");
    // The HTML hop was never paid.
    expect(calls.filter((c) => c.url.includes("/catalogsearch/result/"))).toHaveLength(0);
    const { notes } = filterNotes("KW", [settled]);
    expect(notes[0]).toMatchObject({ merchant: "BinSina", hits: 1, hop: "rest" });
  });

  it("names the POST and REST failures when the HTML fallback answers", async () => {
    const fakeFetch = (async (url: string) => {
      if (isGraphql(url)) return new Response("method not allowed", { status: 405 });
      if (isRest(url)) return new Response("method not allowed", { status: 405 });
      return htmlResponse();
    }) as never;

    const settled = await collectSettled(lane!, "soap", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(settled.hop).toBe("html");
    expect(settled.hopError).toContain("POST HTTP 405");
    expect(settled.hopError).toContain("REST HTTP 405");
    const { notes } = filterNotes("KW", [settled]);
    expect(notes[0]).toMatchObject({ merchant: "BinSina", hop: "html" });
    expect(notes[0].hopError).toContain("POST HTTP 405");
  });

  it("answers from the POST JSON hop with no hopError", async () => {
    const fakeFetch = (async () => graphqlAnswer(panadolRows)) as never;
    const settled = await collectSettled(lane!, "panadol", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(settled.hop).toBe("graphql");
    expect(settled.hopError).toBeUndefined();
    const { notes } = filterNotes("KW", [settled]);
    expect(notes[0]).toMatchObject({ merchant: "BinSina", hits: 2, hop: "graphql" });
    expect(notes[0].hopError).toBeUndefined();
  });

  it("keeps every other lane's note free of a hop field", () => {
    const { notes } = filterNotes("KW", [{ merchant: "Other Store", hits: [] }]);
    expect(notes[0]).toEqual({ merchant: "Other Store", hits: 0, coupons: 0 });
  });

  it("builds the REST URL with the storefront's like filter and page size", () => {
    const params = new URL(binsinaRestUrl("vitamin c")).searchParams;
    expect(
      params.get("searchCriteria[filter_groups][0][filters][0][field]"),
    ).toBe("name");
    expect(
      params.get("searchCriteria[filter_groups][0][filters][0][value]"),
    ).toBe("%vitamin c%");
    expect(
      params.get("searchCriteria[filter_groups][0][filters][0][condition_type]"),
    ).toBe("like");
    expect(params.get("searchCriteria[pageSize]")).toBe("24");
    // The store view rides the path, so the egress that refuses the `Store`
    // header still gets the right catalogue.
    expect(new URL(binsinaRestUrl("panadol", "en")).pathname).toBe("/rest/en/V1/products");
    expect(new URL(binsinaRestUrl("بانادول", "ar")).pathname).toBe("/rest/ar/V1/products");
  });

  it("parses the public product-repository answer into the same offer rows", () => {
    const hits = binsinaRestHits(
      {
        items: [
          ...restRows,
          {
            name: "Panadol Extra Optizorb Tablets 24's",
            price: "17.5",
            custom_attributes: [
              { attribute_code: "url_key", value: "buy-panadol-extra-optizorb-tablets-24-s" },
            ],
          },
        ],
      },
      "panadol",
    );
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({
      merchant: "BinSina",
      country: "KW",
      price: 32,
      currency: "AED",
      url: "https://www.binsina.ae/en/buy-panadol-joint-tablets-24-s.html",
      inStock: true,
      image: "https://www.binsina.ae/media/catalog/product/m/73093_1.jpg",
    });
    expect(hits[1]).toMatchObject({ price: 17.5, currency: "AED" });
    expect(hits[1].image).toBeUndefined();
  });

  it("throws on a repository answer without an items block so the HTML fallback can run", () => {
    expect(() => binsinaRestHits({ message: "upstream" }, "soap")).toThrow(/no items block/);
  });

  it("names a GraphQL errors payload instead of the opaque no-products-block", () => {
    expect(() =>
      binsinaGraphqlHits({ errors: [{ message: "Internal server error" }] }, "soap"),
    ).toThrow(/Internal server error/);
  });

  it("tries the REST repository after a hung POST rather than re-asking the same method", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      if (isGraphql(url)) throw timeoutError();
      if (isRest(url)) return restAnswer(restRows);
      return htmlResponse();
    }) as never;

    const hits = await lane!.collect("panadol", fakeFetch);
    expect(hits).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith("POST "))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith("GET ") && isRest(c.slice(4)))).toHaveLength(1);
  });
});

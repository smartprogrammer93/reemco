import { describe, expect, it } from "vitest";
import {
  BINSINA_GRAPHQL_URL,
  BINSINA_XHR_HEADERS,
  COLLECTORS,
  binsinaGraphqlGetUrl,
  binsinaGraphqlHits,
  binsinaRestHits,
  binsinaRestUrl,
  collectSettled,
  filterNotes,
} from "@/lib/collect/live-search";

/**
 * REEA-1712 — the REEA-1685 JSON hop was not winning on the box: the served
 * notes showed 39/40-hit HTML answers (a 24-row GraphQL answer cannot exceed
 * 24), so the fallback carried the lane. The first REEA-1712 stamp surfaced the
 * actual failure — the box egress gets HTTP 405 on the POST — so the hop now
 * presents the storefront's own XHR identity, falls to the GET form of the same
 * GraphQL query when the POST is refused, and carries which hop/method answered
 * (plus the lead hop's reason) onto the served lane note.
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

const soapGrid =
  '<a class="product-item-link" href="https://www.binsina.ae/en/buy-dettol-soap-165g.html">' +
  "Dettol Original Bar Soap, Pine Scent, 165g</a>" +
  '<div class="price&#x20;price-cust"> 9.10 </div>';

const htmlResponse = (): Response =>
  new Response(soapGrid, { status: 200, headers: { "content-type": "text/html" } });

/** The GET form is the same endpoint with a query string. */
function isGraphql(url: string): boolean {
  return url.startsWith(BINSINA_GRAPHQL_URL);
}

function timeoutError(): Error {
  const err = new Error("The operation was aborted due to timeout");
  err.name = "TimeoutError";
  return err;
}

describe("REEA-1712 BinSina JSON hop identity, method fallback and provenance", () => {
  it("presents the storefront's own XHR identity on the POST, not a UA-less POST", async () => {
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
    expect(headers["user-agent"]).toContain("Mozilla/5.0");
    expect(headers["accept-language"]).toBe("en-US,en;q=0.9");
    expect(headers["x-requested-with"]).toBe("XMLHttpRequest");
    expect(headers.origin).toBe("https://www.binsina.ae");
    expect(headers.referer).toBe("https://www.binsina.ae/en/");
    // REEA-1712 — the deployed echo matrix 405'd every shape carrying the
    // `Store` header; Latin queries ride the default (English) store view with
    // no header at all.
    expect(headers.store).toBeUndefined();
    expect(BINSINA_XHR_HEADERS["sec-fetch-mode"]).toBe("cors");
  });

  it("falls to the GET form when the edge refuses the POST with 405, and names the refusal", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (!isGraphql(url)) return htmlResponse();
      return init.method === "POST"
        ? new Response("method not allowed", { status: 405 })
        : graphqlAnswer(panadolRows);
    }) as never;

    const settled = await collectSettled(lane!, "panadol", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(settled.hits).toHaveLength(2);
    expect(settled.hop).toBe("graphql");
    // The POST was refused, the GET answered: the lead failure is still named.
    expect(settled.hopError).toBe("HTTP 405");
    const posts = calls.filter((c) => c.init.method === "POST");
    const gets = calls.filter((c) => c.init.method === "GET");
    expect(posts).toHaveLength(1);
    expect(gets).toHaveLength(1);
    expect(gets[0].url).toContain("query=");
    expect(gets[0].url).toContain("variables=");
    const headers = gets[0].init.headers as Record<string, string>;
    expect(headers["user-agent"]).toContain("Mozilla/5.0");
    expect(headers["x-requested-with"]).toBe("XMLHttpRequest");
    expect(headers.store).toBeUndefined();
    // The HTML hop was never paid.
    expect(calls.filter((c) => !isGraphql(c.url))).toHaveLength(0);
  });

  it("names both method failures when the GET is refused too and the HTML fallback answers", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      if (isGraphql(url)) return new Response("method not allowed", { status: 405 });
      return htmlResponse();
    }) as never;

    const settled = await collectSettled(lane!, "soap", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(settled.hop).toBe("html");
    expect(settled.hopError).toContain("POST HTTP 405");
    expect(settled.hopError).toContain("GET HTTP 405");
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

  it("builds the GET form with the URL-encoded query and variables", () => {
    const url = binsinaGraphqlGetUrl("vitamin c");
    expect(url.startsWith(`${BINSINA_GRAPHQL_URL}?`)).toBe(true);
    const params = new URL(url).searchParams;
    expect(params.get("query")).toContain("products(search: $q, pageSize: $n)");
    expect(JSON.parse(params.get("variables") ?? "{}")).toEqual({ q: "vitamin c", n: 24 });
  });

  it("names a GraphQL errors payload instead of the opaque no-products-block", () => {
    expect(() =>
      binsinaGraphqlHits({ errors: [{ message: "Internal server error" }] }, "soap"),
    ).toThrow(/Internal server error/);
  });

  it("tries the GET form after a hung POST rather than re-asking the same method", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      if (!isGraphql(url)) return htmlResponse();
      if (init.method === "POST") throw timeoutError();
      return graphqlAnswer(panadolRows);
    }) as never;

    const hits = await lane!.collect("panadol", fakeFetch);
    expect(hits).toHaveLength(2);
    expect(calls.filter((c) => c.startsWith("POST "))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith("GET "))).toHaveLength(1);
  });

  it("parses the public product-repository answer into the same offer rows", () => {
    const hits = binsinaRestHits(
      {
        items: [
          {
            name: "Panadol Joint Tablets 24's",
            price: 32,
            custom_attributes: [
              { attribute_code: "url_key", value: "buy-panadol-joint-tablets-24-s" },
              { attribute_code: "image", value: "https://www.binsina.ae/media/catalog/product/m/73093_1.jpg" },
            ],
          },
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

  it("falls to the REST repository when the edge refuses /graphql, and names both refusals", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      if (isGraphql(url)) return new Response("method not allowed", { status: 405 });
      if (url.startsWith("https://www.binsina.ae/rest/")) {
        return jsonResponse({
          items: [
            {
              name: "Panadol Joint Tablets 24's",
              price: 32,
              custom_attributes: [
                { attribute_code: "url_key", value: "buy-panadol-joint-tablets-24-s" },
              ],
            },
          ],
        });
      }
      return htmlResponse();
    }) as never;

    const settled = await collectSettled(lane!, "panadol", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(settled.hits).toHaveLength(1);
    expect(settled.hop).toBe("rest");
    expect(settled.hopError).toContain("POST HTTP 405");
    expect(settled.hopError).toContain("GET HTTP 405");
    expect(calls.some((u) => u.startsWith("https://www.binsina.ae/rest/"))).toBe(true);
    // The HTML hop was never paid: the repository answered.
    expect(calls.filter((u) => u.includes("/catalogsearch/result/"))).toHaveLength(0);
    const { notes } = filterNotes("KW", [settled]);
    expect(notes[0]).toMatchObject({ merchant: "BinSina", hits: 1, hop: "rest" });
  });
});

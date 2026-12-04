import { describe, expect, it } from "vitest";
import {
  BINSINA_GRAPHQL_URL,
  BINSINA_XHR_HEADERS,
  COLLECTORS,
  binsinaGraphqlHits,
  collectSettled,
  filterNotes,
} from "@/lib/collect/live-search";

/**
 * REEA-1712 — the REEA-1685 JSON hop was not winning on the box: the served
 * notes showed 39/40-hit HTML answers (a 24-row GraphQL answer cannot exceed
 * 24), so the fallback carried the lane and the JSON hop's failure was silent.
 * These cases pin the new contract: the hop presents the storefront's own XHR
 * identity, gets one bounded retry inside the lane budget, never re-asks a
 * 4xx, and carries which hop answered (plus the lead hop's reason) onto the
 * served lane note.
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

function timeoutError(): Error {
  const err = new Error("The operation was aborted due to timeout");
  err.name = "TimeoutError";
  return err;
}

describe("REEA-1712 BinSina JSON hop identity and budget", () => {
  it("presents the storefront's own XHR identity, not a UA-less POST", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return graphqlAnswer(panadolRows);
    }) as never;

    const hits = await lane!.collect("panadol", fakeFetch);
    expect(hits).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(BINSINA_GRAPHQL_URL);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["user-agent"]).toContain("Mozilla/5.0");
    expect(headers["accept-language"]).toBe("en-US,en;q=0.9");
    expect(headers["x-requested-with"]).toBe("XMLHttpRequest");
    expect(headers.origin).toBe("https://www.binsina.ae");
    expect(headers.referer).toBe("https://www.binsina.ae/en/");
    expect(headers.store).toBe("en");
    expect(BINSINA_XHR_HEADERS["sec-fetch-mode"]).toBe("cors");
  });

  it("retries a hung first attempt once, then answers from the JSON hop", async () => {
    const calls: string[] = [];
    let graphqlAttempts = 0;
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      if (url === BINSINA_GRAPHQL_URL) {
        graphqlAttempts += 1;
        if (graphqlAttempts === 1) throw timeoutError();
        return graphqlAnswer(panadolRows);
      }
      return new Response(soapGrid, { status: 200, headers: { "content-type": "text/html" } });
    }) as never;

    const hits = await lane!.collect("panadol", fakeFetch);
    expect(hits).toHaveLength(2);
    expect(graphqlAttempts).toBe(2);
    // The retry answered, so the expensive HTML fallback was never paid.
    expect(calls.filter((u) => u !== BINSINA_GRAPHQL_URL)).toHaveLength(0);
  });

  it("does not re-ask a 4xx, and the fallback answer names the refusal", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      if (url === BINSINA_GRAPHQL_URL) {
        return new Response("forbidden", { status: 403 });
      }
      return new Response(soapGrid, { status: 200, headers: { "content-type": "text/html" } });
    }) as never;

    const settled = await collectSettled(lane!, "soap", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(calls.filter((u) => u === BINSINA_GRAPHQL_URL)).toHaveLength(1);
    expect(settled.hop).toBe("html");
    expect(settled.hopError).toBe("HTTP 403");
    expect(settled.hits).toHaveLength(1);
  });

  it("surfaces the lead-hop failure in the lane note when the fallback answers", async () => {
    const fakeFetch = (async (url: string) => {
      if (url === BINSINA_GRAPHQL_URL) return jsonResponse({ message: "upstream" }, 500);
      return new Response(soapGrid, { status: 200, headers: { "content-type": "text/html" } });
    }) as never;

    const settled = await collectSettled(lane!, "soap", fakeFetch, {
      deadlineAt: Date.now() + 10_000,
    });
    expect(settled.hop).toBe("html");
    expect(settled.hopError).toBe("HTTP 500");
    const { notes } = filterNotes("KW", [settled]);
    expect(notes[0]).toMatchObject({
      merchant: "BinSina",
      hits: 1,
      hop: "html",
      hopError: "HTTP 500",
    });
  });

  it("names the JSON hop when it actually answered", async () => {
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
    const { notes } = filterNotes("KW", [
      { merchant: "Other Store", hits: [] },
    ]);
    expect(notes[0]).toEqual({ merchant: "Other Store", hits: 0, coupons: 0 });
  });

  it("names a GraphQL errors payload instead of the opaque no-products-block", () => {
    expect(() =>
      binsinaGraphqlHits({ errors: [{ message: "Internal server error" }] }, "soap"),
    ).toThrow(/Internal server error/);
  });
});

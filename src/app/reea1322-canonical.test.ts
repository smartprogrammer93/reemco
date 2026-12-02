/**
 * REEA-1322 — the served canonical contract for filtered results views and
 * product pages.
 *
 * These pins call the pages' own generateMetadata with a mocked request
 * (next/headers) and assert the exact canonical string the served document
 * emits. They are the code-side proof of AC1/AC3/AC6; the live first-paint
 * measurement is the QA pass on the served stamp.
 */
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  localeHeader: undefined as "ar" | "en" | undefined,
  localeCookie: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "rc_locale" && state.localeCookie
        ? { name, value: state.localeCookie }
        : undefined,
  }),
  headers: async () =>
    new Headers(state.localeHeader ? { "x-locale": state.localeHeader } : {}),
}));

// The PDP head is pinned on URL shape, not live data: the resolver is stubbed
// so the canonical string is the only thing under test here.
vi.mock("@/lib/pdp-page-data", () => ({
  loadPdpPageData: async () => null,
}));

import { generateMetadata as resultsMetadata } from "@/app/results/page";
import { generateMetadata as productMetadata } from "@/app/product/[productId]/page";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

const origin = DEFAULT_SITE_ORIGIN;

function reset() {
  state.localeHeader = undefined;
  state.localeCookie = undefined;
}

describe("REEA-1322 AC1 — a filtered results view is self-canonical", () => {
  it("carries q, market=sa and stock=all exactly as the address declares", async () => {
    reset();
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone", market: "sa", stock: "all" }),
    });
    expect(meta.alternates?.canonical).toBe(
      `${origin}/results?q=iphone&market=sa&stock=all`,
    );
  });

  it("normalizes an uppercase/legacy address onto the one canonical form", async () => {
    reset();
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone", market: "SA", oos: "1" }),
    });
    expect(meta.alternates?.canonical).toBe(
      `${origin}/results?q=iphone&market=sa&stock=all`,
    );
  });

  it("keeps page 2 in the canonical beside the filter state", async () => {
    reset();
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({
        q: "iphone",
        page: "2",
        market: "eg",
        stock: "all",
      }),
    });
    expect(meta.alternates?.canonical).toBe(
      `${origin}/results?q=iphone&page=2&market=eg&stock=all`,
    );
  });

  it("omits the pinned defaults (KW, in-stock)", async () => {
    reset();
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone", market: "kw", stock: "in" }),
    });
    expect(meta.alternates?.canonical).toBe(`${origin}/results?q=iphone`);
  });

  it("keeps the explicit All chip", async () => {
    reset();
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone", market: "ALL" }),
    });
    expect(meta.alternates?.canonical).toBe(`${origin}/results?q=iphone&market=ALL`);
  });

  it("ignores unknown market/stock and the reserved params (AC6)", async () => {
    reset();
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({
        q: "iphone",
        market: "us",
        stock: "maybe",
        sort: "zzz",
        verified: "1",
        coupons: "1",
      }),
    });
    expect(meta.alternates?.canonical).toBe(`${origin}/results?q=iphone`);
  });

  it("AR keeps the /ar prefix and the same filter state", async () => {
    reset();
    state.localeHeader = "ar";
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone", market: "sa", stock: "all" }),
    });
    expect(meta.alternates?.canonical).toBe(
      `${origin}/ar/results?q=iphone&market=sa&stock=all`,
    );
  });
});

describe("REEA-1322 scope 2 — the PDP canonical", () => {
  it("carries a non-default market but never q or the o= seed", async () => {
    reset();
    const meta = await productMetadata({
      params: Promise.resolve({ productId: "iphone-17-pro" }),
      searchParams: Promise.resolve({
        q: "iphone 17",
        market: "sa",
        o: "Zm9vYmFy",
      }),
    });
    expect(meta.alternates?.canonical).toBe(
      `${origin}/product/iphone-17-pro?market=sa`,
    );
    expect(meta.alternates?.canonical).not.toContain("q=");
    expect(meta.alternates?.canonical).not.toContain("o=");
  });

  it("stays the bare product URL for the default/unknown market", async () => {
    reset();
    const meta = await productMetadata({
      params: Promise.resolve({ productId: "iphone-17-pro" }),
      searchParams: Promise.resolve({ q: "iphone 17", market: "kw" }),
    });
    expect(meta.alternates?.canonical).toBe(`${origin}/product/iphone-17-pro`);

    const unknown = await productMetadata({
      params: Promise.resolve({ productId: "iphone-17-pro" }),
      searchParams: Promise.resolve({ q: "iphone 17", market: "us" }),
    });
    expect(unknown.alternates?.canonical).toBe(`${origin}/product/iphone-17-pro`);
  });

  it("AR keeps the /ar prefix on the PDP canonical", async () => {
    reset();
    state.localeHeader = "ar";
    const meta = await productMetadata({
      params: Promise.resolve({ productId: "iphone-17-pro" }),
      searchParams: Promise.resolve({ market: "eg" }),
    });
    expect(meta.alternates?.canonical).toBe(
      `${origin}/ar/product/iphone-17-pro?market=eg`,
    );
  });
});

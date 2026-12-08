/**
 * REEA-1321 — canonical + reciprocal hreflang per locale.
 *
 * The measured defect: AR pages emitted the EN canonical
 * (`/results?q=iphone`) and home had no canonical at all, so Google saw the
 * Arabic half of the site as a duplicate of EN. The PM contract is explicit:
 * canonical is self-referencing per locale and every indexable route carries
 * en/ar/x-default alternates that are reciprocal.
 *
 * These pins call the pages' own generateMetadata with a mocked request
 * (next/headers) so the /ar URL prefix — and the bare-URL-plus-cookie case —
 * resolve exactly as they do on the served box:
 *  - AC4: bare home is EN, self-canonical, with the en/ar/x-default set;
 *  - AC5: bare /results with rc_locale=ar canonicalises to /ar/results?q=;
 *  - /ar on home/results/PDP/category/static canonicalises to /ar… and emits
 *    the same alternates as its EN twin.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Metadata } from "next";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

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

import { generateMetadata as homeMetadata } from "@/app/page";
import { generateMetadata as resultsMetadata } from "@/app/results/page";
import { generateMetadata as searchMetadata } from "@/app/search/page";
import { generateMetadata as productMetadata } from "@/app/product/[productId]/page";
import { generateMetadata as categoryMetadata } from "@/app/c/[slug]/page";
import { generateMetadata as aboutMetadata } from "@/app/about/page";
import { generateMetadata as contactMetadata } from "@/app/contact/page";
import { generateMetadata as privacyMetadata } from "@/app/privacy/page";

beforeEach(() => {
  state.localeHeader = undefined;
  state.localeCookie = undefined;
});

const en = `${DEFAULT_SITE_ORIGIN}`;

function languagesOf(meta: Metadata) {
  return meta.alternates?.languages;
}

describe("REEA-1321 AC4 — bare home is EN, self-canonical, reciprocal alternates", () => {
  it("emits a self-canonical and the en/ar/x-default set with no cookie", async () => {
    const meta = await homeMetadata();
    expect(meta.alternates?.canonical).toBe(`${en}/`);
    expect(languagesOf(meta)).toEqual({
      en: `${en}/`,
      ar: `${en}/ar`,
      "x-default": `${en}/`,
    });
  });

  it("/ar home canonicalises to /ar (URL wins over a cookie saying EN)", async () => {
    state.localeHeader = "ar";
    state.localeCookie = "en";
    const meta = await homeMetadata();
    expect(meta.alternates?.canonical).toBe(`${en}/ar`);
    expect(languagesOf(meta)?.ar).toBe(`${en}/ar`);
    expect(languagesOf(meta)?.en).toBe(`${en}/`);
  });
});

describe("REEA-1321 AC5 — AR results canonicalises to the /ar URL", () => {
  it("a bare /results?q= with rc_locale=ar canonicalises to /ar/results?q=", async () => {
    state.localeCookie = "ar";
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone" }),
    });
    expect(meta.alternates?.canonical).toBe(`${en}/ar/results?q=iphone`);
    expect(languagesOf(meta)).toEqual({
      en: `${en}/results?q=iphone`,
      ar: `${en}/ar/results?q=iphone`,
      "x-default": `${en}/results?q=iphone`,
    });
  });

  it("the /ar/results URL keeps q and canonicalises to itself", async () => {
    state.localeHeader = "ar";
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone", page: "2" }),
    });
    expect(meta.alternates?.canonical).toBe(`${en}/ar/results?q=iphone&page=2`);
    expect(languagesOf(meta)?.en).toBe(`${en}/results?q=iphone&page=2`);
  });

  it("EN results stay self-canonical on the bare URL (no regression)", async () => {
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone 17 pro" }),
    });
    expect(meta.alternates?.canonical).toBe(`${en}/results?q=iphone%2017%20pro`);
    expect(languagesOf(meta)?.ar).toBe(`${en}/ar/results?q=iphone%2017%20pro`);
  });

  it("/ar/search canonicalises to /ar/results?q= (the one canonical shape)", async () => {
    state.localeHeader = "ar";
    const meta = await searchMetadata({
      searchParams: Promise.resolve({ q: "iphone" }),
    });
    expect(meta.alternates?.canonical).toBe(`${en}/ar/results?q=iphone`);
  });
});

describe("REEA-1321 AC4 — PDP and category carry reciprocal alternates", () => {
  it("a /ar PDP canonicalises to /ar/product/<canonical key>", async () => {
    state.localeHeader = "ar";
    const meta = await productMetadata({
      params: Promise.resolve({ productId: "apple-iphone17-pro-256gb" }),
      searchParams: Promise.resolve({}),
    });
    expect(meta.alternates?.canonical).toBe(`${en}/ar/product/iphone-17-pro`);
    expect(languagesOf(meta)).toEqual({
      en: `${en}/product/iphone-17-pro`,
      ar: `${en}/ar/product/iphone-17-pro`,
      "x-default": `${en}/product/iphone-17-pro`,
    });
  });

  it("a bare PDP stays self-canonical on the bare URL", async () => {
    const meta = await productMetadata({
      params: Promise.resolve({ productId: "iphone-17-pro" }),
      searchParams: Promise.resolve({}),
    });
    expect(meta.alternates?.canonical).toBe(`${en}/product/iphone-17-pro`);
    expect(languagesOf(meta)?.ar).toBe(`${en}/ar/product/iphone-17-pro`);
  });

  it("a /ar category canonicalises to /ar/c/<slug>", async () => {
    state.localeHeader = "ar";
    const meta = await categoryMetadata({ params: Promise.resolve({ slug: "tv" }) });
    expect(meta.alternates?.canonical).toBe(`${en}/ar/d/electronics/tv`);
    expect(languagesOf(meta)).toEqual({
      en: `${en}/d/electronics/tv`,
      ar: `${en}/ar/d/electronics/tv`,
      "x-default": `${en}/d/electronics/tv`,
    });
    // REEA-1335 — the category head now folds the same live shelf stage the
    // page paints, so the canonical-shape pin needs headroom for one fan-out
    // (the assertion itself is unchanged). REEA-1603 — measured on the coder
    // box 2026-12-03: 13.4 s at the pre-change head and 12.3 s with the two
    // pharmacy lanes answering through their own search services, i.e. the
    // live fan-out is the cost and the old 15 s ceiling sat right on it; the
    // CI runner measured 15.6 s and failed the deploy gate. Headroom is raised
    // to roughly 2x the slowest measured run instead of trimming a real
    // assertion.
    // REEA-1686 — this fan-out includes the must-carry Xcite lane's own
    // attempt window, which REEA-1686 raised from 6 s to 7.8 s (the widest
    // that still fits the shipped two-attempt budget). On the coder box the
    // pin passes standalone in 16.2 s and crossed the old 30 s ceiling only
    // when the full suite ran its live files in parallel — the ceiling sat on
    // the tail it was written against. Raised to 90 s: the 45 s ceiling was
    // still crossed when several live-network files ran concurrently (a
    // measured 45 s+ timeout on the full suite while the same pin passed in
    // 13 s standalone), so the headroom must cover the parallel-load tail, not
    // the standalone run. The canonical-shape assertion is untouched.
  }, 90000);
});

describe("REEA-1321 — static trust pages are locale-scoped too", () => {
  it("each page self-canonicalises per locale with reciprocal alternates", async () => {
    for (const [path, meta] of [
      ["/about", await aboutMetadata()],
      ["/contact", await contactMetadata()],
      ["/privacy", await privacyMetadata()],
    ] as const) {
      expect(meta.alternates?.canonical).toBe(`${en}${path}`);
      expect(languagesOf(meta)?.ar).toBe(`${en}/ar${path}`);
      expect(languagesOf(meta)?.["x-default"]).toBe(`${en}${path}`);
    }
  });

  it("/ar static pages canonicalise under /ar", async () => {
    state.localeHeader = "ar";
    const meta = await aboutMetadata();
    expect(meta.alternates?.canonical).toBe(`${en}/ar/about`);
  });
});

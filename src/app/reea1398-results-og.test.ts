/**
 * REEA-1398 — the /results and /ar/results share-preview head.
 *
 * The measured defect: the served results document carried 0 `og:`/`twitter:`
 * tags while home/category/PDP carried 19, so every shared search URL unfurled
 * as a bare link. These pins call the pages' own generateMetadata with a mocked
 * request (next/headers) and assert the same tag shape the other surfaces emit,
 * the query in the title/description, and locale-correct AR canonical/image.
 *
 * The card asserts no amount on purpose: the head is emitted before the live
 * fan-out lands, so the image is the existing /api/og pending state rather than
 * a figure the page has not painted yet.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Metadata } from "next";
import { NextRequest } from "next/server";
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

import { generateMetadata as resultsMetadata } from "@/app/results/page";
import { generateMetadata as searchMetadata } from "@/app/search/page";
import { GET as ogRoute } from "@/app/api/og/route";

const origin = DEFAULT_SITE_ORIGIN;

beforeEach(() => {
  state.localeHeader = undefined;
  state.localeCookie = undefined;
});

type OgRecord = Record<string, unknown>;
type TwRecord = Record<string, unknown>;

function ogOf(meta: Metadata): OgRecord {
  return meta.openGraph as OgRecord;
}
function twOf(meta: Metadata): TwRecord {
  return meta.twitter as TwRecord;
}
function firstImage(record: Record<string, unknown>): Record<string, unknown> {
  return (record.images as Array<Record<string, unknown>>)[0];
}

/** The same leaf set home/category/PDP emit (11 og + 8 twitter tags). */
function assertComparableSet(meta: Metadata) {
  const og = ogOf(meta);
  const tw = twOf(meta);
  expect(Object.keys(og).sort()).toEqual(
    ["description", "images", "locale", "siteName", "title", "type", "url"].sort(),
  );
  expect(Object.keys(tw).sort()).toEqual(
    ["card", "description", "images", "title"].sort(),
  );
  expect(og.type).toBe("website");
  expect(og.siteName).toBeTruthy();
  expect(tw.card).toBe("summary_large_image");
  const ogImage = firstImage(og);
  expect(ogImage.width).toBe(1200);
  expect(ogImage.height).toBe(630);
  expect(String(ogImage.url)).toContain("/api/og?");
  expect(String(ogImage.url)).toContain("s=results");
  expect(String(ogImage.url)).not.toContain("price=");
}

describe("REEA-1398 AC-1 — EN results head carries the share-preview set", () => {
  it("emits the comparable og/twitter set with the query in the copy", async () => {
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone 17 pro" }),
    });
    assertComparableSet(meta);
    const og = ogOf(meta);
    const tw = twOf(meta);
    expect(String(og.title)).toContain("iphone 17 pro");
    expect(String(og.title)).toContain("Kuwait");
    expect(String(og.description)).toContain("iphone 17 pro");
    expect(og.locale).toBe("en_KW");
    expect(og.url).toBe(`${origin}/results?q=iphone%2017%20pro`);
    expect(String(og.url)).not.toContain("reemco.vercel.app");
    expect(tw.title).toBe(og.title);
    expect(tw.description).toBe(og.description);
    expect(String(firstImage(og).url)).toBe(
      `${origin}/api/og?lang=en&s=results&name=iphone+17+pro`,
    );
    expect(firstImage(og).alt).toContain("iphone 17 pro");
    // The duplicate /search address canonicalises here, never to /search.
    expect(String(og.url)).not.toContain("/search");
  });

  it("keeps the page-2 slice self-canonical", async () => {
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone", page: "2" }),
    });
    expect(ogOf(meta).url).toBe(`${origin}/results?q=iphone&page=2`);
  });

  it("an empty query names the market instead of emitting a generic card", async () => {
    const meta = await resultsMetadata({ searchParams: Promise.resolve({}) });
    assertComparableSet(meta);
    expect(String(ogOf(meta).title)).toContain("all products");
    expect(String(firstImage(ogOf(meta)).url)).toContain("name=all+products");
    expect(ogOf(meta).url).toBe(`${origin}/results`);
  });
});

describe("REEA-1398 AC-2 — AR results head is locale-correct", () => {
  it("emits Arabic copy, ar_KW and the /ar canonical on the AR URL", async () => {
    state.localeHeader = "ar";
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "آيفون 17 برو" }),
    });
    assertComparableSet(meta);
    const og = ogOf(meta);
    expect(og.locale).toBe("ar_KW");
    expect(String(og.title)).toContain("أسعار");
    expect(String(og.title)).toContain("آيفون 17 برو");
    expect(String(og.description)).toContain("آيفون 17 برو");
    expect(og.url).toBe(
      `${origin}/ar/results?q=${encodeURIComponent("آيفون 17 برو")}`,
    );
    const image = new URL(String(firstImage(og).url));
    expect(image.searchParams.get("lang")).toBe("ar");
    expect(image.searchParams.get("s")).toBe("results");
    expect(image.searchParams.get("name")).toBe("آيفون 17 برو");
    expect(String(og.siteName)).toBe("ريمكو");
  });

  it("a bare /results under rc_locale=ar canonicalises to /ar/results", async () => {
    state.localeCookie = "ar";
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone" }),
    });
    expect(ogOf(meta).url).toBe(`${origin}/ar/results?q=iphone`);
    expect(ogOf(meta).locale).toBe("ar_KW");
  });
});

describe("REEA-1398 — the /search duplicate shares the /results card", () => {
  it("advertises the /results canonical URL and the query copy", async () => {
    const meta = await searchMetadata({
      searchParams: Promise.resolve({ q: "iphone 17 pro" }),
    });
    assertComparableSet(meta);
    expect(ogOf(meta).url).toBe(`${origin}/results?q=iphone%2017%20pro`);
    expect(String(ogOf(meta).title)).toContain("iphone 17 pro");
  });
});

describe("REEA-1398 — /api/og accepts the results surface", () => {
  it("labels the rendered card as results, pending (no amount)", async () => {
    const res = await ogRoute(
      new NextRequest(
        `${origin}/api/og?lang=en&s=results&name=${encodeURIComponent("iphone 17 pro")}`,
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    expect(res.headers.get("x-og-card")).toContain("en:results:pending:0");
  });
});

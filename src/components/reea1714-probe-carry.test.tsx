// @vitest-environment jsdom
/**
 * REEA-1714 — the URL-borne `probe=human` tag must survive the search flow
 * without a cookie or any stored identity, and must never leak into the
 * canonical/hreflang/OG/JSON-LD/sitemap URL class.
 *
 * These pins cover the cheap code-side contract:
 *  - AC1/AC3/AC5: the forms carry the tag only when THIS visit's URL has it;
 *  - AC2: a tagged results card paints the tag on its product links and
 *    outbound offer CTAs, and the PDP comparison link keeps it;
 *  - AC4: the canonical builders ignore `probe` and the page metadata never
 *    advertises it.
 */
import { cleanup, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import SearchForm from "@/components/SearchForm";
import ResultsStickySearch from "@/components/ResultsStickySearch";
import ProductResultCard from "@/components/ProductResultCard";
import { ProbeProvider } from "@/components/ProbeProvider";
import { carriedProbe, withProbe } from "@/lib/probe-carry";
import { buildProductHref, buildResultsHref } from "@/lib/country";
import { canonicalPdpSearch, canonicalResultsSearch } from "@/lib/canonical-url";
import { localeAlternates } from "@/lib/locale-url";
import type { NormalizedProduct } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(() => cleanup());

describe("REEA-1714 — the tag is a bounded URL token, never an identity", () => {
  it("accepts the documented labels and rejects absent/empty/unsafe values", () => {
    expect(carriedProbe("human")).toBe("human");
    expect(carriedProbe("1")).toBe("1");
    expect(carriedProbe(["human", "1"])).toBe("human");
    expect(carriedProbe(" HUMAN ")).toBe("HUMAN");
    expect(carriedProbe(null)).toBeNull();
    expect(carriedProbe(undefined)).toBeNull();
    expect(carriedProbe("")).toBeNull();
    expect(carriedProbe("   ")).toBeNull();
    expect(carriedProbe("human&evil=1")).toBeNull();
  });

  it("appends to internal and absolute retailer URLs, preserves hashes, and never doubles", () => {
    expect(withProbe("/results?q=iphone", "human")).toBe(
      "/results?q=iphone&probe=human",
    );
    expect(withProbe("/product/p1", "human")).toBe("/product/p1?probe=human");
    expect(withProbe("https://jarir.example/p", "human")).toBe(
      "https://jarir.example/p?probe=human",
    );
    expect(withProbe("https://jarir.example/p#offers", "human")).toBe(
      "https://jarir.example/p?probe=human#offers",
    );
    expect(withProbe("/results?q=iphone&probe=human", "human")).toBe(
      "/results?q=iphone&probe=human",
    );
    expect(withProbe("/results?q=iphone", null)).toBe("/results?q=iphone");
    expect(withProbe("mailto:a@b.c", "human")).toBe("mailto:a@b.c");
  });
});

describe("REEA-1714 AC1/AC3 — the search form carries only this visit's tag", () => {
  it("renders a hidden probe field and the locale-scoped action for a tagged visit", () => {
    const en = renderToStaticMarkup(
      <ProbeProvider probe="human">
        <SearchForm variant="hero" locale="en" />
      </ProbeProvider>,
    );
    expect(en).toContain('action="/results"');
    expect(en).toContain('name="probe"');
    expect(en).toContain('value="human"');

    const ar = renderToStaticMarkup(
      <ProbeProvider probe="human">
        <SearchForm variant="hero" locale="ar" />
      </ProbeProvider>,
    );
    expect(ar).toContain('action="/ar/results"');
    expect(ar).toContain('name="probe"');
    expect(ar).toContain('value="human"');
  });

  it("renders no probe field for an untagged visit", () => {
    const html = renderToStaticMarkup(
      <ProbeProvider probe={null}>
        <SearchForm variant="hero" locale="en" />
      </ProbeProvider>,
    );
    expect(html).not.toContain('name="probe"');
    expect(html).not.toContain("probe=");
  });

  it("the results search row and its sticky twin carry the same tag", () => {
    const tagged = renderToStaticMarkup(
      <ProbeProvider probe="human">
        <ResultsStickySearch
          query="iphone"
          locale="en"
          country={null}
          showOutOfStock={false}
          onSelectCountry={() => {}}
          onToggleStock={() => {}}
          onRefresh={() => {}}
        />
      </ProbeProvider>,
    );
    // REEA-1773 — there is one search form now; the sticky twin is a status
    // row, so only the in-flow form carries the probe field.
    expect(tagged.match(/name="probe"/g)).toHaveLength(1);
    expect(tagged).toContain('value="human"');

    const untagged = renderToStaticMarkup(
      <ProbeProvider probe={null}>
        <ResultsStickySearch
          query="iphone"
          locale="en"
          country={null}
          showOutOfStock={false}
          onSelectCountry={() => {}}
          onToggleStock={() => {}}
          onRefresh={() => {}}
        />
      </ProbeProvider>,
    );
    expect(untagged).not.toContain('name="probe"');
  });
});

describe("REEA-1714 AC2 — tagged navigation keeps the tag", () => {
  it("the shared href builders append the tag only when it is present", () => {
    expect(buildResultsHref("iphone", 1, "KW", false, "human")).toBe(
      "/results?q=iphone&probe=human",
    );
    expect(buildResultsHref("iphone", 1, "KW", false, null)).toBe(
      "/results?q=iphone",
    );
    expect(buildProductHref("p1", "iphone", "KW", null, "human")).toBe(
      "/product/p1?q=iphone&probe=human",
    );
    expect(buildProductHref("p1", "iphone", "KW", null, null)).toBe(
      "/product/p1?q=iphone",
    );
  });

  it("a tagged results card puts the tag on its product link and offer CTA", () => {
    const product: NormalizedProduct = {
      productId: "p1",
      title: "Sony WH-1000XM6",
      brand: "Sony",
      offers: [
        {
          merchant: "Jarir",
          price: 99,
          currency: "KWD",
          url: "https://jarir.example/p",
          inStock: true,
        },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: "2026-12-03T17:00:00Z",
    };

    const tagged = render(
      <ProbeProvider probe="human">
        <ProductResultCard
          product={product}
          query="sony"
          country="KW"
          rank={0}
          locale="en"
          renderStartMs={Date.parse("2026-12-03T17:00:00Z")}
          shareOrigin="https://ns539626.ip-144-217-72.net"
          isBest
        />
      </ProbeProvider>,
    );
    const productLink = tagged.container.querySelector(
      'a[href="/product/p1?q=sony&probe=human"]',
    );
    expect(productLink).toBeTruthy();
    const offerCta = tagged.container.querySelector(
      'a[href="https://jarir.example/p?probe=human"]',
    );
    expect(offerCta).toBeTruthy();

    cleanup();

    const untagged = render(
      <ProbeProvider probe={null}>
        <ProductResultCard
          product={product}
          query="sony"
          country="KW"
          rank={0}
          locale="en"
          renderStartMs={Date.parse("2026-12-03T17:00:00Z")}
          shareOrigin="https://ns539626.ip-144-217-72.net"
          isBest
        />
      </ProbeProvider>,
    );
    expect(untagged.container.querySelectorAll('a[href*="probe="]')).toHaveLength(0);
  });
});

describe("REEA-1714 AC4 — the tag never enters the canonical URL class", () => {
  it("canonical builders accept and ignore probe", () => {
    expect(canonicalResultsSearch({ q: "iphone", probe: "human" })).toBe(
      "?q=iphone",
    );
    expect(
      canonicalResultsSearch({
        q: "iphone",
        market: "sa",
        stock: "all",
        probe: "human",
      }),
    ).toBe("?q=iphone&market=sa&stock=all");
    // Kuwait-only PDP: no market param, and never the probe tag.
    expect(canonicalPdpSearch()).toBe("");
  });

  it("the hreflang/canonical pair carries the canonical search, never probe", () => {
    const search = canonicalResultsSearch({ q: "iphone", probe: "human" });
    const alternates = localeAlternates({
      locale: "ar",
      origin: "https://ns539626.ip-144-217-72.net",
      path: "/results",
      search,
    });
    expect(alternates.canonical).toBe(
      "https://ns539626.ip-144-217-72.net/ar/results?q=iphone",
    );
    expect(Object.values(alternates.languages).join(" ")).not.toContain("probe");
  });
});

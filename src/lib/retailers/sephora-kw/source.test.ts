import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// The browser tier launches Chromium; the sitemap and reader tests inject a
// 403 page or a fixture body instead, so they run in CI without a browser.
const { headlessHtmlMock } = vi.hoisted(() => ({ headlessHtmlMock: vi.fn() }));
vi.mock("@/lib/retailers/headless", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/retailers/headless")>();
  return { ...actual, headlessHtml: headlessHtmlMock };
});

import {
  sephoraKuwaitSource,
  sephoraProductUrls,
  sephoraSitemaps,
} from "@/lib/retailers/sephora-kw/source";
import type { IngestContext } from "@/lib/retailers/types";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/sephora-kw/fixtures", name), "utf8");
}

describe("Sephora Kuwait sitemap", () => {
  it("reads only the Kuwait product sitemaps from the store's index", () => {
    const sitemaps = sephoraSitemaps(fixture("sitemap-index.xml"));
    expect(sitemaps).toEqual([
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-0.xml",
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-1.xml",
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-2.xml",
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-3.xml",
    ]);
  });

  it("reads only English Kuwait product pages from a product sitemap", () => {
    const urls = sephoraProductUrls(fixture("sitemap.xml"));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => /^https:\/\/www\.sephora\.me\/kw-en\/p\/[^/]+\/[A-Za-z0-9]+\/?$/.test(url))).toBe(true);
    expect(urls).toContain("https://www.sephora.me/kw-en/p/gogo-cooling-shimmer-eye-shadow-stick/P10063156");
    expect(urls.some((url) => url.includes("/kw-ar/"))).toBe(false);
  });

  it("returns no sitemaps for an index without KW entries", () => {
    expect(sephoraSitemaps("<sitemapindex><sitemap><loc>https://www.sephora.me/sitemap/en-AE/x.xml</loc></sitemap></sitemapindex>")).toEqual([]);
  });
});

describe("Sephora Kuwait access", () => {
  it("takes the Kuwait egress for pages and a direct egress for the photo CDN", () => {
    expect(sephoraKuwaitSource.egress).toBe("kw");
    expect(sephoraKuwaitSource.imageEgress).toBe("direct");
    // The static Commerce Cloud host answers a red-X; the worker fetches the
    // image-service host instead.
    expect(sephoraKuwaitSource.imageUrlRewrite).toBeTypeOf("function");
  });

  it("retries the reader once when its answer is the edge's block page", async () => {
    headlessHtmlMock.mockResolvedValue({
      status: 403,
      html: '<html><head><title>Access Denied</title></head><body></body></html>',
      finalUrl: "https://www.sephora.me/kw-en/p/honey-gloss-ceramide-therapy-hair-mask/P10061523",
    });
    const BLOCK = '<html><head> <title>Access Denied</title> </head><body> <h1>Access Denied</h1> You don\'t have permission </body></html>';
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls += 1;
      const body = calls === 1 ? BLOCK : fixture("product.html");
      return new Response(body, { status: 200, headers: { "content-type": "text/plain" } });
    });
    const ctx: IngestContext = {
      fetch: async () => {
        throw new Error("the store proxy must not carry the reader");
      },
      now: () => new Date("2026-12-08T23:50:00Z"),
      log: () => {},
    };
    const item = await sephoraKuwaitSource.getProduct(
      {
        externalId: "P10061523",
        sourceUrl: "https://www.sephora.me/kw-en/p/honey-gloss-ceramide-therapy-hair-mask/P10061523",
      },
      ctx,
    );
    expect(calls).toBe(2);
    expect(item?.title).toBe("Honey Gloss Ceramide Therapy Hair Mask");
    vi.unstubAllGlobals();
  });

  it("reads the store's page through the reader when the browser is refused", async () => {
    headlessHtmlMock.mockResolvedValue({
      status: 403,
      html: '<html><head><title>Access Denied</title></head><body></body></html>',
      finalUrl: "https://www.sephora.me/kw-en/p/honey-gloss-ceramide-therapy-hair-mask/P10061523",
    });
    // The reader is its own origin: it fetches directly, never through the
    // store's Kuwait egress, so the test stubs the process fetch.
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response(fixture("product.html"), { status: 200, headers: { "content-type": "text/html" } });
    });
    const ctx: IngestContext = {
      fetch: async () => {
        throw new Error("the store proxy must not carry the reader");
      },
      now: () => new Date("2026-12-08T23:50:00Z"),
      log: () => {},
    };
    const item = await sephoraKuwaitSource.getProduct(
      {
        externalId: "P10061523",
        sourceUrl: "https://www.sephora.me/kw-en/p/honey-gloss-ceramide-therapy-hair-mask/P10061523",
      },
      ctx,
    );
    expect(item?.title).toBe("Honey Gloss Ceramide Therapy Hair Mask");
    expect(item?.priceKwd).toBe("8.000");
    expect(seen[0]).toBe("https://r.jina.ai/https://www.sephora.me/kw-en/p/honey-gloss-ceramide-therapy-hair-mask/P10061523");
    vi.unstubAllGlobals();
  });
});

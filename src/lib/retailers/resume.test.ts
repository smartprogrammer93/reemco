import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aceHardwareSource } from "@/lib/retailers/ace-hardware/source";
import { boutiqaatSource } from "@/lib/retailers/boutiqaat/source";
import { homeCentreSource } from "@/lib/retailers/home-centre/source";
import { createIngestContext, createPoliteFetcher } from "@/lib/retailers/polite-fetch";
import type { IngestCursor, RawProduct } from "@/lib/retailers/types";

/**
 * A deploy restarts the worker mid-sweep. A long listing resumes at the page
 * an earlier attempt stored, so the restart loses minutes instead of re-reading
 * the catalog from the first page.
 */
function fixture(dir: string, name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers", dir, "fixtures", name), "utf8");
}

function context(
  fetchImpl: (url: string) => Promise<Response>,
  cursor: IngestCursor,
  saveCursor: (cursor: IngestCursor) => Promise<void>,
) {
  const fetcher = createPoliteFetcher({
    politeness: { ...aceHardwareSource.politeness, respectRobotsTxt: false },
    fetchImpl,
    sleep: async () => undefined,
  });
  return createIngestContext(fetcher, { cursor, saveCursor, now: () => new Date("2026-12-10T06:00:00Z") });
}

async function collect(source: { listProducts(ctx: ReturnType<typeof context>): AsyncIterable<RawProduct> }, ctx: ReturnType<typeof context>) {
  const items: RawProduct[] = [];
  for await (const item of source.listProducts(ctx)) items.push(item);
  return items;
}

describe("resumable listing sweeps", () => {
  it("ACE resumes at the saved category page instead of the first page", async () => {
    const calls: string[] = [];
    const home =
      '<meta name="csrf-token" content="test-token">' +
      '<a href="https://www.acekuwait.com/category/Cat-A">A</a>' +
      '<a href="https://www.acekuwait.com/category/Cat-B">B</a>';
    const fetchImpl = async (url: string): Promise<Response> => {
      calls.push(url);
      if (url === "https://www.acekuwait.com/") return new Response(home, { status: 200 });
      if (url.includes("/filter/Cat-A?page=2")) return new Response(JSON.stringify({ products: "", last_page: 1 }), { status: 200 });
      if (url.includes("/filter/Cat-B?page=1")) return new Response(fixture("ace-hardware", "filter-page.json"), { status: 200 });
      throw new Error(`unexpected ACE URL ${url}`);
    };
    const saved: IngestCursor[] = [];
    const ctx = context(fetchImpl, { category: "Cat-A", page: 2 }, async (cursor) => {
      saved.push(cursor);
    });
    const items = await collect(aceHardwareSource, ctx);

    // Cat-A page 1 was already stored by the earlier attempt; the walk starts
    // at page 2, skips the exhausted category and lands on Cat-B page 1.
    expect(calls.some((url) => url.includes("/filter/Cat-A?page=1"))).toBe(false);
    expect(calls.some((url) => url.includes("/filter/Cat-A?page=2"))).toBe(true);
    expect(calls.some((url) => url.includes("/filter/Cat-B?page=1"))).toBe(true);
    expect(items.length).toBeGreaterThan(0);
    expect(saved.at(-1)).toEqual({ category: "Cat-B", page: 2 });
  });

  it("Boutiqaat resumes at the saved gender and category page", async () => {
    const calls: string[] = [];
    const listing = fixture("boutiqaat", "listing.json");
    const html = `<script id="__NEXT_DATA__" type="application/json">${listing}</script>`;
    const empty = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { response: { products: [] } } },
    })}</script>`;
    const sitemap = (gender: string) =>
      `<urlset><url><loc>https://www.boutiqaat.com/en-kw/${gender}/cat-a/</loc></url>` +
      `<url><loc>https://www.boutiqaat.com/en-kw/${gender}/cat-b/</loc></url></urlset>`;
    const fetchImpl = async (url: string): Promise<Response> => {
      calls.push(url);
      if (url.endsWith("/men/categories.xml")) return new Response(sitemap("men"), { status: 200 });
      if (url.endsWith("/women/categories.xml")) return new Response(sitemap("women"), { status: 200 });
      if (url.includes("/men/cat-a?") && url.includes("page=2")) return new Response(html, { status: 200 });
      return new Response(empty, { status: 200 });
    };
    const saved: IngestCursor[] = [];
    const ctx = context(fetchImpl, { gender: "men", category: "https://www.boutiqaat.com/en-kw/men/cat-a", page: 2 }, async (cursor) => {
      saved.push(cursor);
    });
    const items = await collect(boutiqaatSource, ctx);

    expect(calls.some((url) => url.includes("/men/cat-a?") && url.includes("page=1"))).toBe(false);
    expect(calls.some((url) => url.includes("/men/cat-a?") && url.includes("page=2"))).toBe(true);
    expect(items.length).toBeGreaterThan(0);
  });

  it("Home Centre resumes at the saved category page", async () => {
    const calls: string[] = [];
    const sitemap =
      '<urlset><url><loc>https://www.homecentre.com/kw/en/c/cat-a</loc></url>' +
      '<url><loc>https://www.homecentre.com/kw/en/c/cat-b</loc></url></urlset>';
    const page = fixture("home-centre", "category-page.html");
    const empty = "<html><body>no items here</body></html>";
    const fetchImpl = async (url: string): Promise<Response> => {
      calls.push(url);
      if (url === "https://www.homecentre.com/kw/en/sitemap_categories.xml") return new Response(sitemap, { status: 200 });
      if (url.includes("/c/cat-a?p=2")) return new Response(empty, { status: 200 });
      if (url.includes("/c/cat-b?p=")) return new Response(empty, { status: 200 });
      if (url.includes("/c/cat-b")) return new Response(page, { status: 200 });
      throw new Error(`unexpected Home Centre URL ${url}`);
    };
    const saved: IngestCursor[] = [];
    const ctx = context(fetchImpl, { category: "cat-a", page: 2 }, async (cursor) => {
      saved.push(cursor);
    });
    const items = await collect(homeCentreSource, ctx);

    // Cat-A page 1 was already stored; page 2 is empty, so the walk moves on to
    // Cat-B instead of re-reading the category from the top.
    expect(calls.some((url) => url.includes("/c/cat-a") && !url.includes("p=2"))).toBe(false);
    expect(calls.some((url) => url.includes("/c/cat-a?p=2"))).toBe(true);
    expect(calls.some((url) => url.includes("/c/cat-b"))).toBe(true);
    expect(items.length).toBeGreaterThan(0);
  });
});

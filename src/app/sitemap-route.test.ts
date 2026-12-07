import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

const mocks = vi.hoisted(() => ({ catalogDb: vi.fn() }));

vi.mock("@/lib/catalog/db", () => ({ catalogDb: mocks.catalogDb }));

const { GET: sitemapIndex } = await import("@/app/sitemap.xml/route");
const { GET: sitemapShard } = await import("@/app/sitemap/[shard]/route");

const ORIGIN = DEFAULT_SITE_ORIGIN;

function fakeDb(options: {
  count?: number;
  rows?: { slug: string; updated_at: Date }[];
  fail?: boolean;
}) {
  return {
    query: async (sql: string) => {
      if (options.fail) throw new Error("database unavailable");
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: options.count ?? 0 }] };
      return { rows: options.rows ?? [] };
    },
    exec: async () => undefined,
    transaction: async <T,>(fn: (db: unknown) => Promise<T>) => fn(null),
    close: async () => undefined,
  };
}

function shardParams(shard: string) {
  return { params: Promise.resolve({ shard }) };
}

async function read(response: Response): Promise<string> {
  return response.text();
}

beforeEach(() => {
  mocks.catalogDb.mockReset();
});

describe("/sitemap.xml — catalog sitemap index", () => {
  it("advertises the pages shard and one products shard per 50,000 products", async () => {
    mocks.catalogDb.mockReturnValue(fakeDb({ count: 94_428 }));
    const response = await sitemapIndex();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/xml");
    const xml = await read(response);
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/pages.xml</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/products-0.xml</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/products-1.xml</loc>`);
    expect(xml).not.toContain(`<loc>${ORIGIN}/sitemap/products-2.xml</loc>`);
  });

  it("degrades to the pages shard when the catalog is unavailable", async () => {
    mocks.catalogDb.mockReturnValue(fakeDb({ fail: true }));
    const xml = await read(await sitemapIndex());
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/pages.xml</loc>`);
    expect(xml).not.toContain("products-");
  });
});

describe("/sitemap/<shard>.xml", () => {
  it("serves the pages shard with the core, category and query URLs", async () => {
    const response = await sitemapShard(new Request("http://x"), shardParams("pages.xml"));
    expect(response.status).toBe(200);
    const xml = await read(response);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
    expect(xml).toContain(`<loc>${ORIGIN}/about</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/c/air-fryers</loc>`);
    expect(xml).toContain(`hreflang="ar" href="${ORIGIN}/ar/c/air-fryers"`);
    expect(xml).toContain(`<loc>${ORIGIN}/results?q=iPhone%2017%20Pro</loc>`);
    expect(xml).not.toContain("/search?q=");
  });

  it("serves a product shard from the catalog with EN/AR alternates", async () => {
    mocks.catalogDb.mockReturnValue(
      fakeDb({
        count: 1,
        rows: [{ slug: "honor-magic-9-pro-512", updated_at: new Date("2026-12-06T09:00:00Z") }],
      }),
    );
    const xml = await read(
      await sitemapShard(new Request("http://x"), shardParams("products-0.xml")),
    );
    expect(xml).toContain(`<loc>${ORIGIN}/product/honor-magic-9-pro-512</loc>`);
    expect(xml).toContain("<lastmod>2026-12-06T09:00:00.000Z</lastmod>");
    expect(xml).toContain(`hreflang="ar" href="${ORIGIN}/ar/product/honor-magic-9-pro-512"`);
    expect(xml).toContain('hreflang="x-default"');
  });

  it("404s an unknown shard name", async () => {
    const response = await sitemapShard(new Request("http://x"), shardParams("nope"));
    expect(response.status).toBe(404);
  });

  it("404s an out-of-range numeric shard instead of serving an empty urlset", async () => {
    mocks.catalogDb.mockReturnValue(fakeDb({ count: 94_770, rows: [] }));
    const response = await sitemapShard(
      new Request("http://x"),
      shardParams("products-2.xml"),
    );
    expect(response.status).toBe(404);
  });

  it("503s a product shard when Postgres is unavailable so the crawler retries", async () => {
    mocks.catalogDb.mockReturnValue(fakeDb({ fail: true }));
    const response = await sitemapShard(
      new Request("http://x"),
      shardParams("products-0.xml"),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("300");
  });
});

describe("sitemap routes render per request", () => {
  it("both handlers opt out of build-time caching so the runtime origin wins", async () => {
    const index = await import("@/app/sitemap.xml/route");
    const shard = await import("@/app/sitemap/[shard]/route");
    expect(index.dynamic).toBe("force-dynamic");
    expect(shard.dynamic).toBe("force-dynamic");
  });
});

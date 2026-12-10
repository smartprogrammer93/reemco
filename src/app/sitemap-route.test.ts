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
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgres://reemco:test@postgres:5432/reemco";
    mocks.catalogDb.mockReturnValue(fakeDb({ count: 94_428 }));
    try {
      const response = await sitemapIndex();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/xml");
    const xml = await read(response);
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/pages.xml</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/products-0.xml</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/products-1.xml</loc>`);
      expect(xml).not.toContain(`<loc>${ORIGIN}/sitemap/products-2.xml</loc>`);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });

  it("degrades to the pages shard when no catalog is configured", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const xml = await read(await sitemapIndex());
      expect(xml).toContain(`<loc>${ORIGIN}/sitemap/pages.xml</loc>`);
      expect(xml).not.toContain("products-");
    } finally {
      if (previous !== undefined) process.env.DATABASE_URL = previous;
    }
  });

  it("503s when a configured catalog is unreachable so the crawler retries", async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgres://reemco:test@postgres:5432/reemco";
    mocks.catalogDb.mockReturnValue(fakeDb({ fail: true }));
    try {
      const response = await sitemapIndex();
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("300");
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });
});

describe("/sitemap/<shard>.xml", () => {
  it("serves the pages shard with the core, category and query URLs", async () => {
    const response = await sitemapShard(new Request("http://x"), shardParams("pages.xml"));
    expect(response.status).toBe(200);
    const xml = await read(response);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
    expect(xml).toContain(`<loc>${ORIGIN}/about</loc>`);
    // Departments plan D5: the canonical browse address is /d/<dept>/<category>;
    // /c/<slug> 301s there, so the sitemap submits only the department path.
    expect(xml).toContain(`<loc>${ORIGIN}/d/electronics</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/d/electronics/air-fryers</loc>`);
    expect(xml).toContain(`hreflang="ar" href="${ORIGIN}/ar/d/electronics/air-fryers"`);
    expect(xml).not.toContain(`<loc>${ORIGIN}/c/air-fryers</loc>`);
    // Only the categories the browse registry serves: the tree seeds every
    // future child now, and an unserved one renders an empty page.
    expect(xml).not.toContain(`<loc>${ORIGIN}/d/electronics/tablets</loc>`);
    // Search result pages are noindex: no /results or /search URL is listed.
    expect(xml).not.toContain("/results?q=");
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

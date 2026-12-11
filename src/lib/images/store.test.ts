/**
 * P1.6 — the image worker stores a real photo once and records its provenance.
 *
 * Runs the real migration and the real SQL against PGlite, with a fake CDN and
 * a temp image volume, so the proof covers the whole job: fetch -> validate ->
 * WebP renditions on disk -> `images` row -> `/img/<sha>-<w>.webp`.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { renditionFileName, renditionUrl } from "@/lib/images/paths";
import {
  claimPendingImages,
  fetchImageBytes,
  clearImageCookieJar,
  HOST_REFUSAL_LIMIT,
  imageFetchUrl,
  imageFetchUrlFor,
  processPendingImages,
  requeueImagesForAliasedHosts,
  requeueStaleImageFailures,
  requeueTransientImageFailures,
} from "@/lib/images/store";
import type { AddressResolver } from "@/lib/images/url";

let db: PgliteDb;
let dir: string;
let retailerId: string;
let productId: string;

const publicResolver: AddressResolver = async () => ["151.101.1.91"];
const privateResolver: AddressResolver = async () => ["10.0.0.5"];

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
  dir = mkdtempSync(path.join(tmpdir(), "reemco-images-"));
});

afterAll(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  clearImageCookieJar();
  await db.exec("truncate retailers, products, images restart identity cascade");
  const retailer = await db.query<{ id: string }>(
    `insert into retailers (slug, name, base_url, source_kind, politeness)
     values ('blink', 'Blink', 'https://blink.com.kw', 'shopify_json', '{}'::jsonb)
     returning id`,
  );
  retailerId = retailer.rows[0].id;
  const product = await db.query<{ id: string }>(
    `insert into products (slug, title_en, status) values ('air-fryer-x', 'Air Fryer X', 'active') returning id`,
  );
  productId = product.rows[0].id;
});

/** A real decodable PNG, so sharp's validation runs for real. */
async function photo(): Promise<Buffer> {
  return sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 200, g: 120, b: 60 } } })
    .png()
    .toBuffer();
}

function response(body: Buffer, type = "image/png", status = 200): Response {
  return new Response(new Uint8Array(body), { status, headers: { "content-type": type } });
}

async function addImage(sourceUrl: string, position = 0): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into images (product_id, retailer_id, source_url, position)
     values ($1, $2, $3, $4) returning id`,
    [productId, retailerId, sourceUrl, position],
  );
  return rows[0].id;
}

describe("P1.6 — fetch once, store WebP, record provenance", () => {
  it("downloads a source photo, writes 160/320/640 WebP renditions and marks the row stored", async () => {
    const imageId = await addImage("https://cdn.shopify.com/s/files/1/2/air-fryer.png?v=7");
    const fetchMock = vi.fn(async () => response(await photo()));

    const result = await processPendingImages(db, {
      batchSize: 5,
      concurrency: 2,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
    });
    expect(result.stored).toBe(1);
    expect(result.failed).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const row = await db.query<{
      status: string;
      sha: string;
      stored_path: string;
      content_type: string;
      width: number;
      height: number;
      renditions: Record<string, number>;
      bytes: number;
      fetched_at: string | null;
      last_error: string | null;
    }>("select status, sha, stored_path, content_type, width, height, renditions, bytes, fetched_at, last_error from images where id = $1", [
      imageId,
    ]);
    const stored = row.rows[0];
    expect(stored.status).toBe("stored");
    expect(stored.sha).toHaveLength(32);
    expect(stored.stored_path).toBe(stored.sha);
    expect(stored.content_type).toBe("image/png");
    expect(stored.width).toBe(200);
    expect(stored.height).toBe(200);
    expect(stored.fetched_at).not.toBeNull();
    expect(stored.last_error).toBeNull();
    // Every rendition exists on disk and its recorded weight is its real size.
    for (const width of [160, 320, 640]) {
      const file = path.join(dir, renditionFileName(stored.sha, width));
      const bytes = readFileSync(file);
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
      expect(stored.renditions[String(width)]).toBe(bytes.byteLength);
    }
    expect(stored.bytes).toBeGreaterThan(0);
    // The public path the card renders.
    expect(renditionUrl(stored.sha, 320)).toBe(`/img/${stored.sha}-320.webp`);
  });

  it("stores the same photo once: identical bytes share one content hash", async () => {
    const first = await addImage("https://cdn.shopify.com/s/files/1/2/same.png");
    await db.query(
      `insert into images (product_id, retailer_id, source_url, position)
       values ($1, $2, 'https://cdn.shopify.com/s/files/1/3/same.png', 0)`,
      [productId, retailerId],
    );
    const bytes = await photo();
    const fetchMock = vi.fn(async () => response(bytes));
    await processPendingImages(db, { batchSize: 5, dir, fetchImpl: fetchMock, resolve: publicResolver });
    const rows = await db.query<{ sha: string }>("select sha from images where status = 'stored'");
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0].sha).toBe(rows.rows[1].sha);
    const stillPending = await db.query<{ count: number }>(
      "select count(*)::int as count from images where id = $1 and status = 'pending'",
      [first],
    );
    expect(stillPending.rows[0].count).toBe(0);
  });

  it("treats a store placeholder as no image, by its content hash", async () => {
    const imageId = await addImage(
      "https://cdn.taw9eel.com/media/catalog/product/cache/2/small_image/220x/placeholder/default/Taw9eel_1.png",
    );
    const placeholder = readFileSync(path.join(__dirname, "fixtures", "taw9eel-placeholder.png"));
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: async () => response(placeholder),
      resolve: publicResolver,
    });
    expect(result.failed).toBe(1);
    expect(result.stored).toBe(0);
    const row = await db.query<{ status: string; last_error: string }>(
      "select status, last_error from images where id = $1",
      [imageId],
    );
    expect(row.rows[0]).toEqual({ status: "failed", last_error: "placeholder" });
    // A placeholder is permanent: the daily retry does not ask for it again.
    await requeueStaleImageFailures(db, { max: 10, minAgeMinutes: 0 });
    const again = await db.query<{ status: string }>("select status from images where id = $1", [imageId]);
    expect(again.rows[0].status).toBe("failed");
  });
});

describe("P1.6 — a store whose image host only answers the browser", () => {
  it("skips the plain fetch when the adapter declares browser-only photos", async () => {
    await addImage("https://v2cdn.boutiqaat.com/media/catalog/product/a/b/photo.png");
    const plain = vi.fn(async () =>
      new Response(new Uint8Array(Buffer.from("<html>Attention Required</html>")), {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
    );
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: plain,
      resolve: publicResolver,
      imageFetch: { blink: "browser" },
      browserFetch: async () => ({ bytes: await photo(), contentType: "image/png" }),
    });
    expect(result.stored).toBe(1);
    expect(plain).not.toHaveBeenCalled();
  });

  it("keeps the plain fetch first for a store that does not declare it", async () => {
    await addImage("https://cdn.shopify.com/s/files/1/2/plain-first.png");
    const fetchMock = vi.fn(async () => response(await photo()));
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
      browserFetch: async () => ({ bytes: await photo(), contentType: "image/png" }),
    });
    expect(result.stored).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("P1.6 — per-store photo concurrency", () => {
  it("runs a store's photos at its declared concurrency, not the host default", async () => {
    for (let index = 0; index < 4; index += 1) {
      await addImage(`https://v2cdn.boutiqaat.com/media/catalog/product/${index}.png`);
    }
    const bytes = await photo();
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchMock = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 250));
      inFlight -= 1;
      return response(bytes);
    });
    const result = await processPendingImages(db, {
      batchSize: 24,
      concurrency: 4,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
      imageConcurrency: { blink: 1 },
    });
    expect(result.stored).toBe(4);
    expect(maxInFlight).toBe(1);
  });

  it("keeps the polite two for a store that declares nothing", async () => {
    for (let index = 0; index < 4; index += 1) {
      await addImage(`https://cdn.shopify.com/s/files/1/2/${index}.png`);
    }
    const bytes = await photo();
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchMock = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 250));
      inFlight -= 1;
      return response(bytes);
    });
    const result = await processPendingImages(db, {
      batchSize: 24,
      concurrency: 4,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
    });
    expect(result.stored).toBe(4);
    expect(maxInFlight).toBe(2);
  });
});

describe("P1.6 — a retailer's image-host move", () => {
  const aliases = { blink: { "media.6thstreet.com": "media.6media.me" } };

  it("fetches the live host while keeping the published source URL as provenance", async () => {
    const published = "https://media.6thstreet.com/media/catalog/product/a/b/photo.png";
    const imageId = await addImage(published);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => response(await photo()));

    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
      imageUrlAliases: aliases,
    });
    expect(result.stored).toBe(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://media.6media.me/media/catalog/product/a/b/photo.png",
    );
    const row = await db.query<{ status: string; source_url: string }>(
      "select status, source_url from images where id = $1",
      [imageId],
    );
    expect(row.rows[0].status).toBe("stored");
    expect(row.rows[0].source_url).toBe(published);
  });

  it("requeues only the failed rows whose host the retailer retired", async () => {
    const retired = await addImage("https://media.6thstreet.com/media/catalog/product/a/b/photo.png");
    const healthy = await addImage("https://cdn.shopify.com/s/files/1/2/photo.png");
    await db.query("update images set status = 'failed', attempts = 3, last_error = 'network'");

    const requeued = await requeueImagesForAliasedHosts(db, aliases);
    expect(requeued).toBe(1);
    const rows = await db.query<{ id: string; status: string; attempts: number }>(
      "select id, status, attempts from images order by id",
    );
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    expect(byId.get(retired)?.status).toBe("pending");
    expect(byId.get(retired)?.attempts).toBe(0);
    expect(byId.get(healthy)?.status).toBe("failed");
  });

  it("leaves a URL alone when its host has no alias", () => {
    expect(imageFetchUrl("https://cdn.shopify.com/a.png", aliases.blink)).toBe(
      "https://cdn.shopify.com/a.png",
    );
  });

  it("applies the adapter's own image move before the host alias", () => {
    const fetched = imageFetchUrlFor(
      "https://media.6thstreet.com/media/catalog/product/cache/image/311x348/beff/c/n/cn5675.jpg",
      "aivi",
      {
        imageUrlAliases: { aivi: { "media.6thstreet.com": "media.6media.me" } },
        imageUrlRewrites: {
          aivi: (url) =>
            url.replace(
              "/media/catalog/product/cache/image/311x348/beff/",
              "/media/catalog/product/",
            ),
        },
      },
    );
    expect(fetched).toBe("https://media.6media.me/media/catalog/product/c/n/cn5675.jpg");
  });
});

describe("P1.6 — a broken source fails loudly and is retried a bounded number of times", () => {
  it("records the reason and retries a non-image answer, then marks it failed", async () => {
    const imageId = await addImage("https://cdn.shopify.com/s/files/1/2/blocked.jpg");
    const fetchMock = vi.fn(async () => response(Buffer.from("<html>blocked</html>"), "text/html"));
    const options = { batchSize: 5, dir, fetchImpl: fetchMock, resolve: publicResolver };

    await processPendingImages(db, options);
    const afterFirst = await db.query<{ status: string; last_error: string; attempts: number }>(
      "select status, last_error, attempts from images where id = $1",
      [imageId],
    );
    expect(afterFirst.rows[0].status).toBe("pending");
    expect(afterFirst.rows[0].last_error).toBe("not-an-image");
    expect(afterFirst.rows[0].attempts).toBe(1);

    await processPendingImages(db, options);
    await processPendingImages(db, options);
    const afterThird = await db.query<{ status: string; last_error: string }>(
      "select status, last_error from images where id = $1",
      [imageId],
    );
    expect(afterThird.rows[0].status).toBe("failed");
    expect(afterThird.rows[0].last_error).toBe("not-an-image");
  });

  it("retries a 403 once with the cookie the edge just set", async () => {
    const imageId = await addImage("https://www.ikea.com/kw/en/images/products/sofa_s5.jpg");
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        return new Response(new Uint8Array(Buffer.from("<html>blocked</html>")), {
          status: 403,
          headers: {
            "content-type": "text/html",
            "set-cookie": "__cf_bm=abc123; Path=/; HttpOnly; Secure",
          },
        });
      }
      expect((init?.headers as Record<string, string>).cookie).toContain("__cf_bm=abc123");
      return response(await photo());
    });
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
    });
    expect(result.stored).toBe(1);
    const row = await db.query<{ status: string }>("select status from images where id = $1", [imageId]);
    expect(row.rows[0].status).toBe("stored");
  });

  it("sends the retailer's page as the image Referer", async () => {
    await addImage("https://www.ikea.com/kw/en/images/products/sofa_s5.jpg");
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).referer).toBe("https://www.ikea.com/kw/en");
      return response(await photo());
    });
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
      imageReferers: { blink: "https://www.ikea.com/kw/en" },
    });
    expect(result.stored).toBe(1);
  });

  it("sends a solved clearance cookie for the image host", async () => {
    await addImage("https://www.ikea.com/kw/en/images/products/sofa_s5.jpg");
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).cookie).toContain("cf_clearance=abc");
      return response(await photo());
    });
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
      cookies: { "blink|direct|www.ikea.com": "cf_clearance=abc" },
    });
    expect(result.stored).toBe(1);
  });

  it("falls back to a browser fetch when the edge refuses every header", async () => {
    await addImage("https://images.example.com/browser.jpg");
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      resolve: publicResolver,
      fetchImpl: async () =>
        new Response("<html>Attention Required</html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        }),
      browserFetch: async () => ({ bytes: await photo(), contentType: "image/png" }),
    });
    expect(result.stored).toBe(1);
  });

  it("falls back to a browser fetch when the host cannot be reached at all", async () => {
    await addImage("https://acekuwait.com/products/1592138.jpg");
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      resolve: publicResolver,
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
      browserFetch: async () => ({ bytes: await photo(), contentType: "image/png" }),
    });
    expect(result.stored).toBe(1);
  });

  it("frees a row whose photo fetch never settles", async () => {
    await addImage("https://images.example.com/stalled.jpg");
    const started = Date.now();
    const result = await processPendingImages(db, {
      batchSize: 1,
      dir,
      resolve: publicResolver,
      // A proxy that accepts the connection and never answers: the fetch
      // promise stays pending forever unless the row has a deadline.
      fetchImpl: () => new Promise<Response>(() => {}),
      rowTimeoutMs: 50,
    });
    expect(result.retry).toBe(1);
    expect(Date.now() - started).toBeLessThan(5_000);
    const row = await db.query<{ status: string; last_error: string | null }>(
      "select status, last_error from images",
    );
    // The slot was freed and the row is claimable again, not stuck in flight.
    expect(row.rows[0]?.status).toBe("pending");
    expect(row.rows[0]?.last_error).toBe("timeout");
  });

  it("tells the browser which retailer the photo belongs to", async () => {
    await addImage("https://images.example.com/brand.jpg");
    const seen: Array<{ retailer?: string; egress?: string }> = [];
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      resolve: publicResolver,
      fetchImpl: async () =>
        new Response("<html>Attention Required</html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        }),
      browserFetch: async (_url, retailer, egress) => {
        seen.push({ retailer, egress });
        return { bytes: await photo(), contentType: "image/png" };
      },
    });
    expect(result.stored).toBe(1);
    expect(seen[0]?.retailer).toBe("blink");
    expect(seen[0]?.egress).toBeUndefined();
  });

  it("retries a 403 once with the plain JPEG accept the origin serves", async () => {
    await addImage("https://images.example.org/sofa.jpg");
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      const headers = init?.headers as Record<string, string>;
      if (calls === 1) {
        expect(headers.accept).toContain("image/avif");
        return new Response(new Uint8Array(Buffer.from("<html>blocked</html>")), {
          status: 403,
          headers: { "content-type": "text/html" },
        });
      }
      expect(headers.accept).toBe("image/jpeg,image/*;q=0.8");
      return response(await photo());
    });
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
    });
    expect(result.stored).toBe(1);
  });

  it("records the edge's refusal text next to the status", async () => {
    const imageId = await addImage("https://images.example.net/blocked.jpg");
    const body = "<html><body><h1>Attention Required! | Cloudflare</h1></body></html>";
    await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: async () =>
        new Response(body, { status: 403, headers: { "content-type": "text/html" } }),
      resolve: publicResolver,
    });
    const row = await db.query<{ last_error: string }>(
      "select last_error from images where id = $1",
      [imageId],
    );
    expect(row.rows[0].last_error).toBe("http-403|Attention Required! | Cloudflare");
  });

  it("stores a real photo whose CDN labels it application/octet-stream", async () => {
    const imageId = await addImage("https://media.6media.me/media/catalog/product/octet.png");
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: async () => response(await photo(), "application/octet-stream"),
      resolve: publicResolver,
    });
    expect(result.stored).toBe(1);
    const row = await db.query<{ status: string; content_type: string }>(
      "select status, content_type from images where id = $1",
      [imageId],
    );
    expect(row.rows[0].status).toBe("stored");
    expect(row.rows[0].content_type).toBe("image/png");
  });

  it("refuses a source whose hostname resolves to a private address without fetching it", async () => {
    const imageId = await addImage("https://images.example.com/photo.png");
    const fetchMock = vi.fn();
    await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: privateResolver,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    const row = await db.query<{ status: string; last_error: string }>(
      "select status, last_error from images where id = $1",
      [imageId],
    );
    expect(row.rows[0].status).toBe("pending");
    expect(row.rows[0].last_error).toBe("private-address");
  });

  it("re-validates a redirect hop and refuses one that lands on a private address", async () => {
    const imageId = await addImage("https://cdn.shopify.com/s/files/1/2/redirect.png");
    const fetchMock = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: "https://10.0.0.9/photo.png" } }),
    );
    await processPendingImages(db, { batchSize: 5, dir, fetchImpl: fetchMock, resolve: publicResolver });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const row = await db.query<{ status: string; last_error: string }>(
      "select status, last_error from images where id = $1",
      [imageId],
    );
    expect(row.rows[0].status).toBe("pending");
    expect(row.rows[0].last_error).toBe("not-a-public-https-url");
  });

  it("follows a redirect that points at http:// over https (Eureka answers 302 to a blob host)", async () => {
    await addImage("https://cdnimage.eureka.com.kw/productimages/largeimages/photo.jpg?v=1");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "http://media.example.com/photo.jpg" } }),
      )
      .mockResolvedValueOnce(response(await photo()));
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
    });
    expect(result.stored).toBe(1);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0][0]).toContain("cdnimage.eureka.com.kw");
    // The hop is dialled over TLS even though the source said http://.
    expect(calls[1][0]).toBe("https://media.example.com/photo.jpg");
  });

  it("a too-small spacer pixel is not stored as a product photo", async () => {
    const imageId = await addImage("https://cdn.shopify.com/s/files/1/2/pixel.png");
    const pixel = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: async () => response(pixel),
      resolve: publicResolver,
    });
    const row = await db.query<{ status: string; last_error: string }>(
      "select status, last_error from images where id = $1",
      [imageId],
    );
    expect(row.rows[0].status).toBe("pending");
    expect(row.rows[0].last_error).toBe("too-small");
  });
});

describe("P1.6 — a transient upstream failure gets another try, a structural one does not", () => {
  it("re-queues a 502/timeout failure and leaves a 404 and a non-image body failed", async () => {
    const transient = await addImage("https://cdn.shopify.com/s/files/1/2/flaky.jpg");
    const missing = await addImage("https://cdn.shopify.com/s/files/1/2/missing.jpg");
    const html = await addImage("https://cdn.shopify.com/s/files/1/2/html.jpg");
    await db.query(
      `update images set status = 'failed', attempts = 3, last_error = $2 where id = $1`,
      [transient, "http-502"],
    );
    await db.query(
      `update images set status = 'failed', attempts = 3, last_error = $2 where id = $1`,
      [missing, "http-404"],
    );
    await db.query(
      `update images set status = 'failed', attempts = 3, last_error = $2 where id = $1`,
      [html, "not-an-image"],
    );

    const requeued = await requeueTransientImageFailures(db, { minAgeMinutes: 0 });
    expect(requeued).toBe(1);
    const rows = await db.query<{ id: string; status: string; attempts: number }>(
      "select id, status, attempts from images order by id",
    );
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    expect(byId.get(transient)?.status).toBe("pending");
    expect(byId.get(transient)?.attempts).toBe(0);
    expect(byId.get(missing)?.status).toBe("failed");
    expect(byId.get(html)?.status).toBe("failed");

    // And the retried row is stored once the source recovers.
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: async () => response(await photo()),
      resolve: publicResolver,
    });
    expect(result.stored).toBe(1);
  });

  it("re-queues a blocked failure after a day, but leaves permanent errors failed", async () => {
    const blocked = await addImage("https://cdn.shopify.com/s/files/1/2/blocked.jpg");
    const missing = await addImage("https://cdn.shopify.com/s/files/1/2/missing.jpg");
    const notImage = await addImage("https://cdn.shopify.com/s/files/1/2/not-image.jpg");
    const recent = await addImage("https://cdn.shopify.com/s/files/1/2/just-failed.jpg");
    await db.query(
      `update images set status = 'failed', attempts = 3, last_error = 'http-403',
              requeued_at = now() - interval '2 days' where id = $1`,
      [blocked],
    );
    await db.query(
      `update images set status = 'failed', attempts = 3, last_error = 'http-404',
              requeued_at = now() - interval '2 days' where id = $1`,
      [missing],
    );
    await db.query(
      `update images set status = 'failed', attempts = 3, last_error = 'not-an-image',
              requeued_at = now() - interval '2 days' where id = $1`,
      [notImage],
    );
    await db.query(
      `update images set status = 'failed', attempts = 3, last_error = 'http-403',
              requeued_at = now() where id = $1`,
      [recent],
    );

    const requeued = await requeueStaleImageFailures(db, { minAgeMinutes: 60 * 24 });
    expect(requeued).toBe(1);
    const rows = await db.query<{ id: string; status: string; attempts: number }>(
      "select id, status, attempts from images order by id",
    );
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    expect(byId.get(blocked)?.status).toBe("pending");
    expect(byId.get(blocked)?.attempts).toBe(0);
    expect(byId.get(missing)?.status).toBe("failed");
    expect(byId.get(notImage)?.status).toBe("failed");
    expect(byId.get(recent)?.status).toBe("failed");

    // The backfilled row stores once the source answers again.
    const result = await processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: async () => response(await photo()),
      resolve: publicResolver,
    });
    expect(result.stored).toBe(1);
  });

  it("stops a refusing host's batch after a handful of 403s and parks the rest", async () => {
    for (let index = 0; index < 12; index += 1) {
      // Two card rows and ten gallery extras: one retailer's card quota is 2.
      await addImage(`https://www.ikea.com/kw/en/images/products/sofa_${index}_s5.jpg`, index < 2 ? 0 : 1);
    }
    const calls: string[] = [];
    const result = await processPendingImages(db, {
      batchSize: 12,
      concurrency: 1,
      dir,
      resolve: publicResolver,
      fetchImpl: async (url) => {
        calls.push(url);
        return new Response("<html>Attention Required</html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        });
      },
    });

    // Every refused row costs the plain fetch plus the plain-accept retry; the
    // breaker stops the batch after a few refusals instead of paying that for
    // all twelve rows and again on the next batch.
    expect(result.blocked).toBe(12);
    expect(calls.length).toBe(HOST_REFUSAL_LIMIT * 2);
    const rows = await db.query<{ status: string; last_error: string }>(
      "select status, last_error from images",
    );
    expect(rows.rows.every((row) => row.status === "failed")).toBe(true);
    expect(rows.rows.some((row) => row.last_error === "host-blocked")).toBe(true);
  });
});

describe("P1.6 — the claim is a lease, so a row is never downloaded twice at once", () => {
  it("a claimed row is not handed to a second claim until the lease expires", async () => {
    await addImage("https://cdn.shopify.com/s/files/1/2/lease.png");
    const first = await claimPendingImages(db, 10);
    expect(first).toHaveLength(1);
    expect(first[0].attempts).toBe(1);
    const second = await claimPendingImages(db, 10);
    expect(second).toHaveLength(0);
  });

  it("a row that already spent an attempt goes behind a row that has not", async () => {
    const retried = await addImage("https://www.alphastore.com.kw/wp-content/uploads/2019/08/a.jpg");
    await db.query("update images set attempts = 1 where id = $1", [retried]);
    const fresh = await addImage("https://www.ikea.com/kw/en/images/products/b_s5.jpg");
    const claimed = await claimPendingImages(db, 1);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].id).toBe(fresh);
    // The retried row is still pending, not lost.
    const row = await db.query<{ status: string }>("select status from images where id = $1", [retried]);
    expect(row.rows[0].status).toBe("pending");
  });

  it("the card image (position 0) is claimed before a gallery extra", async () => {
    // The gallery extra is inserted first, so created_at alone would pick it.
    const gallery = await db.query<{ id: string }>(
      `insert into images (product_id, retailer_id, source_url, position)
       values ($1, $2, 'https://cdn.shopify.com/s/files/1/2/gallery.png', 2) returning id`,
      [productId, retailerId],
    );
    const card = await addImage("https://cdn.shopify.com/s/files/1/2/card.png");
    const claimed = await claimPendingImages(db, 1);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].id).toBe(card);
    expect(claimed[0].position).toBe(0);
    const row = await db.query<{ status: string }>("select status from images where id = $1", [gallery.rows[0].id]);
    expect(row.rows[0].status).toBe("pending");
  });

  it("draws card images from more than one retailer in a batch", async () => {
    const second = await db.query<{ id: string }>(
      `insert into retailers (slug, name, base_url, source_kind, politeness)
       values ('ikea-kw', 'IKEA Kuwait', 'https://www.ikea.com/kw/en', 'search_api', '{}'::jsonb)
       returning id`,
    );
    await addImage("https://cdn.shopify.com/s/files/1/2/one.png");
    await db.query(
      `insert into images (product_id, retailer_id, source_url, position)
       values ($1, $2, 'https://www.ikea.com/kw/en/images/products/two_s5.jpg', 0)`,
      [productId, second.rows[0].id],
    );
    const claimed = await claimPendingImages(db, 2);
    expect(claimed).toHaveLength(2);
    expect(new Set(claimed.map((row) => row.retailer_id)).size).toBe(2);
    expect(claimed.every((row) => row.position === 0)).toBe(true);
  });
});

describe("P1.6 — an image cookie never crosses stores or egresses", () => {
  it("keeps one store's cookie out of another store's request on the same host", async () => {
    const sent: Array<string | undefined> = [];
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      sent.push((init?.headers as Record<string, string> | undefined)?.cookie);
      return new Response(new Uint8Array(await photo()), {
        status: 200,
        headers: { "content-type": "image/png", "set-cookie": "__cf_bm=blink-only; Path=/" },
      });
    };
    const options = { fetchImpl, resolve: publicResolver } as const;

    await fetchImageBytes("https://cdn.shopify.com/files/1/a.png", { ...options, retailer: "blink" });
    await fetchImageBytes("https://cdn.shopify.com/files/1/b.png", { ...options, retailer: "wibi" });
    await fetchImageBytes("https://cdn.shopify.com/files/1/c.png", { ...options, retailer: "blink" });

    expect(sent[0]).toBeUndefined();
    // wibi shares cdn.shopify.com with blink but must not replay blink's cookie.
    expect(sent[1]).toBeUndefined();
    expect(sent[2]).toContain("__cf_bm=blink-only");
  });
});

describe("P1.6 — a deploy restart stops the image queue at once", () => {
  it("returns on abort instead of waiting out the row's 90 s fetch budget", async () => {
    const imageId = await addImage("https://cdn.shopify.com/s/files/1/2/abort.png");
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return response(await photo());
    });
    const started = Date.now();
    const running = processPendingImages(db, {
      batchSize: 5,
      dir,
      fetchImpl: fetchMock,
      resolve: publicResolver,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    const result = await running;
    expect(Date.now() - started).toBeLessThan(2_000);
    const row = await db.query<{ status: string; last_error: string | null }>(
      "select status, last_error from images where id = $1",
      [imageId],
    );
    // The row goes back to the queue so the next process claims it.
    expect(row.rows[0].status).toBe("pending");
    expect(row.rows[0].last_error).toBe("stopped");
    expect(result.retry).toBeGreaterThanOrEqual(1);
  });
});

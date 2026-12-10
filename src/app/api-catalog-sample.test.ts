/**
 * The judged sample answers from a random id window, not a whole-catalog sort.
 *
 * The route ran `order by random()` over a per-product aggregate of every
 * offer: 3.3 s for one anonymous call, and anyone could call it. The draw now
 * takes a random uuid anchor and the next ids in key order (wrapped around),
 * filters that window against the precomputed `product_stats`, and aggregates
 * prices only for the window. These tests pin the shape of both paths.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("@/lib/catalog/db", () => ({ catalogDb: () => ({ query: mocks.query }) }));

import { GET } from "@/app/api/catalog/sample/route";

beforeEach(() => {
  process.env.DATABASE_URL = "postgres://test/test";
  mocks.query.mockReset();
  mocks.query.mockResolvedValue({ rows: [{ id: "00000000-0000-4000-8000-000000000000" }] });
});

function req(qs = ""): Request {
  return new Request(`https://reemco.test/api/catalog/sample${qs}`);
}

describe("catalog sample", () => {
  it("draws a random id window and filters it against product_stats", async () => {
    const res = await GET(req("?limit=5"));
    expect(res.status).toBe(200);
    const [sql] = mocks.query.mock.calls[0];
    expect(sql).toContain("gen_random_uuid");
    expect(sql).toContain("product_stats");
    expect(sql).toContain("candidate");
    // The window is bounded; the draw never aggregates the whole offer table.
    expect(sql).toContain("and o.product_id in (select id from candidate)");
  });

  it("caps limit at the documented default", async () => {
    await GET(req("?limit=999"));
    // Out-of-range falls back to the documented default, never unbounded.
    expect(mocks.query.mock.calls[0][1][0]).toBe(100);
  });

  it("reads the ids path through any($1::uuid[]) instead of sampling", async () => {
    mocks.query.mockReset();
    mocks.query.mockResolvedValue({ rows: [] });
    const id = "11111111-1111-4111-8111-111111111111";
    const res = await GET(req(`?ids=${id}`));
    expect(res.status).toBe(200);
    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).toContain("p.id = any($1::uuid[])");
    expect(sql).not.toContain("gen_random_uuid");
    expect(params[0]).toEqual([id]);
  });

  it("answers 503 without a catalog and keeps the response uncached", async () => {
    delete process.env.DATABASE_URL;
    const res = await GET(req());
    expect(res.status).toBe(503);

    process.env.DATABASE_URL = "postgres://test/test";
    const ok = await GET(req());
    expect(ok.headers.get("cache-control")).toBe("no-store");
  });
});

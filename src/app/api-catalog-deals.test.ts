/**
 * REEA-1897 — the public deals API's inputs are validated before they reach
 * the shelf key.
 *
 * `limit`, `min_drop_pct` and a free-text `category` were passed straight into
 * the in-process deals shelf key, so every `?category=zzz-18658` minted a
 * permanent entry and paid a cold 4–6 s scan. The route now rejects numeric
 * values outside the page's own keys and resolves the category against the
 * catalog tree (unknown text is All, never a guessed scope).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ readDeals: vi.fn() }));

vi.mock("@/lib/catalog/db", () => ({ catalogDb: () => ({}) }));
vi.mock("@/lib/catalog/deals-read", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/catalog/deals-read")>();
  return { ...actual, readDeals: mocks.readDeals };
});

import { GET } from "@/app/api/catalog/deals/route";

beforeEach(() => {
  process.env.DATABASE_URL = "postgres://test/test";
  mocks.readDeals.mockReset();
  mocks.readDeals.mockResolvedValue({
    total: 0,
    drops: [],
    generatedAt: new Date().toISOString(),
    catalogUpdatedAt: null,
  });
});

function req(qs = ""): Request {
  return new Request(`https://reemco.test/api/catalog/deals${qs}`);
}

describe("deals API input validation", () => {
  it("rejects a limit outside 1-100 and a non-integer limit", async () => {
    for (const qs of ["?limit=0", "?limit=101", "?limit=abc", "?limit=2.5"]) {
      const res = await GET(req(qs));
      expect(res.status, qs).toBe(400);
    }
    expect(mocks.readDeals).not.toHaveBeenCalled();
  });

  it("rejects a min_drop_pct outside 0-100", async () => {
    for (const qs of ["?min_drop_pct=-1", "?min_drop_pct=200"]) {
      const res = await GET(req(qs));
      expect(res.status, qs).toBe(400);
    }
    expect(mocks.readDeals).not.toHaveBeenCalled();
  });

  it("resolves the category against the tree: unknown text is All, not a new shelf key", async () => {
    const unknown = await GET(req("?category=zzz-18658"));
    expect(unknown.status).toBe(200);
    expect(mocks.readDeals).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ categorySlug: null }),
    );

    const known = await GET(req("?category=Phones"));
    expect(known.status).toBe(200);
    expect(mocks.readDeals).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ categorySlug: "phones" }),
    );
  });

  it("passes the page's own numeric keys through", async () => {
    const res = await GET(req("?limit=100&min_drop_pct=0"));
    expect(res.status).toBe(200);
    expect(mocks.readDeals).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ limit: 100, minDropPercent: 0 }),
    );
  });
});

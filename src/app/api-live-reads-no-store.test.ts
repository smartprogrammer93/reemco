/**
 * REEA-1547 — every live read must be explicitly uncacheable.
 *
 * The served head answered `GET /api/health` with NO `cache-control` at all.
 * A browser or a future CDN could replay it. This pins `cache-control:
 * no-store` on both the healthy 200 and the 503 failure verdict.
 * (`/api/results-followup` was retired in REEA-1897.)
 *
 * The handler is exercised as a plain Request handler (the REEA-782 style); the
 * public health route answers from module state, so there is no collaborator to
 * mock and the header contract is the only thing under test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

process.env.REEMCO_COMMIT = "1547nostore";

const { GET: healthGet } = await import("@/app/api/health/route");

function healthReq(query = ""): NextRequest {
  return new Request(`http://health.test/api/health${query}`) as unknown as NextRequest;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("REEA-1547 /api/health is explicitly uncacheable", () => {
  it("a live 200 verdict carries cache-control: no-store", async () => {
    const res = await healthGet(healthReq());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a live 503 verdict carries cache-control: no-store too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await healthGet(healthReq("?fault=1"));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

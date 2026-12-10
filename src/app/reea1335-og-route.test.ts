/**
 * REEA-1335 AC-5/AC-8 — the `/api/og` route always answers 200 image/png at
 * the 1200x630 geometry, and malformed parameters degrade to the honest
 * pending card instead of a 500.
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/og/route";
import { OG_CARD_HEIGHT, OG_CARD_MAX_BYTES, OG_CARD_WIDTH } from "@/lib/og-image";

const BASE = "https://ns539626.ip-144-217-72.net";

function req(query: string): NextRequest {
  return new NextRequest(`${BASE}/api/og?${query}`);
}

async function call(query: string) {
  const res = await GET(req(query));
  const buffer = Buffer.from(await res.arrayBuffer());
  return { res, buffer };
}

describe("GET /api/og", () => {
  it("serves a 1200x630 PNG with a bounded public cache window", async () => {
    const { res, buffer } = await call(
      "lang=en&s=product&name=Apple%20iPhone%2017%20Pro%20256Gb&price=314.9&min=314.9&max=331.9&n=5&age=4",
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    expect(res.headers.get("cache-control")).toContain("public");
    expect([...buffer.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(buffer.readUInt32BE(16)).toBe(OG_CARD_WIDTH);
    expect(buffer.readUInt32BE(20)).toBe(OG_CARD_HEIGHT);
    expect(buffer.length).toBeLessThanOrEqual(OG_CARD_MAX_BYTES);
    expect(res.headers.get("x-og-card")).toContain("en:product:314.9:5");
  });

  it("renders the AR variant from the same route", async () => {
    const { res, buffer } = await call(
      `lang=ar&s=product&name=${encodeURIComponent("آيفون 17 برو 256 جيجابايت")}&price=314.9&n=5&age=4`,
    );
    expect(res.status).toBe(200);
    expect(buffer.readUInt32BE(16)).toBe(OG_CARD_WIDTH);
    expect(buffer.readUInt32BE(20)).toBe(OG_CARD_HEIGHT);
  });

  it("renders the branded card for a department, a store and the home page", async () => {
    for (const surface of ["home", "department", "category", "store"]) {
      const { res, buffer } = await call(
        `lang=en&s=${surface}&name=Electronics&line=${encodeURIComponent("2,866 products")}`,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("image/png");
      expect(buffer.readUInt32BE(16)).toBe(OG_CARD_WIDTH);
      expect(buffer.readUInt32BE(20)).toBe(OG_CARD_HEIGHT);
      expect(res.headers.get("x-og-card")).toContain(`en:${surface}:pending:0`);
    }
  });

  it("renders the AR branded card from the same route", async () => {
    const { res, buffer } = await call(
      `lang=ar&s=department&name=${encodeURIComponent("الإلكترونيات")}&line=${encodeURIComponent("2,866 منتجًا")}`,
    );
    expect(res.status).toBe(200);
    expect(buffer.readUInt32BE(16)).toBe(OG_CARD_WIDTH);
  });

  it("degrades malformed input to a pending 200 PNG", async () => {
    const { res, buffer } = await call("lang=xx&s=nope&name=&price=abc&n=999&age=-4");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/png");
    expect(buffer.readUInt32BE(16)).toBe(OG_CARD_WIDTH);
    expect(buffer.readUInt32BE(20)).toBe(OG_CARD_HEIGHT);
  });
});

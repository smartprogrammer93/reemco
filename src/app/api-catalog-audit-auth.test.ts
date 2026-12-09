/**
 * REEA-1897 — the whole-catalog audit endpoint is board-only.
 *
 * The frontend review measured it at 17.5 s / 260 KB with no login, so an
 * anonymous caller could keep whole-catalog `order by random()` queries in
 * flight on the Postgres that serves shoppers. It now answers the same Basic
 * challenge as `/admin/*` BEFORE any catalog work.
 */
import { beforeEach, describe, expect, it } from "vitest";

const USER = "reemco";
const PASSWORD = "test-board-password";

beforeEach(() => {
  process.env.ADMIN_USER = USER;
  process.env.ADMIN_PASSWORD = PASSWORD;
  // The auth gate must run before the DB check; no database is needed here.
  process.env.DATABASE_URL = "";
});

import { GET } from "@/app/api/catalog/audit/route";

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

describe("catalog audit is behind the board credential", () => {
  it("refuses an anonymous request with 401 and a Basic challenge", async () => {
    const res = await GET(new Request("https://reemco.test/api/catalog/audit"));
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("Basic");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(((await res.json()) as { ok: boolean }).ok).toBe(false);
  });

  it("refuses a wrong password", async () => {
    const res = await GET(
      new Request("https://reemco.test/api/catalog/audit", {
        headers: { authorization: basic(USER, "not-the-password") },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("lets the board credential through to the catalog work", async () => {
    const res = await GET(
      new Request("https://reemco.test/api/catalog/audit", {
        headers: { authorization: basic(USER, PASSWORD) },
      }),
    );
    // Past auth with no DATABASE_URL configured, the route answers 503.
    expect(res.status).toBe(503);
  });
});

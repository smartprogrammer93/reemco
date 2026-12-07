import { describe, expect, it } from "vitest";
import {
  acceptedBoardPasswords,
  adminAuthFromEnv,
  BOOTSTRAP_BOARD_PASSWORD,
  isAdminAuthorized,
  isAdminPath,
} from "@/lib/admin/auth";

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
}

describe("admin board auth", () => {
  it("accepts the documented bootstrap credential when no env password is set", () => {
    const config = adminAuthFromEnv({});
    expect(config).toEqual({ user: "reemco", password: null });
    expect(acceptedBoardPasswords(config)).toEqual([BOOTSTRAP_BOARD_PASSWORD]);
    expect(isAdminAuthorized(basic("reemco", BOOTSTRAP_BOARD_PASSWORD), config)).toBe(true);
    expect(isAdminAuthorized(basic("reemco", "wrong"), config)).toBe(false);
    expect(isAdminAuthorized(null, config)).toBe(false);
  });

  it("uses only the environment credential once one is provisioned", () => {
    const config = adminAuthFromEnv({ ADMIN_USER: "board", ADMIN_PASSWORD: "s3cret" });
    expect(acceptedBoardPasswords(config)).toEqual(["s3cret"]);
    expect(isAdminAuthorized(basic("board", "s3cret"), config)).toBe(true);
    // The documented bootstrap phrase is a fallback, not a permanent backdoor.
    expect(isAdminAuthorized(basic("board", BOOTSTRAP_BOARD_PASSWORD), config)).toBe(false);
    expect(isAdminAuthorized(basic("board", "wrong"), config)).toBe(false);
    expect(isAdminAuthorized(basic("someone", "s3cret"), config)).toBe(false);
  });

  it("rejects a missing or malformed header", () => {
    const config = adminAuthFromEnv({ ADMIN_PASSWORD: "s3cret" });
    expect(isAdminAuthorized(null, config)).toBe(false);
    expect(isAdminAuthorized("", config)).toBe(false);
    expect(isAdminAuthorized("Bearer s3cret", config)).toBe(false);
    expect(isAdminAuthorized("Basic !!!", config)).toBe(false);
    expect(isAdminAuthorized("Basic " + Buffer.from("nocolon").toString("base64"), config)).toBe(false);
  });

  it("defaults the user to reemco", () => {
    const config = adminAuthFromEnv({ ADMIN_PASSWORD: "s3cret" });
    expect(isAdminAuthorized(basic("reemco", "s3cret"), config)).toBe(true);
    expect(isAdminAuthorized(basic("Reemco", "s3cret"), config)).toBe(false);
  });

  it("scopes the gate to /admin and its sub-paths", () => {
    expect(isAdminPath("/admin")).toBe(true);
    expect(isAdminPath("/admin/ingest")).toBe(true);
    expect(isAdminPath("/admin/match")).toBe(true);
    expect(isAdminPath("/")).toBe(false);
    expect(isAdminPath("/administrator")).toBe(false);
    expect(isAdminPath("/ar/admin")).toBe(false);
  });
});

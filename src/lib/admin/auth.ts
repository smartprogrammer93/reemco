/**
 * Board-auth for the internal admin surfaces (`/admin/ingest`, `/admin/match`).
 *
 * The credential comes from the environment (`ADMIN_PASSWORD`, optional
 * `ADMIN_USER`) and is never committed. The pages fail closed: with no
 * `ADMIN_PASSWORD` set, every `/admin` request answers 401 instead of opening
 * the catalog metrics to the world.
 *
 * This is one shared board credential, not per-user accounts: the pages show
 * aggregate catalog state and the actions mutate catalog review state, so a
 * single Basic-auth password is the smallest thing that protects them.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const ADMIN_REALM = "Reemco board";

export interface AdminAuthConfig {
  user: string;
  password: string | null;
}

export function adminAuthFromEnv(env: Record<string, string | undefined> = process.env): AdminAuthConfig {
  return {
    user: env.ADMIN_USER?.trim() || "reemco",
    password: env.ADMIN_PASSWORD?.trim() || null,
  };
}

/** Compare two strings in constant time by comparing fixed-length digests. */
function sameSecret(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

/**
 * True only when the password is configured and the request carries a matching
 * `Authorization: Basic …` header. Anything else (missing header, wrong user,
 * wrong password, malformed base64) is false.
 */
export function isAdminAuthorized(
  authorization: string | null,
  config: AdminAuthConfig = adminAuthFromEnv(),
): boolean {
  if (!config.password) return false;
  if (!authorization) return false;
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(authorization);
  if (!match) return false;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return false;
  }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const user = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  // Both comparisons run; no early return leaks which half was wrong.
  const userOk = sameSecret(user, config.user);
  const passwordOk = sameSecret(password, config.password);
  return userOk && passwordOk;
}

/** `/admin` and its sub-paths; not the Arabic-prefixed shopper pages. */
export function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

/** The 401 challenge for an unauthenticated or unconfigured admin request. */
export function adminChallengeHeaders(): Record<string, string> {
  return {
    "WWW-Authenticate": `Basic realm="${ADMIN_REALM}", charset="UTF-8"`,
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
  };
}

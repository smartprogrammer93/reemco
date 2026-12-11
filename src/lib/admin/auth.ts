/**
 * Board-auth for the internal admin surfaces (`/admin/ingest`, `/admin/match`).
 *
 * The pages show aggregate catalog state and their actions change catalog
 * review state, so one shared board credential protects them — not per-user
 * accounts.
 *
 * One credential is accepted at a time:
 *  - `ADMIN_PASSWORD` (with `ADMIN_USER`, default `reemco`) from the
 *    environment: the rotating credential, set in `/etc/reemco/app.env` on the
 *    box and never committed. deploy.sh generates one on the first deploy.
 *
 * There is no public-repo fallback password: an empty `ADMIN_PASSWORD` fails
 * closed (401), so a known shared phrase can never open the admin pages on a
 * mis-provisioned box.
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
 * The credential that opens the admin surfaces for this deployment. The
 * environment password is the only accepted one; with none, the list is empty
 * and every request fails closed.
 */
export function acceptedBoardPasswords(config: AdminAuthConfig = adminAuthFromEnv()): string[] {
  return config.password ? [config.password] : [];
}

/**
 * True when the request carries a Basic header for the configured user with
 * any accepted board password. Anything else (missing header, wrong user,
 * wrong password, malformed base64) is false.
 */
export function isAdminAuthorized(
  authorization: string | null,
  config: AdminAuthConfig = adminAuthFromEnv(),
): boolean {
  const passwords = acceptedBoardPasswords(config);
  if (passwords.length === 0) return false;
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
  // Every comparison runs; no early return leaks which half was wrong.
  const userOk = sameSecret(user, config.user);
  let passwordOk = false;
  for (const candidate of passwords) {
    if (sameSecret(password, candidate)) passwordOk = true;
  }
  return userOk && passwordOk;
}

/** `/admin` and its sub-paths; callers pass the locale-stripped render path. */
export function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

/** The 401 challenge for an unauthenticated admin request. */
export function adminChallengeHeaders(): Record<string, string> {
  return {
    "WWW-Authenticate": `Basic realm="${ADMIN_REALM}", charset="UTF-8"`,
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
  };
}

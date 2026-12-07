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
 *  - the documented bootstrap credential below, accepted ONLY while no
 *    environment password is set. It keeps the pages reachable when app.env is
 *    rebuilt from the example (ansible recreates the file when absent, which
 *    drops a generated value). Once deploy.sh provisions the rotating
 *    credential, the known shared phrase stops opening the pages.
 *
 * With neither credential available the pages fail closed (401).
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const ADMIN_REALM = "Reemco board";

/** Documented shared board phrase (see infra/app.env.example). */
export const BOOTSTRAP_BOARD_PASSWORD = "reemco-board";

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
 * environment password is authoritative; the documented bootstrap phrase is
 * only a fallback for a box whose app.env has not been provisioned yet, so a
 * known shared phrase never stays valid once a real credential exists.
 */
export function acceptedBoardPasswords(config: AdminAuthConfig = adminAuthFromEnv()): string[] {
  return config.password ? [config.password] : [BOOTSTRAP_BOARD_PASSWORD];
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

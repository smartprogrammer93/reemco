/**
 * REEA-1897 — abuse budgets for the public alert sign-up.
 *
 * `POST /api/alerts` is unauthenticated and sends mail, so two fixed-window
 * counters ride the shared KV (Redis on the box) through
 * `checkRateLimitShared`:
 *  - per caller IP: five sign-ups a minute, so one script cannot hammer the
 *    box and the address budget;
 *  - per address: five confirmation emails a day, so a distributed burst can
 *    still only mail one victim five times.
 * With no KV bound (local dev, tests) the shared limiter degrades to the
 * per-process window in lib/rate-limit.ts, so a lone instance still limits.
 * The address is hashed before it reaches the shared store.
 */
import type { RateLimitOptions, RateLimitResult } from "@/lib/rate-limit";
import { checkRateLimitShared } from "@/lib/rate-limit-kv";

/** Five sign-ups a minute per caller IP. */
export const ALERT_IP_RATE_LIMIT: RateLimitOptions = { limit: 5, windowMs: 60_000 };

/** Five confirmation emails a day per address. */
export const ALERT_ADDRESS_RATE_LIMIT: RateLimitOptions = { limit: 5, windowMs: 24 * 60 * 60 * 1000 };

/**
 * The caller key: Caddy appends the peer address to any client-supplied
 * `X-Forwarded-For`, so the LAST hop is the address our edge observed and the
 * first is spoofable. Mirrors `clientAddressOf` in src/proxy.ts.
 */
export function alertClientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",").map((hop) => hop.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

/** Namespaced bucket keys so alerts cannot share another route's budget. */
export function alertIpKey(ip: string): string {
  return `alerts:ip:${ip}`;
}

/**
 * The budget key for one inbox. `+tag` addressing (a+b@x) and Gmail's
 * dot-insensitivity (a.b@x) reach the same mailbox, so a caller cannot buy
 * extra confirmation emails by varying them. Other providers may treat dots
 * as distinct, so dots are stripped only for Gmail.
 */
export function alertAddressKey(email: string): string {
  const at = email.lastIndexOf("@");
  const local = at > 0 ? email.slice(0, at) : email;
  const domain = at > 0 ? email.slice(at + 1) : "";
  const base = local.split("+")[0];
  const canonical =
    domain === "gmail.com" || domain === "googlemail.com" ? base.replace(/\./g, "") : base;
  return `alerts:email:${canonical}${domain ? `@${domain}` : ""}`;
}

/** The per-IP request gate for one POST. */
export async function checkAlertIp(ip: string, now = Date.now()): Promise<RateLimitResult> {
  return checkRateLimitShared(alertIpKey(ip), now, ALERT_IP_RATE_LIMIT);
}

/** True while the address still has a confirmation-email budget this window. */
export async function allowAlertConfirmEmail(email: string, now = Date.now()): Promise<boolean> {
  const gate = await checkRateLimitShared(alertAddressKey(email), now, ALERT_ADDRESS_RATE_LIMIT);
  return gate.allowed;
}

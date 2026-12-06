/**
 * Capability links for price alerts (plan §5.4).
 *
 * A confirm or unsubscribe link is a bearer capability, so it is signed, not
 * stored: the token is `v1.<base64url(subscription id)>.<hmac>`, derived from
 * `REEMCO_ALERT_TOKEN_SECRET`. Any link can be minted again from the row (the
 * confirm email can be re-sent), the purpose is part of the MAC so a confirm
 * token can never unsubscribe anyone, and rotating the secret invalidates
 * every outstanding link at once.
 *
 * The email is the only identity in the alerts backend; nothing else about the
 * shopper is stored.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type AlertTokenPurpose = "confirm" | "unsubscribe";

const TOKEN_VERSION = "v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** How long a confirmation link works. Re-subscribing mints a fresh one. */
export const CONFIRM_TTL_DAYS = 7;

/** Minimum secret length: a short secret makes the MAC guessable. */
export const MIN_SECRET_LENGTH = 16;

/**
 * The signing secret from the environment, or null when it is missing/short.
 * Null means the alerts backend is not configured on this host: routes answer
 * 503 and the worker skips its alert sweep instead of crashing.
 */
export function alertTokenSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = (env.REEMCO_ALERT_TOKEN_SECRET ?? "").trim();
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

function mac(id: string, purpose: AlertTokenPurpose, secret: string): Buffer {
  return createHmac("sha256", secret).update(`${TOKEN_VERSION}:${purpose}:${id}`).digest();
}

/** Mint the confirm or unsubscribe link token for one subscription. */
export function signAlertToken(id: string, purpose: AlertTokenPurpose, secret: string): string {
  const encoded = Buffer.from(id, "utf8").toString("base64url");
  return `${TOKEN_VERSION}.${encoded}.${mac(id, purpose, secret).toString("base64url")}`;
}

/**
 * Verify a token and return the subscription id, or null when the token is
 * malformed, tampered with, or signed for another purpose.
 */
export function verifyAlertToken(
  token: string | null | undefined,
  purpose: AlertTokenPurpose,
  secret: string,
): string | null {
  if (!token) return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;
  let id: string;
  try {
    id = Buffer.from(parts[1], "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (!UUID.test(id)) return null;
  const presented = Buffer.from(parts[2], "base64url");
  const expected = mac(id, purpose, secret);
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return null;
  return id;
}

/**
 * Normalize and validate a subscription address. Lower-cased so one shopper
 * cannot end up with two rows by typing a capital letter; null when invalid.
 */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  if (!EMAIL.test(email)) return null;
  return email;
}

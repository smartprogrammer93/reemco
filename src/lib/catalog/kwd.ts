/**
 * KWD money helpers for the catalog read APIs.
 *
 * Every catalog amount is a 3-decimal KWD string (`"299.000"`); Postgres stores
 * it as `numeric(12,3)` and returns it as text. Arithmetic runs on integer
 * fils (thousandths of a dinar) so a total is exact and never a float
 * rounding surprise.
 */

const KWD3 = /^\d+(\.\d{1,3})?$/;

/** Parse a 3-decimal KWD amount into integer fils. Throws on a non-amount. */
export function kwd3ToFils(value: string): number {
  const trimmed = value.trim();
  if (!KWD3.test(trimmed)) throw new Error(`not a KWD amount: ${JSON.stringify(value)}`);
  const [whole, fraction = ""] = trimmed.split(".");
  return Number(whole) * 1000 + Number((fraction + "000").slice(0, 3));
}

/** Render integer fils as a 3-decimal KWD string. */
export function filsToKwd3(fils: number): string {
  if (!Number.isInteger(fils) || fils < 0) throw new Error(`not a fil count: ${fils}`);
  const whole = Math.floor(fils / 1000);
  const fraction = String(fils % 1000).padStart(3, "0");
  return `${whole}.${fraction}`;
}

/** Exact KWD addition, 3 decimals. */
export function addKwd3(left: string, right: string): string {
  return filsToKwd3(kwd3ToFils(left) + kwd3ToFils(right));
}

/**
 * Whole-percent drop of `now` against an observed `was` price, or null when
 * there is no drop. Rounded the way the deals badge states it: `1 − now/was`.
 */
export function dropPercentOf(nowKwd: string, wasKwd: string): number | null {
  const now = kwd3ToFils(nowKwd);
  const was = kwd3ToFils(wasKwd);
  if (was <= 0 || now >= was) return null;
  return Math.round((1 - now / was) * 100);
}

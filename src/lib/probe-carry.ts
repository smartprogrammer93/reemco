/**
 * REEA-1714 — carry the URL-borne probe tag through the shopper search flow.
 *
 * The 14-day human probe (REEA-1708) tags a session with `probe=human` on the
 * landing URL. The counted serve is the results page, so the tag has to be on
 * the results URL; otherwise every probe session is recorded as an ordinary
 * shopper serve and the labelled population stays at zero.
 *
 * The tag is deliberately URL-borne (Data Minimization, AC5): this module has
 * no cookie, no localStorage and no sessionStorage. `carriedProbe` reads the
 * value from the current request/URL and `withProbe` appends it to an internal
 * navigation target. A tab opened without the parameter therefore never gains
 * one (AC3), and a fresh tab cannot inherit another tab's tag.
 *
 * The value is not interpreted here — `lib/probe.ts` owns the probe predicate
 * (and REEA-1713 owns the `probe=human` counter label). Carrying the raw token
 * keeps this change independent of that counter change and preserves the
 * documented `probe=human` spelling byte-for-byte (AC1).
 *
 * AC4: these helpers only ever touch navigation hrefs. Canonical/hreflang,
 * JSON-LD and the sitemap are built by their own builders, which never receive
 * the probe value — so the tag cannot create a duplicate-URL class.
 */

/** The reserved query parameter (same spelling as lib/probe.ts). */
export const PROBE_QUERY_PARAM = "probe";

/** A bounded, URL-safe token; the documented labels (`human`, `1`) fit. */
const PROBE_VALUE_MAX_LENGTH = 32;
const PROBE_VALUE_PATTERN = /^[a-z0-9_-]+$/i;

/**
 * Normalize the raw `?probe=` value from a request or `window.location`.
 * Returns null when the parameter is absent, empty or not a simple token, so
 * an untagged visit cannot accidentally submit `probe=`.
 */
export function carriedProbe(
  raw: string | string[] | null | undefined,
): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value == null) return null;
  const trimmed = String(value).trim();
  if (trimmed === "" || trimmed.length > PROBE_VALUE_MAX_LENGTH) return null;
  if (!PROBE_VALUE_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * Append the probe tag to a navigation target when the current visit is
 * tagged. Internal paths (`/results?q=…`, `/product/…`) and absolute
 * `http(s)` retailer links are handled; `mailto:`, `tel:` and bare fragments
 * are returned untouched.
 *
 * The append is string-level (never a URL re-encode) so a retailer URL that
 * carries its own query — or a signed affiliate target — keeps every byte it
 * had. A target that already carries `probe=` is left alone.
 */
export function withProbe(
  href: string,
  probe: string | null | undefined,
): string {
  const tag = carriedProbe(probe ?? null);
  if (!tag || !href) return href;
  if (!/^(?:\/|https?:\/\/)/i.test(href)) return href;

  const hashIndex = href.indexOf("#");
  const hash = hashIndex >= 0 ? href.slice(hashIndex) : "";
  const rest = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const queryIndex = rest.indexOf("?");
  const query = queryIndex >= 0 ? rest.slice(queryIndex + 1) : "";
  const alreadyTagged = query
    .split("&")
    .some((pair) => pair.split("=")[0] === PROBE_QUERY_PARAM);
  if (alreadyTagged) return href;

  const separator = queryIndex >= 0 ? "&" : "?";
  return `${rest}${separator}${PROBE_QUERY_PARAM}=${encodeURIComponent(tag)}${hash}`;
}

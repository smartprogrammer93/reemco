/**
 * Percent-decoding for one URL segment, without the 500.
 *
 * A truncated share link, a chat client that ate the trailing bytes of an
 * Arabic slug, or a crawler's mangled URL can carry an escape that
 * `decodeURIComponent` rejects with a `URIError`. That is a bad request, not a
 * server fault: every caller here answers 400 (or 404) instead of letting the
 * exception become a 500 on a shopper address.
 */
export function decodeSegment(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

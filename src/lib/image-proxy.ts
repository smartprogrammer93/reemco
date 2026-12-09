/**
 * REEA-1128 — retailer image delivery policy.
 *
 * QA reproduced broken results-page thumbnails on the live box: cards whose
 * `image` points at `cdn.shopify.com` intermittently answered HTTP 403 to the
 * BROWSER's own hotlink fetch, which left an empty media frame and a
 * "Failed to load resource: 403" console error (the REEA-1118 guardrail).
 *
 * What the evidence actually shows (probed against the live stamp `eba496c`,
 * `/results?q=headphones`, real Chromium):
 *  - The 403 is NOT a referrer rule. The same URL answers 403 with no
 *    `Referer`, with the site origin as `Referer`, and with a browser UA; it
 *    answers 200 a minute later with the exact same headers. `referrerPolicy`
 *    alone therefore cannot fix it (we still set it — see CardMedia — because
 *    the retailer CDNs should not see our origin, but it is not the cure).
 *  - It is an upstream cold-cache failure in Shopify's imagery service: the
 *    first fetch of a product image (cache MISS) is refused while the origin
 *    copy is being pulled, and the same URL serves 200 once warm. That is why
 *    it looked "intermittent" per page load.
 *  - A server-side fetch of the same URL answers 200 (plain sequential
 *    requests warm the entry), so the shopper's browser does not have to be
 *    the one that eats the cold miss.
 *
 * The fix is therefore to stop pointing the browser at the third-party CDN for
 * the hosts that refuse hotlink fetches: the card renders a SAME-ORIGIN
 * `/api/image?u=…` URL, our box fetches it (retry + in-process cache), and the
 * route always answers 200 — the image when it resolves, a neutral category
 * glyph when it does not — so no browser console error and no broken-image
 * placeholder can reach the shopper. See src/app/api/image/route.ts.
 *
 * Only the hosts with the measured cold-miss behaviour are proxied; every
 * other retailer image keeps its direct URL so this change cannot slow down
 * the CDNs that already answer correctly.
 */

/** Same-origin route that fronts the proxied hosts (see the route handler). */
export const IMAGE_PROXY_ROUTE = "/api/image";

/**
 * Hosts whose browser-side hotlink fetch is unreliable (REEA-1128 evidence).
 * Suffix match so a future store-specific Shopify CDN hostname
 * (`<shop>.cdn.shopify.com`) is covered by the same policy.
 */
const PROXIED_HOST_SUFFIXES = ["cdn.shopify.com", "shopifycdn.com"] as const;

/** The UA our box presents to the CDN. A plain `fetch` default is refused by
 *  some retailer edges; this is the same identity the adapters already use. */
export const IMAGE_PROXY_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

/** True when `src` is an https URL on a host that must be proxied. */
export function shouldProxyImage(src: string | null | undefined): boolean {
  const value = src?.trim();
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return PROXIED_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

/** The only port the proxy dials: TLS on the default port. */
const PROXY_ALLOWED_PORT = "443";

/**
 * The route's allowlist — the primary SSRF control for the public `u`
 * parameter. The proxy may only fetch an https URL on a known store image host
 * (the Wave-1 Shopify CDN in docs/retailers.md) on the default TLS port, so a
 * crafted `u` can never reach an arbitrary host, an internal address or a
 * non-TLS port. `shouldProxyImage` is the renderer's host policy; this is the
 * stricter fetch policy and the one `proxiedImageSrc` builds against, so a
 * proxied URL the route would refuse is never produced.
 */
export function isAllowedImageProxyUrl(raw: string | null | undefined): boolean {
  if (!shouldProxyImage(raw)) return false;
  const url = new URL(raw as string);
  return url.port === "" || url.port === PROXY_ALLOWED_PORT;
}

/**
 * The URL the media frame should actually render: the same-origin proxy for
 * the proxied hosts, the untouched original for every other retailer image.
 * Returns `undefined` for a blank/absent source so the caller can fall back to
 * the category glyph exactly as before.
 */
export function proxiedImageSrc(src: string | null | undefined): string | undefined {
  const value = src?.trim();
  if (!value) return undefined;
  if (!isAllowedImageProxyUrl(value)) return value;
  return `${IMAGE_PROXY_ROUTE}?u=${encodeURIComponent(value)}`;
}

/**
 * True when a media `src` is already the same-origin proxy URL this module
 * built. Call sites use it to choose the retrying <img> (ProxyRetryImage) for
 * proxied sources while every other retailer image keeps next/image exactly as
 * before.
 */
export function isProxiedImageSrc(src: string | null | undefined): boolean {
  return typeof src === "string" && src.startsWith(`${IMAGE_PROXY_ROUTE}?`);
}

/**
 * SSRF guard for the proxy route: only absolute https URLs, only hostnames
 * that resolve on the public internet. `u` is rendered by us, but it is a
 * public query parameter — anyone can make the box fetch a URL, so it must not
 * be able to reach the loopback, the container network or cloud metadata.
 *
 * IP literals are checked directly (loopback, private, CGNAT, link-local,
 * multicast and reserved v4/v6 ranges, including IPv4-mapped v6 forms);
 * hostnames are checked by shape (single label names like
 * `localhost`/`intranet` and `.local`/`.internal` suffixes are refused). A
 * public hostname that resolves to a private address is not re-resolved here —
 * the payload is an image, so shape-level refusal plus the byte cap is the
 * proportionate guard. The ingest-side image worker (lib/images/url.ts) does
 * resolve names and re-validates every redirect hop.
 */
export function isFetchableImageUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;

  if (isIpLiteral(host)) return !isPrivateIp(host);

  if (!host.includes(".")) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.endsWith(".local") || host.endsWith(".internal")) return false;
  return true;
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

function isPrivateIp(host: string): boolean {
  const value = host.toLowerCase();
  if (value.includes(":")) return isPrivateIpv6(value);
  return isPrivateIpv4(value);
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0/24, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const value = host.split("%")[0];
  // IPv4-mapped / IPv4-compatible forms carry the v4 address in the last 32
  // bits, so `::ffff:127.0.0.1` must inherit the v4 verdict.
  const mapped = value.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  if (value === "::" || value === "::1") return true;
  const first = value.split(":").find((group) => group.length > 0) ?? "";
  const head = parseInt(first || "0", 16);
  if (Number.isNaN(head)) return true;
  if ((head & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
  if ((head & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((head & 0xff00) === 0xff00) return true; // multicast ff00::/8
  return false;
}

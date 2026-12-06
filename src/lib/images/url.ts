/**
 * P1.6 — the image worker's outbound guard (Recovery Plan §3.4).
 *
 * The worker downloads URLs a retailer published, and those URLs reach it
 * through an ingester rather than from a shopper, so this is the one place
 * that decides what the box is allowed to fetch:
 *   * https only, never http or a relative path;
 *   * no IP literal inside a private, loopback, link-local, CGNAT, multicast
 *     or reserved range;
 *   * a hostname must RESOLVE to public addresses only — the shape check in
 *     `image-proxy.ts` cannot see a public name that points at 10.0.0.5, and
 *     the worker fetches unattended, so it resolves the name first and fails
 *     closed when the lookup fails.
 *
 * Redirects are re-validated one hop at a time (see store.ts): a public URL
 * that redirects to the container network is refused at the second hop.
 */
import { lookup } from "node:dns/promises";
import { isFetchableImageUrl } from "@/lib/image-proxy";

export type AddressResolver = (hostname: string) => Promise<string[]>;

/** Node's resolver, shaped for injection in tests. */
export const dnsAddressResolver: AddressResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
};

export class ImageUrlError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "ImageUrlError";
    this.reason = reason;
  }
}

/** True when an address must not be fetched from the box. */
export function isPrivateAddress(address: string): boolean {
  const value = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!value) return true;
  if (value.includes(":")) return isPrivateIpv6(value);
  return isPrivateIpv4(value);
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".");
  if (parts.length !== 4) return true;
  const octets = parts.map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0/24, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

function isPrivateIpv6(address: string): boolean {
  const value = address.split("%")[0];
  // IPv4-mapped / IPv4-compatible forms carry the v4 address in the last 32 bits.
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

/**
 * Validate one URL for the image worker. Throws `ImageUrlError` with a short
 * machine-readable reason; the caller stores that reason on the image row so
 * `/admin/ingest` can explain a failed photo instead of showing a blank.
 */
export async function assertPublicImageUrl(
  raw: string,
  resolve: AddressResolver = dnsAddressResolver,
): Promise<URL> {
  // A source that publishes http:// (or redirects to it — Eureka answers 302
  // to http://eurekamediastore.blob.core.windows.net) is fetched over https
  // instead: the guard still only ever dials TLS, and a host without TLS fails
  // loudly rather than silently staying imageless. The scheme is normalised
  // BEFORE validation so an http hop is upgraded rather than refused.
  let candidate: URL;
  try {
    candidate = new URL(raw);
  } catch {
    throw new ImageUrlError("not-a-public-https-url");
  }
  if (candidate.protocol === "http:") {
    candidate = new URL("https:" + candidate.href.slice(candidate.protocol.length));
  }
  const normalized = candidate.toString();
  if (!isFetchableImageUrl(normalized)) {
    throw new ImageUrlError("not-a-public-https-url");
  }
  const url = new URL(normalized);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  // An IP literal was already range-checked by isFetchableImageUrl; only a
  // name needs resolution.
  const isLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
  if (isLiteral) return url;

  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new ImageUrlError("dns-failed");
  }
  if (addresses.length === 0) throw new ImageUrlError("dns-empty");
  if (addresses.some((address) => isPrivateAddress(address))) {
    throw new ImageUrlError("private-address");
  }
  return url;
}

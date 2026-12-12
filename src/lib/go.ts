/**
 * Click-out (`/go/<offer>`) token codec and outbound safety.
 *
 * Recovery Plan §5.4 — every shopper offer CTA navigates through
 * `/go/<offer>`, which logs the click server-side and then 302s to the
 * retailer's product URL. The token is a stateless base64url payload of the
 * merchant label and the retailer URL: no catalog lookup, no KV write on the
 * render path, so it works on the current live-scrape build and on the
 * catalog build that replaces it.
 *
 * Open-redirect safety is a host allowlist, not a signature: a token is
 * accepted only when its URL host is one of that merchant's own domains
 * (below), so `/go/<crafted-token>` can never send a shopper off-site. An
 * offer whose merchant/host is not listed is NOT wrapped; its CTA keeps the
 * retailer URL it has today, so adding a retailer can never break a link.
 *
 * Affiliate preparation (§9): the redirect target passes through
 * `applyAffiliate()`, the ONE place affiliate parameters will be appended at
 * launch. No UI, token or route change will be needed then.
 *
 * Client-safe (used by the offer-link primitive during render): no node
 * imports, `btoa`/`atob`/`TextEncoder` only.
 */

/** One merchant's own storefront domains. Subdomains of a listed domain match. */
const RETAILER_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  Xcite: ["xcite.com"],
  Blink: ["blink.com.kw"],
  Eureka: ["eureka.com.kw"],
  "Sultan Center": ["sultan-center.com"],
  Jarir: ["jarir.com"],
  "Jarir Kuwait": ["jarir.com"],
  "Jarir Bookstore Kuwait": ["jarir.com"],
  "Amazon.eg": ["amazon.eg"],
  "Amazon.eg (ships to KW)": ["amazon.eg"],
  "Quadra Stores": ["quadrastores.com"],
  "Next Store": ["nextstore.com.kw"],
  "Lulu Hypermarket": ["luluhypermarket.com"],
  Lulu: ["luluhypermarket.com"],
  BinSina: ["binsina.ae"],
  "Alghanim Electronics": ["alghanim-store.com"],
  "Aster Pharmacy": ["myaster.com"],
  Nahdi: ["nahdionline.com"],
  Ounass: ["ounass.com"],
  "Danube Home": ["danube.sa"],
  Yousifi: ["best.com.kw", "yousifi.com.kw"],
  "Best Al-Yousifi": ["best.com.kw", "yousifi.com.kw"],
  Nest: ["neststores.com"],
  Switch: ["switch.com.kw"],
  Wibi: ["wibi.com.kw"],
  Astore: ["astorekw.com"],
  Zayoom: ["zayoom.com"],
  "Alpha Store": ["alphastore.com.kw"],
  "ACE Hardware": ["acekuwait.com"],
  "Home Centre": ["homecentre.com"],
  "IKEA Kuwait": ["ikea.com"],
  Taw9eel: ["taw9eel.com"],
  Oscar: ["oscarintkw.com"],
  "Al-Mutawa Pharmacies": ["almutawaph.com.kw"],
  "Yiaco Med Shop": ["yiacomedshop.com"],
  "Boots Kuwait": ["boots.com"],
  "Spirit Pharmacy": ["spirit.com.kw"],
  Pharmazone: ["pharmazone.com"],
  "Metro Pharmacy": ["metropharmacy.net"],
  "Ubuy Kuwait": ["ubuy.com.kw"],
  // AIVI's Kuwait index publishes its product links on the 6thstreet.com storefront.
  AIVI: ["6thstreet.com", "aivi.com"],
  "Bath & Body Works": ["bathandbodyworks.com.kw"],
  "Ooredoo Kuwait": ["ooredoo.com.kw"],
  Chicbom: ["chicbom.com"],
  "noon Kuwait": ["noon.com"],
  "Sephora Kuwait": ["sephora.me"],
  "stc Kuwait": ["stc.com.kw"],
  "Zain Kuwait": ["zain.com"],
  Boutiqaat: ["boutiqaat.com"],
  Bomai: ["bomai.com"],
  "Hobby Center": ["hobbycenter.net"],
  YasO: ["yaso.com"],
  "Talabat Tech Mart": ["talabat.com"],
};

/** Merchant names a click-out can attribute to (the keys above). */
export const KNOWN_RETAILERS: readonly string[] = Object.keys(RETAILER_DOMAINS).sort();

/** A token longer than this is rejected without decoding. */
const MAX_TOKEN_LENGTH = 4096;
/** Same cap as the render-time URL allowlist (lib/safe-url.ts). */
const MAX_URL_LENGTH = 2048;

export interface GoTarget {
  retailer: string;
  url: string;
}

/** Registrable host: lowercase, no trailing dot, no leading `www.`. */
function normalizedHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
}

/** True when `host` is one of the merchant's own domains (or a subdomain). */
export function hostAllowedFor(retailer: string, host: string): boolean {
  const domains = RETAILER_DOMAINS[retailer];
  if (!domains) return false;
  const h = host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
}

/**
 * Validate a retailer URL for click-out. Returns null when the URL is not
 * http(s), carries userinfo, exceeds the cap, has control characters, or its
 * host is not the merchant's own domain. This is the ONE acceptance rule;
 * the token decode and the render path both use it.
 */
export function acceptedRetailerUrl(retailer: string, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const url = raw.trim();
  if (url === "" || url.length > MAX_URL_LENGTH) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  if (!hostAllowedFor(retailer, normalizedHost(parsed))) return null;
  return parsed.toString();
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): string | null {
  const padded = token + "=".repeat((4 - (token.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The `/go/<offer>` href for one offer, or null when the offer is not a known
 * retailer URL (the caller then keeps its existing direct link). Deterministic:
 * the server render and the client hydration build the same token.
 */
export function goHrefForOffer(retailer: string, url: string): string | null {
  const accepted = acceptedRetailerUrl(retailer, url);
  if (accepted === null) return null;
  return `/go/${toBase64Url(JSON.stringify({ r: retailer, u: accepted }))}`;
}

/** Decode and validate a `/go/<offer>` token. Null means "not a known offer". */
export function decodeGoToken(token: string): GoTarget | null {
  if (typeof token !== "string" || token === "" || token.length > MAX_TOKEN_LENGTH) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const json = fromBase64Url(token);
  if (json === null) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(json);
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== "object") return null;
  const { r, u } = payload as { r?: unknown; u?: unknown };
  if (typeof r !== "string" || !RETAILER_DOMAINS[r]) return null;
  const accepted = acceptedRetailerUrl(r, u);
  if (accepted === null) return null;
  return { retailer: r, url: accepted };
}

/**
 * Affiliate hook — the ONE place launch-day affiliate parameters are appended.
 * Empty today (affiliate programmes are deferred, §9): the redirect target is
 * the retailer's own URL byte-for-byte. Adding a retailer's parameters later
 * is one entry here and no UI/token change.
 */
export const AFFILIATE_PARAMS: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

export function applyAffiliate(url: string, retailer: string): string {
  const params = AFFILIATE_PARAMS[retailer];
  if (!params) return url;
  const parsed = new URL(url);
  for (const [key, value] of Object.entries(params)) parsed.searchParams.set(key, value);
  return parsed.toString();
}

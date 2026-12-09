/**
 * stc Kuwait ingester — the operator's own device e-store.
 *
 * The storefront is a React app: its served HTML carries no price and no
 * JSON-LD, but the page calls stc's public JSON gateway. The source therefore
 * solves the edge's clearance once in the hardened browser, keeps the cookie,
 * exchanges it for the gateway's bearer token (`/api/client-cred`), and then
 * reads the structured device grid and each model's detail over cheap plain
 * fetches. Every plain request goes through the worker's `IngestContext.fetch`,
 * so the declared politeness is enforced in one place; the browser is used
 * only for the clearance, not for a page per device.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { HEADLESS_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { BROWSER_HINTS, BROWSER_UA, headlessHtml, isBlockedPage } from "@/lib/retailers/headless";
import { parseStcDetail, parseStcDevices, stcOffer, type StcDevice } from "./parse";

const BASE_URL = "https://www.stc.com.kw";
const GATEWAY = "https://digitalapi-gateway.stc.com.kw";
const ALL_DEVICES = `${GATEWAY}/dig-estoreAllDevices/v1/ESTORWEB?name=all-device&ver=v1`;
const DETAIL = `${GATEWAY}/b2cSC_getProductDetailPage/v5`;
const CLEARANCE_URL = `${BASE_URL}/en/e-store/grid/allproduct`;
const CRED_URL = `${BASE_URL}/api/client-cred`;
const TOKEN_TTL_MS = 10 * 60 * 1000;

const POLITENESS = resolvePoliteness({
  ...HEADLESS_POLITENESS,
  requestsPerMinute: 20,
  minGapMs: 3000,
});

const BROWSER_HEADERS: Record<string, string> = {
  "user-agent": BROWSER_UA,
  accept: "application/json",
  ...BROWSER_HINTS,
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
};

interface Session {
  cookie: string;
  token: string;
  at: number;
}

/** The gateway session this process has earned; cleared on a refusal. */
let session: Session | null = null;

async function earnSession(ctx: IngestContext): Promise<Session> {
  const page = await headlessHtml(CLEARANCE_URL, POLITENESS, { store: "stc-kw" });
  if (isBlockedPage(page.html)) {
    throw new Error(`stc clearance answered HTTP ${page.status}`);
  }
  const cookie = page.cookie ?? "";
  const response = await ctx.fetch(CRED_URL, {
    method: "POST",
    headers: {
      ...BROWSER_HEADERS,
      ...(cookie ? { cookie } : {}),
      referer: CLEARANCE_URL,
    },
  });
  if (!response.ok) throw new Error(`stc client-cred answered HTTP ${response.status}`);
  const payload = (await response.json().catch(() => null)) as { access_token?: string } | null;
  const token = payload?.access_token;
  if (!token) throw new Error("stc client-cred returned no access_token");
  ctx.log("stc-kw: gateway session earned", { cookie: Boolean(cookie), token: true });
  return { cookie, token, at: Date.now() };
}

async function gatewaySession(ctx: IngestContext): Promise<Session> {
  if (session && Date.now() - session.at < TOKEN_TTL_MS) return session;
  session = await earnSession(ctx);
  return session;
}

async function readGateway(ctx: IngestContext, url: string): Promise<Response> {
  let current = await gatewaySession(ctx);
  let response = await ctx.fetch(url, {
    headers: {
      ...BROWSER_HEADERS,
      authorization: `Bearer ${current.token}`,
      ...(current.cookie ? { cookie: current.cookie } : {}),
      referer: CLEARANCE_URL,
    },
  });
  if (response.status === 401 || response.status === 403) {
    session = null;
    current = await gatewaySession(ctx);
    response = await ctx.fetch(url, {
      headers: {
        ...BROWSER_HEADERS,
        authorization: `Bearer ${current.token}`,
        ...(current.cookie ? { cookie: current.cookie } : {}),
        referer: CLEARANCE_URL,
      },
    });
  }
  return response;
}

async function readDevices(ctx: IngestContext): Promise<StcDevice[]> {
  const response = await readGateway(ctx, ALL_DEVICES);
  if (!response.ok) throw new Error(`stc device grid answered HTTP ${response.status}`);
  const devices = parseStcDevices(await response.text(), BASE_URL);
  ctx.log("stc-kw: device grid parsed", { devices: devices.length, priced: devices.filter((d) => d.priceKwd).length });
  return devices;
}

/** Read one model's detail record. */
async function readDetail(ctx: IngestContext, device: StcDevice): Promise<RawProduct[]> {
  const path = new URL(device.sourceUrl).pathname.replace(/^\/product\//, "");
  const response = await readGateway(ctx, `${DETAIL}/${path}`);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`stc detail ${device.externalId} answered HTTP ${response.status}`);
  const detail = parseStcDetail(await response.text(), BASE_URL);
  if (!detail) return [];
  return detail.variants.map((variant) => stcOffer(device, detail, variant, ctx.now()));
}

function variantOf(product: RawProduct): string | undefined {
  return product.attributes?.Storage?.toLowerCase();
}

/** The model slug and category a stored offer URL carries. */
function deviceFromUrl(sourceUrl: string): StcDevice | null {
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return null;
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "product" || parts.length < 3) return null;
  const slug = parts[parts.length - 1];
  return {
    externalId: slug,
    sourceUrl: url.toString(),
    category: parts[1],
    capacity: [],
    imageUrls: [],
    inStock: false,
  };
}

export const stcKuwaitSource: RetailerSource = {
  slug: "stc-kw",
  name: "stc Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  politeness: POLITENESS,
  policy: {
    // The e-store's checkout publishes Apple Pay; KNET and cards are the
    // Kuwait operators' standard channels (see docs/retailers.md).
    paymentMethods: ["knet", "card", "apple_pay"],
    warrantyType: "unknown",
  },
  // The photo host refuses the box's address with Akamai; the worker solves it
  // in the same persistent browser context and replays the cookie.
  needsImageClearance: true,

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const devices = await readDevices(ctx);
    const seen = new Set<string>();
    for (const device of devices) {
      if (!device.priceKwd) continue;
      const offers = await readDetail(ctx, device);
      for (const offer of offers) {
        if (seen.has(offer.externalId)) continue;
        seen.add(offer.externalId);
        if (ctx.hasRecentOffer?.(offer.externalId)) continue;
        yield offer;
      }
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const device = deviceFromUrl(ref.sourceUrl);
    if (!device) return null;
    const offers = await readDetail(ctx, device);
    const wanted = ref.externalId.split(":").pop();
    return offers.find((offer) => variantOf(offer) === wanted) ?? offers[0] ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const device = deviceFromUrl(ref.sourceUrl);
    if (!device) return null;
    const offers = await readDetail(ctx, device);
    const wanted = ref.externalId.split(":").pop();
    return offers.find((offer) => variantOf(offer) === wanted) ?? null;
  },
};

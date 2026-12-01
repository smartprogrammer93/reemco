/**
 * REEA-1466 — live coupon ingestion for the four must-carry retailers.
 *
 * The shelf promised coupons while every card said "No coupon available"
 * because no adapter ever produced a coupon record: the only source was
 * `couponSignalOf`'s was-price derivation, which `realCouponsFor` correctly
 * drops as "not a coupon". This module is the missing DATA SOURCE: it reads
 * each retailer's OWN published promotion payload at query time and maps it
 * onto the offers that retailer just answered with.
 *
 * Policy (binding on this ticket):
 *  - fetched live, per query, through the lane's adapter — never a bundled or
 *    hand-written list; a failed hop yields NO coupon, never a guess;
 *  - a record counts only when the retailer publishes it, it is currently
 *    valid (expiry enforced), and it changes what the shopper pays for the
 *    product it is attached to;
 *  - deterministic only for a single unit of THIS product (fixed amount, or a
 *    percentage with a computable cap). A cross-sell/bundle coupon is
 *    qualified: it renders its terms and never changes the comparison price;
 *  - metadata only (id, public code, terms, value, expiry, source URL,
 *    fetched_at) — no user, session, query or fingerprint identifier.
 *
 * Sources measured live 2026-12-01:
 *  - Xcite: PDP `potentialPromotion[]` — automatic cart/bundle discounts with
 *    EN+AR terms, discount rule id and target slug
 *    (`IPHONE_17_EQ_50OFF_APR13` → "Add the EQ iPhone 17 Pro Max Screen
 *    Protector & get it for 50% OFF! Discount applied in cart").
 *  - Eureka: `GET /home/GetOffers` — `Gift Coupon` entries keyed by `itid`
 *    (the offer's `objectID`) with `endt` expiry.
 *  - Jarir / Sultan Center: their live payloads carry no coupon record
 *    (Constructor merchandising tags / `spclprice` markdowns only), so the
 *    card keeps the honest "No coupon available".
 */
import type { Coupon } from "@/types/product";
import { readBodyCapped } from "@/lib/collect/read-body";
// REEA-1466 — the shared store lets every server worker see ONE live coupon
// read instead of each warming its own process cache. Null when unbound
// (local dev/tests), where the in-process cache is the only tier.
import { getSharedKv } from "@/lib/collect/kv";
import { COUPON_MAX_AGE_MS, isExpiredCoupon, isStaleCoupon } from "@/lib/coupon-validity";

export { COUPON_MAX_AGE_MS, isExpiredCoupon, isStaleCoupon };

/** Per-collection budget for the coupon hop. Small on purpose: the offers
 *  already answered, so a slow coupon feed degrades to "no coupon", never to
 *  a delayed shelf. */
export const COUPON_WINDOW_MS = 2_000;

/**
 * REEA-1466 — the Eureka storefront's offers feed is slow from the deployed
 * box (measured: the read succeeds — `/api/echo.coupons.eurekaFeed` 200/~5.8
 * KB/12 gift coupons — but takes longer than the 1.8 s completion budget), so
 * waiting for it inside the lane would push Eureka out of the served
 * snapshot. The hop reads it stale-while-revalidate (see the cache section at
 * the bottom of this file): a live-read metadata index, in-process and in the
 * shared store when bound, with the real `fetchedAt`; a cold cache starts the
 * live read in the background and waits only a short grace. Nothing is
 * bundled: every cached index came from a live retailer read.
 */

/** Bounded PDP reads per Xcite collection: the lead offers plus the cheapest
 *  ones (deduped), so the product a card headlines is sampled, not only the
 *  cheapest accessory. Six parallel reads stay inside the 2 s hop window. */
export const XCITE_COUPON_MAX_FETCHES = 6;
/** Lead (served/relevance order) targets sampled before the cheapest ones. */
export const XCITE_COUPON_LEAD_TARGETS = 3;

export const EUREKA_OFFERS_URL = "https://www.eureka.com.kw/home/GetOffers";

/**
 * REEA-1348 (repair of a REEA-1407 leftover) — exported so `/api/echo`'s
 * coupon probe presents the SAME identity this lane's hop presents; the
 * route referenced the pre-ladder `XCITE_EDGE_HEADERS` name that REEA-1407
 * replaced with `XCITE_EDGE_IDENTITIES`, which left the route's type check
 * (and therefore the production build) failing on origin/main.
 */
export const XCITE_COUPON_HEADERS: Record<string, string> = {
  accept: "text/html,application/xhtml+xml",
  "accept-language": "en-US,en;q=0.9",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
};

/**
 * The Eureka storefront's edge is browser-shaped: the deployed egress answered
 * the plain `accept: application/json` + short UA read with nothing usable, so
 * the feed hop presents the same identity the retailer's own frontend does
 * (Chrome UA, html accept list, same-origin referer). The endpoint still
 * answers JSON; the accept list only keeps the WAF from classing the hop as a
 * bot. This is the retailer's own document, read live — nothing bundled.
 */
const EUREKA_COUPON_HEADERS: Record<string, string> = {
  accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  referer: "https://www.eureka.com.kw/",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
};

/** One offer the coupon hop may attach a record to. Deliberately minimal so
 *  the pure parsers stay free of the collection types. */
export interface CouponTarget {
  merchant: string;
  url: string;
  price: number;
}

/** The retailer's own offer types we accept (Eureka `oftypid`/`oftypn`).
 *  Cashback is OUT of scope per the ticket: it is not a coupon. */
const EUREKA_COUPON_TYPE_ID = 3;
const EUREKA_COUPON_TYPE_NAME = "gift coupon";

/** "…/<slug>/p" → "<slug>"; also accepts a bare slug. */
export function xciteSlugOf(url: string): string {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, "");
    const parts = path.split("/").filter(Boolean);
    if (parts.length === 0) return "";
    return parts[parts.length - 1] === "p"
      ? (parts[parts.length - 2] ?? "")
      : (parts[parts.length - 1] ?? "");
  } catch {
    return "";
  }
}

/** The target slug a `potentialPromotion` applies to (`<slug>/p`). */
function promotionTargetSlug(promo: Record<string, unknown>): string {
  const slug = typeof promo.slug === "string" ? promo.slug.trim() : "";
  return slug.replace(/\/+$/, "").replace(/\/p$/, "");
}

/**
 * The machine-readable value of a promotion, only when it can be stated
 * honestly: `"N% off"` / `"KD N off"` parse for a single unit; anything else
 * keeps the retailer's own prose and never changes the comparison price.
 */
export function promotionValueOf(message: string): { discount: string; parseable: boolean } {
  const text = message.trim();
  const percent = text.match(/(\d+(?:\.\d+)?)\s*%/);
  if (percent) {
    const pct = Number.parseFloat(percent[1]);
    if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
      return { discount: `${pct}% off`, parseable: true };
    }
  }
  const amount = text.match(/(?:KD|KWD)\s*(\d+(?:\.\d+)?)/i);
  if (amount) {
    const value = Number.parseFloat(amount[1]);
    if (Number.isFinite(value) && value > 0) {
      return { discount: `KD ${value} off`, parseable: true };
    }
  }
  return { discount: text, parseable: false };
}

/** Walk any parsed payload for `potentialPromotion` arrays. */
function collectPromotions(node: unknown, out: Record<string, unknown>[]): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) collectPromotions(child, out);
    return;
  }
  const record = node as Record<string, unknown>;
  const promotions = record.potentialPromotion;
  if (Array.isArray(promotions)) {
    for (const promo of promotions) {
      if (promo && typeof promo === "object" && !Array.isArray(promo)) {
        out.push(promo as Record<string, unknown>);
      }
    }
  }
  for (const value of Object.values(record)) collectPromotions(value, out);
}

/** Parse the `__NEXT_DATA__` block out of a served PDP document. */
export function xcitePdpDataOf(html: string): unknown | null {
  const match = html.match(
    /<script[^>]*id=["']__NEXT_DATA__["'][^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/,
  );
  const raw = match?.[1] ?? null;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * Map one Xcite PDP document onto coupon records for THIS offer. A promotion
 * whose target slug is this product applies deterministically (when its value
 * parses); a cross-sell/bundle promotion is qualified and never changes the
 * comparison price.
 */
export function xciteCouponsFromPdp(
  payload: unknown,
  target: CouponTarget,
  fetchedAt: string,
): Coupon[] {
  const promotions: Record<string, unknown>[] = [];
  collectPromotions(payload, promotions);
  const offerSlug = xciteSlugOf(target.url);
  const out: Coupon[] = [];
  for (const promo of promotions) {
    const messageEn =
      typeof promo.messageEn === "string" ? promo.messageEn.trim() : "";
    const messageAr =
      typeof promo.messageAr === "string" ? promo.messageAr.trim() : "";
    if (!messageEn && !messageAr) continue;
    const discountId =
      typeof promo.discountId === "string" && promo.discountId.trim()
        ? promo.discountId.trim()
        : "";
    const targetSlug = promotionTargetSlug(promo);
    const appliesToThisProduct = targetSlug !== "" && targetSlug === offerSlug;
    const value = promotionValueOf(messageEn || messageAr);
    const deterministic = appliesToThisProduct && value.parseable;
    out.push({
      id: discountId ? `xcite:${discountId}` : undefined,
      code: null,
      description: messageEn || messageAr,
      discount: deterministic ? value.discount : `${value.discount} (add-on)`,
      expiresAt: null,
      merchant: "Xcite",
      terms: messageEn || messageAr,
      ...(messageAr ? { termsAr: messageAr } : {}),
      sourceUrl: target.url,
      fetchedAt,
      deterministic,
    });
  }
  return out;
}

/** The offers array out of Eureka's `/home/GetOffers` envelope (the payload
 *  ships it as a JSON string inside `JsonResult`). */
export function eurekaOffersOf(payload: unknown): Record<string, unknown>[] {
  const raw = (payload as { JsonResult?: unknown })?.JsonResult;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (group): group is Record<string, unknown> =>
      Boolean(group) && typeof group === "object" && !Array.isArray(group),
  );
}

/** "Dec 31 2026 12:00AM" → end-of-day ISO (the retailer's own expiry). */
export function eurekaExpiryOf(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const match = /^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})/.exec(text.trim());
  if (!match) return null;
  const months: Record<string, number> = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };
  const month = months[match[1].toLowerCase()];
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (!month || !Number.isFinite(day) || !Number.isFinite(year)) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T23:59:59.000Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** `<objectID>` out of a Eureka product URL. */
export function eurekaItemIdOf(url: string): string | null {
  const match = /\/products\/details\/(\d+)/.exec(url);
  return match?.[1] ?? null;
}

/**
 * REEA-1466 AC-6 — the coupon metadata index of one Eureka feed read. Only
 * metadata is kept (item id, terms string, expiry); the raw feed payload is
 * discarded after parsing, and this index is what the shared cache persists.
 */
export interface EurekaCouponIndexItem {
  itid: string;
  terms: string;
  termsAr: string;
  expiresAt: string | null;
}

/** Parse the live Gift Coupon groups into the metadata index (Cashback is out
 *  of scope per the ticket). */
export function eurekaCouponIndexFromFeed(payload: unknown): EurekaCouponIndexItem[] {
  const out: EurekaCouponIndexItem[] = [];
  for (const group of eurekaOffersOf(payload)) {
    const typeId = Number(group.oftypid ?? group.oftyp);
    const typeName =
      typeof group.oftypn === "string" ? group.oftypn.trim().toLowerCase() : "";
    if (typeId !== EUREKA_COUPON_TYPE_ID && typeName !== EUREKA_COUPON_TYPE_NAME) continue;
    const items = Array.isArray(group.itms) ? group.itms : [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const itid = String(rec.itid ?? "").trim();
      if (!itid) continue;
      const name = typeof rec.itmn === "string" ? rec.itmn.trim() : "";
      out.push({
        itid,
        terms: name ? `Gift coupon with ${name}` : "Gift coupon",
        termsAr: "كوبون هدية",
        expiresAt: eurekaExpiryOf(rec.endt),
      });
    }
  }
  return out;
}

/** Map a parsed metadata index onto the offers it names, keyed by offer URL. */
export function eurekaCouponsFromIndex(
  items: readonly EurekaCouponIndexItem[],
  targets: readonly CouponTarget[],
  fetchedAt: string,
): Map<string, Coupon> {
  const byItemId = new Map<string, CouponTarget>();
  for (const target of targets) {
    const id = eurekaItemIdOf(target.url);
    if (id) byItemId.set(id, target);
  }
  const out = new Map<string, Coupon>();
  for (const item of items) {
    const target = byItemId.get(item.itid);
    if (!target) continue;
    out.set(target.url, {
      id: `eureka:gift-coupon:${item.itid}`,
      code: null,
      description: "Gift coupon",
      discount: "Gift coupon",
      expiresAt: item.expiresAt,
      merchant: "Eureka",
      terms: item.terms,
      termsAr: item.termsAr,
      sourceUrl: EUREKA_OFFERS_URL,
      fetchedAt,
      deterministic: false,
    });
  }
  return out;
}

/**
 * Map Eureka's live Gift Coupon feed onto the offers it just answered with,
 * keyed by the offer URL. Cashback groups are skipped (out of scope); a gift
 * coupon's monetary value is not stated in the feed, so the record is
 * qualified and never changes the comparison price.
 */
export function eurekaCouponsFromFeed(
  payload: unknown,
  targets: readonly CouponTarget[],
  fetchedAt: string,
): Map<string, Coupon> {
  return eurekaCouponsFromIndex(eurekaCouponIndexFromFeed(payload), targets, fetchedAt);
}

/**
 * Live Xcite coupon hop: read the PDPs of the offers the card would lead with
 * and return the promotion record each one publishes. Never throws — a failed
 * hop is simply "no coupon".
 *
 * Target selection matters: Xcite's `potentialPromotion` is product-specific
 * and measured on a meaningful subset (4/20 TV PDPs), so sampling only the
 * cheapest listings misses the product a card headlines — for `iphone 17 pro`
 * the four cheapest hits are 16–19 KD cases while the phones (which carry the
 * EQ bundle) sit at the top of the relevance order. The hop therefore samples
 * the LEAD answered offers plus the CHEAPEST ones, deduped, bounded.
 */
export async function fetchXciteCoupons(
  targets: readonly CouponTarget[],
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  signal: AbortSignal,
): Promise<Map<string, Coupon>> {
  const fetchedAt = new Date().toISOString();
  const seen = new Set<string>();
  const bounded: CouponTarget[] = [];
  const take = (target: CouponTarget): void => {
    if (bounded.length >= XCITE_COUPON_MAX_FETCHES || seen.has(target.url)) return;
    seen.add(target.url);
    bounded.push(target);
  };
  // Lead offers in served (relevance) order — the products a card headlines.
  for (const target of targets.slice(0, XCITE_COUPON_LEAD_TARGETS)) take(target);
  // Then the cheapest answered offers, so a low-priced promo row is covered too.
  for (const target of [...targets].sort((a, b) => a.price - b.price)) take(target);
  const results = await Promise.allSettled(
    bounded.map(async (target) => {
      const res = await fetchImpl(target.url, {
        headers: XCITE_COUPON_HEADERS,
        cache: "no-store",
        signal,
      });
      if (!res.ok) return null;
      const html = await readBodyCapped(res);
      const payload = xcitePdpDataOf(html);
      if (!payload) return null;
      const coupons = xciteCouponsFromPdp(payload, target, fetchedAt);
      if (coupons.length === 0) return null;
      // Prefer a promotion that applies to this product itself; otherwise the
      // first published cross-sell/bundle term.
      const best = coupons.find((c) => c.deterministic) ?? coupons[0];
      return { url: target.url, coupon: best };
    }),
  );
  const out = new Map<string, Coupon>();
  for (const result of results) {
    if (result.status === "fulfilled" && result.value) {
      out.set(result.value.url, result.value.coupon);
    }
  }
  return out;
}

/** The deployed-runtime diagnostic shape of one coupon feed read. Carried by
 *  `/api/echo.coupons` so a silent zero on production names its cause. */
export interface CouponFeedProbe {
  url: string;
  status: number;
  bytes: number;
  /** Gift Coupon items parsed out of the feed (0 when the read failed). */
  giftCoupons: number;
  /** Offer groups parsed (Cashback + Gift Coupon). */
  groups: number;
  error?: string;
}

/**
 * Read Eureka's own offers feed and hand back both the payload and the probe.
 * Kept separate from the mapping so the lane can START this read concurrently
 * with the search hops: the coupon must never delay the offer answer, and a
 * slow feed is simply "no coupon".
 */
export async function fetchEurekaOffersFeed(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  signal: AbortSignal,
): Promise<{ payload: unknown | null; probe: CouponFeedProbe }> {
  const probe: CouponFeedProbe = {
    url: EUREKA_OFFERS_URL,
    status: 0,
    bytes: 0,
    giftCoupons: 0,
    groups: 0,
  };
  try {
    const res = await fetchImpl(EUREKA_OFFERS_URL, {
      headers: EUREKA_COUPON_HEADERS,
      cache: "no-store",
      signal,
    });
    probe.status = res.status;
    if (!res.ok) {
      probe.error = `HTTP ${res.status}`;
      return { payload: null, probe };
    }
    const text = await readBodyCapped(res);
    probe.bytes = text.length;
    const payload = JSON.parse(text) as unknown;
    const groups = eurekaOffersOf(payload);
    probe.groups = groups.length;
    for (const group of groups) {
      const typeId = Number(group.oftypid ?? group.oftyp);
      const typeName =
        typeof group.oftypn === "string" ? group.oftypn.trim().toLowerCase() : "";
      if (typeId !== EUREKA_COUPON_TYPE_ID && typeName !== EUREKA_COUPON_TYPE_NAME) continue;
      probe.giftCoupons += Array.isArray(group.itms) ? group.itms.length : 0;
    }
    return { payload, probe };
  } catch (err) {
    probe.error = err instanceof Error ? err.message : String(err);
    return { payload: null, probe };
  }
}

/**
 * Live Eureka coupon hop: one read of the retailer's own offers feed, mapped
 * onto the offers this run answered with. Never throws.
 */
export async function fetchEurekaCoupons(
  targets: readonly CouponTarget[],
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  signal: AbortSignal,
): Promise<Map<string, Coupon>> {
  if (targets.length === 0) return new Map();
  const fetchedAt = new Date().toISOString();
  const { payload } = await fetchEurekaOffersFeed(fetchImpl, signal);
  if (!payload) return new Map();
  return eurekaCouponsFromFeed(payload, targets, fetchedAt);
}

/* ------------------- REEA-1466 — the stale-while-revalidate feed cache ---- */
/**
 * The Eureka feed is slow from the deployed box (the read is real — 200 /
 * ~5.8 KB / 12 gift coupons — but takes longer than the 1.8 s completion
 * budget), so awaiting it inside the lane either aborts or pushes Eureka out
 * of the served snapshot. The hop keeps the last successful LIVE read as a
 * coupon-metadata index and serves it stale-while-revalidate:
 *  - in-process cache (instant) + the shared KV store when bound, so every
 *    server worker sees the same live read instead of each warming its own;
 *  - cold cache: the live read starts in the background and the attach waits
 *    at most the grace window, so the offer answer is never delayed;
 *  - TTL 10 min (inside AC-4's 24 h freshness rule); nothing bundled — every
 *    cached index came from a live retailer read, and the line still prints
 *    its real fetch stamp.
 * AC-6: the persisted index is coupon metadata only (item id, terms string,
 * expiry) — no user/session/query/fingerprint identifier.
 */
export const EUREKA_COUPON_TTL_MS = 10 * 60 * 1_000;
export const EUREKA_COUPON_GRACE_MS = 250;
/** The background refresh may run longer than the grace; it is bounded here. */
export const EUREKA_COUPON_REFRESH_MS = 8_000;
/** Shared-store key/TTL — the coupon metadata index, not the raw feed. */
export const EUREKA_COUPON_KV_KEY = "coupons:eureka:feed";
export const EUREKA_COUPON_KV_TTL_S = 600;

interface EurekaFeedCacheEntry {
  /** Coupon metadata only (AC-6). */
  items: EurekaCouponIndexItem[];
  /** The REAL live-read moment — stamped onto every record it feeds. */
  fetchedAt: string;
}

let eurekaFeedCache: EurekaFeedCacheEntry | null = null;
let eurekaFeedInflight: Promise<void> | null = null;
/** Guards against a late background read writing into a reset cache (tests). */
let eurekaFeedGeneration = 0;

/** Test hook — a fresh process/cold cache. */
export function resetEurekaFeedCache(): void {
  eurekaFeedGeneration += 1;
  eurekaFeedCache = null;
  eurekaFeedInflight = null;
}

function freshEntry(
  entry: EurekaFeedCacheEntry | null,
  now: number,
): EurekaFeedCacheEntry | null {
  if (!entry) return null;
  const t = Date.parse(entry.fetchedAt);
  if (!Number.isFinite(t) || now - t > EUREKA_COUPON_TTL_MS) return null;
  return entry;
}

/** The in-process cached live read when it is inside its TTL; null otherwise. */
export function cachedEurekaFeed(
  now: number = Date.now(),
): EurekaFeedCacheEntry | null {
  return freshEntry(eurekaFeedCache, now);
}

/** Read the shared coupon-metadata index (cross-worker), when a store is bound. */
export async function readSharedEurekaFeed(): Promise<EurekaFeedCacheEntry | null> {
  const kv = getSharedKv();
  if (!kv) return null;
  try {
    const raw = await kv.get(EUREKA_COUPON_KV_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EurekaFeedCacheEntry;
    if (!Array.isArray(parsed.items)) return null;
    if (typeof parsed.fetchedAt !== "string") return null;
    return freshEntry(parsed, Date.now());
  } catch {
    return null;
  }
}

/** Publish a successful live read to the shared store (metadata index only). */
async function writeSharedEurekaFeed(entry: EurekaFeedCacheEntry): Promise<void> {
  const kv = getSharedKv();
  if (!kv) return;
  try {
    await kv.set(EUREKA_COUPON_KV_KEY, JSON.stringify(entry), EUREKA_COUPON_KV_TTL_S);
  } catch {
    // A failed publish leaves the in-process cache authoritative.
  }
}

/**
 * Start (or join) the background live read of Eureka's own offers feed. The
 * promise resolves when the read completes; callers race it against the
 * grace so the offer answer is never delayed.
 */
export function startEurekaFeedRefresh(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<void> {
  if (eurekaFeedInflight) return eurekaFeedInflight;
  const generation = eurekaFeedGeneration;
  const run = fetchEurekaOffersFeed(
    fetchImpl,
    AbortSignal.timeout(EUREKA_COUPON_REFRESH_MS),
  )
    .then(({ payload }) => {
      if (!payload) return;
      const entry: EurekaFeedCacheEntry = {
        items: eurekaCouponIndexFromFeed(payload),
        fetchedAt: new Date().toISOString(),
      };
      if (generation !== eurekaFeedGeneration) return;
      eurekaFeedCache = entry;
      return writeSharedEurekaFeed(entry);
    })
    .catch(() => {
      // A failed refresh keeps the previous cached read (it ages out by TTL).
    })
    .finally(() => {
      if (eurekaFeedInflight === run) eurekaFeedInflight = null;
    });
  eurekaFeedInflight = run;
  return run;
}

/**
 * The lane's coupon attach: use the live index when present (in-process, then
 * the shared store); on a cold cache start the live read in the background and
 * give it at most the grace window, so the offers always answer on time.
 * Records carry the live read's real `fetchedAt`.
 */
export async function eurekaCouponsForTargets(
  targets: readonly CouponTarget[],
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<Map<string, Coupon>> {
  if (targets.length === 0) return new Map();
  let entry = cachedEurekaFeed();
  if (!entry) entry = await readSharedEurekaFeed();
  if (entry) {
    // Warm the in-process cache from the shared one for the next query.
    if (!eurekaFeedCache) eurekaFeedCache = entry;
  } else {
    const refresh = startEurekaFeedRefresh(fetchImpl);
    await Promise.race([
      refresh,
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, EUREKA_COUPON_GRACE_MS);
        // Do not keep the process alive for the grace alone.
        if (typeof timer === "object" && "unref" in timer) timer.unref();
      }),
    ]);
    entry = cachedEurekaFeed() ?? (await readSharedEurekaFeed());
  }
  if (!entry) return new Map();
  return eurekaCouponsFromIndex(entry.items, targets, entry.fetchedAt);
}

/**
 * REEA-1466 — ensure the live coupon index is loaded into THIS process even
 * when the lane answered zero live hits. The offer set can then be filled from
 * the ≤24 h last-seen snapshot, and the card build still attaches the live
 * coupon by item id — a snapshot offer with a real, current coupon is honest
 * (the coupon carries its own fetch stamp; the row carries its snapshot
 * provenance).
 */
export async function primeEurekaIndex(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<void> {
  if (cachedEurekaFeed()) return;
  const shared = await readSharedEurekaFeed();
  if (shared) {
    if (!eurekaFeedCache) eurekaFeedCache = shared;
    return;
  }
  const refresh = startEurekaFeedRefresh(fetchImpl);
  await Promise.race([
    refresh,
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, EUREKA_COUPON_GRACE_MS);
      if (typeof timer === "object" && "unref" in timer) timer.unref();
    }),
  ]);
}

/**
 * REEA-1466 — the SYNC card-build lookup: the live coupon record for one
 * Eureka offer URL from the in-process index (null when the index is cold or
 * the item is not a gift coupon). This is what lets a snapshot-filled offer
 * still carry the retailer's live coupon without another hop.
 */
export function cachedEurekaCouponFor(url: string): Coupon | null {
  const entry = cachedEurekaFeed();
  if (!entry) return null;
  const id = eurekaItemIdOf(url);
  if (!id) return null;
  const item = entry.items.find((candidate) => candidate.itid === id);
  if (!item) return null;
  return {
    id: `eureka:gift-coupon:${item.itid}`,
    code: null,
    description: "Gift coupon",
    discount: "Gift coupon",
    expiresAt: item.expiresAt,
    merchant: "Eureka",
    terms: item.terms,
    termsAr: item.termsAr,
    sourceUrl: EUREKA_OFFERS_URL,
    fetchedAt: entry.fetchedAt,
    deterministic: false,
  };
}

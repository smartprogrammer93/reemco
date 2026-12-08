/**
 * The event vocabulary without the validator.
 *
 * The client telemetry transport needs the event type list and the
 * MAX_EVENTS_PER_REQUEST bound; importing them from `events.ts` also pulled
 * zod (its schema builder) into the browser bundle — 113 KB of the served
 * results/PDP scripts. This module holds only plain constants and types, so a
 * client import stays free of the validator; `events.ts` keeps zod and
 * re-exports these names for every server caller.
 */
export const FUNNEL_EVENT_TYPES = [
  "search_submitted",
  "result_impressed",
  "item_clicked",
  "zero_results",
  // REEA-541 Bet B — the share-summary Copy button fired once per copy.
  "summary_copied",
  // REEA-1255 — the WhatsApp share anchor fired once per click. Type only:
  // the aggregate integer is the whole persisted fact (no query, no id).
  "share_whatsapp",
] as const;

/**
 * REEA-965 v1 metrics events (R2 spec FR-3 table, verbatim names):
 * - search_performed / zero_result_shown fire server-side per query render;
 * - first_result_click / result_click fire on primary-result card clicks;
 * - related_click fires on related-accessory card clicks (the R2 related
 *   section, REEA-964 — the schema ships here so the section can emit from
 *   day one);
 * - offer_rendered / coupon_hit fire once per rendered results set.
 */
export const V1_EVENT_TYPES = [
  "search_performed",
  "zero_result_shown",
  "first_result_click",
  "result_click",
  "related_click",
  "offer_rendered",
  "coupon_hit",
] as const;

/** REEA-965 — the only v1 schema version this build speaks. */
export const V1_SCHEMA_VERSION = 1;

/**
 * REEA-1237 — CTR instrumentation events.
 *
 * `page_view` is the client page-view beacon: it fires once per served
 * results page from the shopper's browser, which is the population the
 * offer-link CTR denominator must use (the click numerator is a browser
 * beacon too, so the two share a basis and a window). It carries NO
 * properties at all — the aggregate count is the whole payload, so no
 * session, user, query or fingerprint identifier is ever persisted for it
 * (AC-5). It is deliberately NOT a funnel event: the REEA-37 funnel contract
 * is out of the metrics spec's scope (REEA-973 §3), so it must not inherit
 * the funnel's "bots pass unchanged" rule — the transport gates it on the
 * same shared bot predicate as the v1 stream.
 */
/**
 * REEA-1396 — `product_view` joins the CTR basis as the product-detail
 * counterpart of `page_view`. W48 read `share_whatsapp` 170 against
 * `shopper_serves` 24: the share affordance is rendered on BOTH the results
 * surface and the product-detail page, but the page-view beacon was mounted
 * on the results surface only. Every share click on a product-detail page
 * therefore incremented the numerator against a denominator that never saw
 * that page — a surface-coverage gap, not shopper behaviour. This type is the
 * missing denominator on the surface that carries the same click beacons
 * (share + offer CTAs). Like `page_view` it is type-only: the persisted row is
 * `{ type, id, ts }`, so no query, session, user or fingerprint identifier is
 * ever stored (AC-5).
 */
export const CTR_EVENT_TYPES = ["page_view", "product_view"] as const;

/**
 * Recovery Plan §5.4 — `offer_click` is the SERVER-logged click-out. The
 * `/go/<offer>` redirect appends one row per counted navigation (retailer
 * only; no query, session or user id). It is deliberately a separate type
 * from the client `item_clicked` beacon: the two channels cross-check the
 * same shopper action, and folding them into one numerator would count a
 * click twice when both fire.
 */
export const CLICK_OUT_EVENT_TYPES = ["offer_click"] as const;

export const EVENT_TYPES = [
  ...FUNNEL_EVENT_TYPES,
  ...V1_EVENT_TYPES,
  ...CTR_EVENT_TYPES,
  ...CLICK_OUT_EVENT_TYPES,
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export type V1EventType = (typeof V1_EVENT_TYPES)[number];

export interface FunnelEvent {
  id: string; // random per event, assigned by the ingestion endpoint
  ts: string; // ISO 8601, assigned by the ingestion endpoint
  type: EventType;
  query?: string; // funnel events + v1 search_performed / zero_result_shown
  result_count?: number; // search_submitted / search_performed (camelCase resultCount below)
  rank?: number; // result_impressed / item_clicked
  item_id?: string; // result_impressed / item_clicked
  outbound_url?: string; // item_clicked
  // REEA-965 v1 properties — exact spec-table names (camelCase).
  schema?: number; // always 1 on v1 events
  queryId?: string; // per-query-execution random id — the only v1 identifier
  resultCount?: number; // search_performed (funnel search_submitted keeps result_count)
  relatedCount?: number; // search_performed / zero_result_shown
  offerId?: string; // result/related clicks, coupon_hit
  retailer?: string; // clicks, offer_rendered, coupon_hit
  position?: number; // result_click / first_result_click (1-based)
  hasCoupon?: boolean; // offer_rendered
  priceSanityStatus?: string | null; // offer_rendered — R1 flag; null until R1 lands
  // REEA-1713 — the page-view beacon carries the explicit human-probe label
  // so the server can count a browser-executed session on the SAME basis as
  // shopper_serves (and let the label beat the bot-UA gate for that event).
  // A bounded enum token, not an identifier: no session/user id is added.
  probe?: "human";
}

export const MAX_EVENTS_PER_REQUEST = 20;

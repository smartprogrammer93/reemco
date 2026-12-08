/**
 * REEA-37 — anonymous funnel event schema.
 *
 * Five funnel events, all anonymous: no cookies, no sessions, no PII, no
 * persistent identifiers. Event ids are random per event and assigned
 * server-side on ingestion (client-supplied id/ts are ignored).
 *
 * Security lenses: Input validation (allowlist/bounds, AC-6), Data
 * minimization (only known fields kept, 90-day raw retention).
 *
 * REEA-965 — relevance/coupon metrics events, schema version 1 (R2 spec
 * FR-3): seven event types with the exact property names the spec table
 * pins (camelCase, `schema: 1`). Same store, same retention, same
 * fire-and-forget ingestion as the REEA-37 funnel — one sink, two schemas.
 * Data minimization is contractual for v1 (spec §7, QA launch blocker):
 * a per-query-execution random `queryId` is the ONLY identifier any v1
 * event carries — no user id, session id, IP, or fingerprint field exists
 * in the schema, and unknown client-supplied fields are stripped at
 * validation.
 */
import { z } from "zod";

import {
  CLICK_OUT_EVENT_TYPES,
  CTR_EVENT_TYPES,
  EVENT_TYPES,
  FUNNEL_EVENT_TYPES,
  MAX_EVENTS_PER_REQUEST,
  V1_EVENT_TYPES,
  V1_SCHEMA_VERSION,
  type EventType,
  type FunnelEvent,
  type V1EventType,
} from "./event-types";

export {
  CLICK_OUT_EVENT_TYPES,
  CTR_EVENT_TYPES,
  EVENT_TYPES,
  FUNNEL_EVENT_TYPES,
  MAX_EVENTS_PER_REQUEST,
  V1_EVENT_TYPES,
  V1_SCHEMA_VERSION,
};
export type { EventType, FunnelEvent, V1EventType };

// C0 controls + DEL stripped from client-supplied free text.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

const querySchema = z
  .string()
  .max(200)
  .transform((s) => s.replace(CONTROL_CHARS, "").trim())
  .refine((s) => s.length > 0, "query required after sanitization");

const safeUrlSchema = z
  .string()
  .max(2048)
  .refine((s) => !CONTROL_CHARS.test(s), "control characters in URL")
  .refine((s) => {
    try {
      const u = new URL(s);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch {
      return false;
    }
  }, "outbound_url must be an absolute http(s) URL");

const baseShape = {
  query: querySchema.optional(),
  result_count: z.number().int().min(0).max(100_000).optional(),
  rank: z.number().int().min(-1).max(100_000).optional(),
  item_id: z
    .string()
    .max(100)
    .transform((s) => s.replace(CONTROL_CHARS, "").trim())
    .refine((s) => s.length > 0, "item_id required after sanitization")
    .optional(),
  outbound_url: safeUrlSchema.optional(),
};

// REEA-965 v1 field schemas — same sanitization discipline as the funnel
// fields (bounds + control-char strip). queryId is opaque random; it is NOT
// validated as a UUID because it only ever needs to join events, and
// over-validation would reject future id formats for no privacy gain.
const queryIdShape = z
  .string()
  .max(64)
  .transform((s) => s.replace(CONTROL_CHARS, "").trim())
  .refine((s) => s.length > 0, "queryId required after sanitization");
const tokenShape = (label: string) =>
  z
    .string()
    .max(100)
    .transform((s) => s.replace(CONTROL_CHARS, "").trim())
    .refine((s) => s.length > 0, `${label} required after sanitization`);
const retailerShape = tokenShape("retailer");
const offerIdShape = tokenShape("offerId");
// R1 flag annotation; null until R1 lands (spec: emit null, don't block).
const priceSanityShape = z
  .union([
    z.string().max(32).transform((s) => s.replace(CONTROL_CHARS, "").trim()),
    z.null(),
  ])
  .refine((s) => s === null || s.length > 0, "priceSanityStatus empty string not allowed");

const eventSchema = z
  .object({ type: z.enum(FUNNEL_EVENT_TYPES), ...baseShape })
  .superRefine((ev, ctx) => {
  const need = (cond: boolean, msg: string, path: string) => {
    if (!cond) ctx.addIssue({ code: "custom", message: msg, path: [path] });
  };
  switch (ev.type) {
    case "search_submitted":
      need(ev.query !== undefined, "query required", "query");
      need(ev.result_count !== undefined, "result_count required", "result_count");
      break;
    case "result_impressed":
      need(ev.query !== undefined, "query required", "query");
      need(ev.rank !== undefined, "rank required", "rank");
      need(ev.item_id !== undefined, "item_id required", "item_id");
      break;
    case "item_clicked":
      // REEA-1078 — query is OPTIONAL on item_clicked. The product-detail
      // page's offer CTAs are real offer clicks with no shopper query (the
      // page was reached by product id); requiring query made the client
      // beacon get rejected there, so those clicks never reached the weekly
      // offer_link_clicks counter. rank/item_id/outbound_url still pin the
      // click; a query-carrying click stores it unchanged.
      need(ev.rank !== undefined, "rank required", "rank");
      need(ev.item_id !== undefined, "item_id required", "item_id");
      need(ev.outbound_url !== undefined, "outbound_url required", "outbound_url");
      break;
    case "zero_results":
      need(ev.query !== undefined, "query required", "query");
      break;
    case "summary_copied":
      // No extra fields: query (+ optional item_id) is the whole event.
      need(ev.query !== undefined, "query required", "query");
      break;
    case "share_whatsapp":
      // REEA-1255 — aggregate-only click counter. No required property; the
      // stored row is `{ type }` (id/ts assigned server-side).
      break;
    // REEA-965 v1 types are discriminated in v1EventSchema below.
  }
});

/**
 * REEA-965 — v1 event schema. Each type carries exactly the properties the
 * R2 spec table pins (plus `schema: 1`); anything else the client sends is
 * stripped (data minimization — the stored payload is the validated shape).
 */
const v1EventSchema = z
  .object({
    type: z.enum(V1_EVENT_TYPES),
    ...baseShape,
    schema: z.literal(V1_SCHEMA_VERSION),
    queryId: queryIdShape.optional(),
    resultCount: z.number().int().min(0).max(100_000).optional(),
    relatedCount: z.number().int().min(0).max(100_000).optional(),
    offerId: offerIdShape.optional(),
    retailer: retailerShape.optional(),
    position: z.number().int().min(1).max(100_000).optional(),
    hasCoupon: z.boolean().optional(),
    priceSanityStatus: priceSanityShape.optional(),
  })
  .superRefine((ev, ctx) => {
  const need = (cond: boolean, msg: string, path: string) => {
    if (!cond) ctx.addIssue({ code: "custom", message: msg, path: [path] });
  };
  switch (ev.type) {
    case "search_performed":
      need(ev.queryId !== undefined, "queryId required", "queryId");
      need(ev.query !== undefined, "query required", "query");
      need(ev.resultCount !== undefined, "resultCount required", "resultCount");
      need(ev.relatedCount !== undefined, "relatedCount required", "relatedCount");
      break;
    case "zero_result_shown":
      need(ev.queryId !== undefined, "queryId required", "queryId");
      need(ev.query !== undefined, "query required", "query");
      need(ev.relatedCount !== undefined, "relatedCount required", "relatedCount");
      break;
    case "first_result_click":
      need(ev.queryId !== undefined, "queryId required", "queryId");
      need(ev.offerId !== undefined, "offerId required", "offerId");
      need(ev.retailer !== undefined, "retailer required", "retailer");
      need(ev.position === 1, "first_result_click position must be 1", "position");
      break;
    case "result_click":
      need(ev.queryId !== undefined, "queryId required", "queryId");
      need(ev.offerId !== undefined, "offerId required", "offerId");
      need(ev.retailer !== undefined, "retailer required", "retailer");
      need(ev.position !== undefined, "position required", "position");
      break;
    case "related_click":
      need(ev.queryId !== undefined, "queryId required", "queryId");
      need(ev.offerId !== undefined, "offerId required", "offerId");
      need(ev.retailer !== undefined, "retailer required", "retailer");
      break;
    case "offer_rendered":
      need(ev.queryId !== undefined, "queryId required", "queryId");
      need(ev.retailer !== undefined, "retailer required", "retailer");
      need(ev.hasCoupon !== undefined, "hasCoupon required", "hasCoupon");
      need(ev.priceSanityStatus !== undefined, "priceSanityStatus required (null until R1)", "priceSanityStatus");
      break;
    case "coupon_hit":
      need(ev.queryId !== undefined, "queryId required", "queryId");
      need(ev.retailer !== undefined, "retailer required", "retailer");
      need(ev.offerId !== undefined, "offerId required", "offerId");
      break;
  }
});

export type RawEvent = z.input<typeof eventSchema>;

/**
 * REEA-1237 — the page-view beacon schema: a type and nothing else. Zod
 * strips unknown keys by default, so a client that sends extra properties
 * still stores only `{ type: "page_view" }` — that is the no-PII guarantee
 * (AC-5): the aggregate count is the entire persisted fact.
 */
// REEA-1713 — the page-view beacon may carry the explicit human-probe label.
// It is the ONLY extra field allowed on the row (a bounded enum), so the
// no-identifier guarantee is unchanged; the label is a request fact the
// results page already read, not new shopper data.
const pageViewSchema = z.object({
  type: z.literal("page_view"),
  probe: z.enum(["human"]).optional(),
});

/**
 * REEA-1396 — the product-detail page-view beacon schema: a type and nothing
 * else, exactly like `page_view`. Zod strips unknown keys, so a client that
 * sends extra properties still stores only `{ type: "product_view" }` — the
 * aggregate count is the entire persisted fact (AC-5).
 */
const productViewSchema = z.object({ type: z.literal("product_view") });

/**
 * Recovery Plan §5.4 — the server-logged click-out row. The only property is
 * the retailer the shopper left for; the URL, query, position and any id stay
 * out of the stored row (data minimization: a click-out is a count per
 * retailer, not a profile).
 */
const clickOutSchema = z.object({
  type: z.literal("offer_click"),
  retailer: retailerShape,
});

export type EventValidation =
  | { ok: true; event: Omit<FunnelEvent, "id" | "ts"> }
  | { ok: false; error: string };

/** Validate one client-supplied event. Returns a normalized event or a reason. */
export function validateEvent(raw: unknown): EventValidation {
  const funnel = eventSchema.safeParse(raw);
  if (funnel.success) {
    const { type, query, result_count, rank, item_id, outbound_url } = funnel.data;
    // REEA-1255 — share_whatsapp is an aggregate click counter: even if a
    // client sends extra base properties, the stored row keeps only the type.
    if (type === "share_whatsapp") return { ok: true, event: { type } };
    return { ok: true, event: { type, query, result_count, rank, item_id, outbound_url } };
  }
  const v1 = v1EventSchema.safeParse(raw);
  if (v1.success) {
    const {
      type,
      query,
      schema,
      queryId,
      resultCount,
      relatedCount,
      offerId,
      retailer,
      position,
      hasCoupon,
      priceSanityStatus,
    } = v1.data;
    return {
      ok: true,
      event: {
        type,
        query,
        schema,
        queryId,
        resultCount,
        relatedCount,
        offerId,
        retailer,
        position,
        hasCoupon,
        priceSanityStatus,
      },
    };
  }
  // REEA-1237 — the page-view beacon: type only, every other property is
  // stripped so the stored row can never carry a query, id or fingerprint.
  const ctr = pageViewSchema.safeParse(raw);
  if (ctr.success) {
    // REEA-1713 — keep the explicit human-probe label on the stored row; every
    // other property is still stripped.
    return ctr.data.probe === "human"
      ? { ok: true, event: { type: "page_view", probe: "human" } }
      : { ok: true, event: { type: "page_view" } };
  }
  // REEA-1396 — the product-detail page-view beacon, same type-only rule.
  const pdp = productViewSchema.safeParse(raw);
  if (pdp.success) {
    return { ok: true, event: { type: "product_view" } };
  }
  // Recovery Plan §5.4 — the server-logged click-out: retailer only.
  const clickOut = clickOutSchema.safeParse(raw);
  if (clickOut.success) {
    return { ok: true, event: { type: "offer_click", retailer: clickOut.data.retailer } };
  }
  const errors = [
    ...funnel.error.issues,
    ...v1.error.issues,
    ...ctr.error.issues,
    ...pdp.error.issues,
    ...clickOut.error.issues,
  ];
  return { ok: false, error: errors.map((i) => i.message).join("; ") };
}

/** Ingestion payload: a single event or a batch (bounded). */

export function validateEventBatch(
  body: unknown,
): {
  accepted: Omit<FunnelEvent, "id" | "ts">[];
  rejected: number;
} {
  const events = (body as { events?: unknown } | null)?.events;
  const list = Array.isArray(events) ? events : [body];
  const accepted: Omit<FunnelEvent, "id" | "ts">[] = [];
  let rejected = 0;
  for (const item of list.slice(0, MAX_EVENTS_PER_REQUEST)) {
    const res = validateEvent(item);
    if (res.ok) accepted.push(res.event);
    else rejected += 1;
  }
  return { accepted, rejected: rejected + Math.max(0, list.length - MAX_EVENTS_PER_REQUEST) };
}

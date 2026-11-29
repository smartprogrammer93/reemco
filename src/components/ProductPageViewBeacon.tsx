"use client";
/**
 * REEA-1396 — the client product-detail page-view beacon.
 *
 * The results page mounts its own page-view beacon (ResultsPageViewBeacon).
 * The share affordance and the offer CTAs are rendered on the product-detail
 * page too, but the PDP had no beacon at all, so every PDP share click was a
 * numerator-only increment against a denominator that never saw that page.
 * W48 read `share_whatsapp` 170 against `shopper_serves` 24 — a ~7× basis gap
 * explained by exactly this coverage hole (plus the bot-gate asymmetry, now
 * closed by lib/page-view-ack.ts).
 *
 * This fires ONE `product_view` beacon per served product-detail page from the
 * shopper's browser. The server generates a fresh random `serveKey` for every
 * render; one key = one serve, so a client-side re-render never double-fires
 * while a new render (a different product, a refresh) fires again. The key is
 * local memory only — it is not sent with the event.
 *
 * Bot gate: `trackEvents` drops `product_view` for the shared bot/health-check
 * User-Agent predicate (lib/bot-ua.ts), exactly like `page_view`. When the
 * transport reports the beacon was dispatched, the document latches that a
 * shopper page view was counted, so a share click on this page is backed by
 * one (lib/page-view-ack.ts).
 *
 * Non-visual: renders nothing. Fire-and-forget; a lost beacon degrades the
 * aggregate count, never the page.
 */
import { useEffect, useRef } from "react";
import { markPageViewCounted } from "@/lib/page-view-ack";
import { trackEvents } from "@/lib/telemetry";

export default function ProductPageViewBeacon({ serveKey }: { serveKey: string }) {
  // Component-local memory only — no cookie, no localStorage, no session id.
  const firedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!serveKey || firedRef.current === serveKey) return;
    firedRef.current = serveKey;
    // Only latch when the beacon survived the bot gate: a dropped view must
    // not license a share click to be counted.
    if (trackEvents([{ type: "product_view" }])) markPageViewCounted();
  }, [serveKey]);
  return null;
}

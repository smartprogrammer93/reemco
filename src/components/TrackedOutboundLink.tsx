"use client";

import type { ReactNode } from "react";
import { trackEvents, trackEvent } from "@/lib/telemetry";
import { buildFirstResultClick, buildResultClick } from "@/lib/metrics-events";
import { goHrefForOffer } from "@/lib/go";
import { useProbeTag } from "@/components/ProbeProvider";
import { withProbe } from "@/lib/probe-carry";

/**
 * REEA-37 — outbound merchant link that fires an anonymous item_clicked
 * event (query, rank, item_id, outbound_url) on click (AC-2). Navigation is
 * never delayed or blocked; the beacon uses sendBeacon/keepalive fetch.
 *
 * REEA-965 — when a v1 metrics context rides the link (results-page offers;
 * the server render's per-query `queryId` + the card's position), the click
 * ALSO fires the spec-table `result_click` (+ `first_result_click` on the
 * first primary card, position 1) in the same fire-and-forget turn.
 * AC-9: the onClick handler only calls the non-blocking beacon helpers —
 * no await, no navigation delay. Surfaces without a queryId (product detail
 * pages, collection diagnostics) keep the REEA-37 event only. `position` is
 * the card's 1-based primary position (rank + 1) — one card, several offer
 * rows, each row click attributes to the card it renders on. No PII: the
 * only identifier in any payload is the per-query random queryId (AC-8).
 *
 * Recovery Plan §5.4 — a known retailer offer navigates through
 * `/go/<offer>` (server-logged click-out, 302 to the retailer). The beacon
 * above still carries the REAL retailer URL (`outbound_url`), so the
 * page-view-basis CTR is unchanged and the two channels cross-check. An offer
 * whose merchant/host is not in the click-out allowlist keeps its direct
 * link, so adding a retailer can never break a CTA. The URL-borne probe tag
 * rides the `/go/` navigation so the redirect can exclude synthetic traffic.
 */
export default function TrackedOutboundLink({
  href,
  query,
  rank,
  itemId,
  queryId,
  retailer,
  children,
  className,
  style,
}: {
  href: string;
  query: string;
  rank: number;
  itemId: string;
  /** REEA-965 v1 context — present only on results-page offer links. */
  queryId?: string;
  /** The merchant this link leads to (the click's `retailer` property). */
  retailer?: string;
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  const probe = useProbeTag();
  const clickOut = retailer ? goHrefForOffer(retailer, href) : null;
  // The probe tag belongs to OUR navigation: on a click-out it rides the
  // /go/ path (and is stripped before the retailer redirect), on a direct
  // retailer link it is appended to that URL as before.
  const navHref = withProbe(clickOut ?? href, probe);
  return (
    <a
      href={navHref}
      target="_blank"
      /* REEA-1359 / Mizan §3.4 — every outbound retailer CTA is a sponsored
         (affiliate) link and must say so: rel="sponsored noopener". This is the
         ONE outbound-link primitive the shopper surfaces use, so the rel can
         never drift per call site. */
      rel="sponsored noopener"
      className={className}
      style={style}
      onClick={() => {
        // REEA-1078 — a surface with no shopper query (product-detail offer
        // rows, diagnostics) must still count as an offer click: omit the
        // empty query field instead of sending query:"" (which the funnel
        // schema rejected, silently dropping the click).
        const funnel: {
          type: "item_clicked";
          query?: string;
          rank: number;
          item_id: string;
          outbound_url: string;
        } = {
          type: "item_clicked",
          rank,
          item_id: itemId,
          outbound_url: href,
        };
        if (query) funnel.query = query;
        trackEvent(funnel);
        if (queryId && retailer && rank >= 0) {
          const position = rank + 1;
          const events = [buildResultClick({ queryId, offerId: itemId, retailer, position })];
          if (rank === 0) {
            events.push(buildFirstResultClick({ queryId, offerId: itemId, retailer }));
          }
          trackEvents(events);
        }
      }}
    >
      {children}
    </a>
  );
}

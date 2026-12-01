// @vitest-environment jsdom
/**
 * REEA-1237 — the client page-view beacon: exactly one beacon per served
 * results page, no identifier in the event.
 *
 * The smallest proving check for the shopper CTR denominator: mount the
 * beacon the results page renders, then assert (a) one `page_view` per serve,
 * (b) no double-fire on a re-render of the same serve, (c) a new server
 * render (new query / refresh) fires again, and (d) the emitted event carries
 * ONLY the type — no query, no serve key, no session/user id (AC-5) — and is
 * accepted by the same validation the ingestion route runs.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ResultsPageViewBeacon from "@/components/ResultsPageViewBeacon";
import ProductPageViewBeacon from "@/components/ProductPageViewBeacon";
import { validateEvent } from "@/lib/events";
import { hasPageViewBeenCounted, resetPageViewAck } from "@/lib/page-view-ack";
import type { ClientEvent } from "@/lib/telemetry";

const sent: ClientEvent[] = [];

vi.mock("@/lib/telemetry", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/telemetry")>();
  return {
    ...mod,
    // REEA-1396 — the real transport returns whether the beacon was
    // dispatched; the mock reports "sent" for a non-empty batch, which is
    // what the beacons' page-view latch keys on.
    trackEvent: vi.fn((ev: ClientEvent) => {
      sent.push(ev);
      return true;
    }),
    trackEvents: vi.fn((events: ClientEvent[]) => {
      sent.push(...events);
      return events.length > 0;
    }),
  };
});

afterEach(() => {
  cleanup();
  sent.length = 0;
  resetPageViewAck();
  vi.clearAllMocks();
});

describe("REEA-1237 results page-view beacon", () => {
  it("fires exactly one page_view for a served results page", () => {
    render(<ResultsPageViewBeacon serveKey="serve-1" />);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ type: "page_view" });
  });

  it("does not double-fire on a re-render of the SAME serve", () => {
    const { rerender } = render(<ResultsPageViewBeacon serveKey="serve-1" />);
    rerender(<ResultsPageViewBeacon serveKey="serve-1" />);
    rerender(<ResultsPageViewBeacon serveKey="serve-1" />);
    expect(sent.filter((e) => e.type === "page_view")).toHaveLength(1);
  });

  it("fires again when the server render changes (new query or refresh)", () => {
    const { rerender } = render(<ResultsPageViewBeacon serveKey="serve-1" />);
    rerender(<ResultsPageViewBeacon serveKey="serve-2" />);
    expect(sent.filter((e) => e.type === "page_view")).toHaveLength(2);
  });

  it("stores no identifier: the event is the type only, and the route accepts it", () => {
    render(<ResultsPageViewBeacon serveKey="serve-1" />);
    expect(Object.keys(sent[0])).toEqual(["type"]);
    expect(sent[0].type).toBe("page_view");
    expect(validateEvent(sent[0]).ok).toBe(true);
  });

  it("renders nothing and never throws into the page", () => {
    const { container } = render(<ResultsPageViewBeacon serveKey="serve-1" />);
    expect(container.innerHTML).toBe("");
  });

  it("latches that this document counted a page view (REEA-1396)", () => {
    expect(hasPageViewBeenCounted()).toBe(false);
    render(<ResultsPageViewBeacon serveKey="serve-1" />);
    expect(hasPageViewBeenCounted()).toBe(true);
  });

  it("skips page_view for an explicitly labelled probe (REEA-1463)", () => {
    render(<ResultsPageViewBeacon serveKey="serve-1" probe />);
    expect(sent).toHaveLength(0);
    // A probe page must not latch the share counter either: the probe is not a
    // shopper page on either side of the CTR ratio.
    expect(hasPageViewBeenCounted()).toBe(false);
  });
});

describe("REEA-1396 product-detail page-view beacon", () => {
  it("fires exactly one product_view for a served product-detail page", () => {
    render(<ProductPageViewBeacon serveKey="pdp-1" />);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ type: "product_view" });
    // The stored row carries ONLY the type — no query, no id, no session.
    expect(Object.keys(sent[0])).toEqual(["type"]);
    expect(validateEvent(sent[0]).ok).toBe(true);
  });

  it("does not double-fire on a re-render of the SAME serve, fires on a new one", () => {
    const { rerender } = render(<ProductPageViewBeacon serveKey="pdp-1" />);
    rerender(<ProductPageViewBeacon serveKey="pdp-1" />);
    expect(sent.filter((e) => e.type === "product_view")).toHaveLength(1);
    rerender(<ProductPageViewBeacon serveKey="pdp-2" />);
    expect(sent.filter((e) => e.type === "product_view")).toHaveLength(2);
  });

  it("latches a counted page view, so a PDP share click is backed by one", () => {
    expect(hasPageViewBeenCounted()).toBe(false);
    render(<ProductPageViewBeacon serveKey="pdp-1" />);
    expect(hasPageViewBeenCounted()).toBe(true);
  });
});

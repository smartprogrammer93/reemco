// @vitest-environment jsdom
/**
 * REEA-1713 — the human-probe page-view beacon.
 *
 * The amendment's key defect class: if the human label is only read on the
 * server, `n` becomes a serve count and 6,800 weekly prefetches masquerade as
 * shopper sessions. These are the smallest checks that the label rides the
 * BROWSER-EXECUTED page-view event instead:
 *  - a human-probe results page emits one `page_view` carrying `probe: "human"`
 *    (and no other property), and the ingestion schema keeps that label;
 *  - the label beats the bot-UA transport gate for that event, while an
 *    unlabelled page_view is still dropped on a bot UA;
 *  - a synthetic `?probe=1` serve still emits no beacon.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ResultsPageViewBeacon from "@/components/ResultsPageViewBeacon";
import { validateEvent } from "@/lib/events";
import { resetPageViewAck } from "@/lib/page-view-ack";
import type { ClientEvent } from "@/lib/telemetry";

const sent: ClientEvent[] = [];

vi.mock("@/lib/telemetry", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/telemetry")>();
  return {
    ...mod,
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
  vi.restoreAllMocks();
});

describe("REEA-1713 — the human-probe beacon carries the explicit label", () => {
  it("emits one page_view with probe=human for a human-probe serve", () => {
    render(<ResultsPageViewBeacon serveKey="serve-1" humanProbe />);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ type: "page_view", probe: "human" });
    const validated = validateEvent(sent[0]);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.event).toEqual({ type: "page_view", probe: "human" });
    }
  });

  it("still emits no beacon for a synthetic probe serve", () => {
    render(<ResultsPageViewBeacon serveKey="serve-1" probe />);
    expect(sent).toHaveLength(0);
  });

  it("does not tag an ordinary shopper beacon", () => {
    render(<ResultsPageViewBeacon serveKey="serve-1" />);
    expect(sent[0]).toEqual({ type: "page_view" });
  });
});

describe("REEA-1713 — the human label beats the transport bot gate", () => {
  // This file mocks @/lib/telemetry for the component cases; the transport
  // gate itself must be exercised through the REAL module.
  const realTransport = async () =>
    vi.importActual<typeof import("@/lib/telemetry")>("@/lib/telemetry");

  it("dispatches a human-labelled page_view from a bot-ish UA", async () => {
    const { trackEvents } = await realTransport();
    const original = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value: "Googlebot/2.1 (+http://www.google.com/bot.html)",
      configurable: true,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    expect(trackEvents([{ type: "page_view", probe: "human" }])).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    Object.defineProperty(navigator, "userAgent", { value: original, configurable: true });
  });

  it("still drops an unlabelled page_view from a bot-ish UA", async () => {
    const { trackEvents } = await realTransport();
    const original = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value: "Googlebot/2.1 (+http://www.google.com/bot.html)",
      configurable: true,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    expect(trackEvents([{ type: "page_view" }])).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    Object.defineProperty(navigator, "userAgent", { value: original, configurable: true });
  });
});

// @vitest-environment jsdom
/**
 * REEA-1917 item 2 — the phone offer row keeps the store's name and the
 * delivery ETA at 360 px, and the product page carries a sticky store CTA
 * once the buybox has scrolled away.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfferRow } from "@/components/ds/OfferRow";
import { PdpStickyBar } from "@/components/product/PdpStickyBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("phone offer row", () => {
  it("keeps the store name and puts the ETA before the fee", () => {
    const { container } = render(
      <OfferRow
        locale="en"
        store={{ name: "stc Kuwait", tileSrc: "/stores/stc-tile.png" }}
        total={349.9}
        price={349.9}
        delivery={null}
        eta="3 days"
        warranty="unknown"
        payments={["KNET"]}
        stock="in"
        href="/go/token"
      />,
    );
    const mobile = container.querySelector("div.md\\:hidden");
    expect(mobile?.textContent).toContain("stc Kuwait");
    const name = mobile?.querySelector("bdi[dir='auto']");
    expect(name?.className).toContain("min-w-[7ch]");
    // ETA comes before the fee so truncation drops the fee, not the ETA.
    const line = mobile?.textContent ?? "";
    expect(line.indexOf("3 days")).toBeGreaterThan(-1);
    expect(line.indexOf("3 days")).toBeLessThan(line.indexOf("delivery fee at checkout"));
    const warrantyTag = [...(mobile?.querySelectorAll("span") ?? [])].find(
      (el) => el.textContent === "Warranty not stated",
    );
    expect(warrantyTag?.className).toContain("max-w-[9ch]");
  });
});

describe("sticky go-to-store bar", () => {
  it("appears only after the buybox leaves the viewport", () => {
    let callback: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
    class FakeObserver {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        callback = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    document.body.innerHTML = '<div id="buybox"></div>';
    const { container } = render(
      <PdpStickyBar targetId="buybox" price="KD 349.900" href="/go/token" label="Go to store" />,
    );
    expect(container.querySelector("a")).toBeNull();
    act(() => callback?.([{ isIntersecting: false }]));
    const link = screen.getByRole("link", { name: "Go to store" });
    expect(link.getAttribute("href")).toBe("/go/token");
    expect(container.textContent).toContain("KD 349.900");
  });
});

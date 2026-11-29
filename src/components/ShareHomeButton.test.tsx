// @vitest-environment jsdom
/**
 * REEA-1328 — the home surface carries a share control (REEA-1316 measured
 * shareCount=0 on `/`). The anchor is server-rendered with a fully encoded
 * wa.me URL and a non-empty data-share-message, the same contract the results
 * and product controls expose to QA.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import ShareHomeButton from "@/components/ShareHomeButton";

afterEach(cleanup);

describe("ShareHomeButton", () => {
  it("renders the 44px home share anchor with a non-empty EN message", () => {
    const { container } = render(
      <ShareHomeButton locale="en" origin="https://example.test" />,
    );
    const anchor = container.querySelector("[data-share-whatsapp]") as HTMLAnchorElement | null;
    expect(anchor).not.toBeNull();
    expect(anchor?.href).toContain("https://wa.me/?text=");
    expect(anchor?.getAttribute("data-share-message")).toContain("https://example.test/");
    expect(anchor?.className).toContain("rc-share-wa--home");
    expect(anchor?.getAttribute("aria-label")).toBeTruthy();
  });

  it("speaks Arabic on the AR surface", () => {
    const { container } = render(
      <ShareHomeButton locale="ar" origin="https://example.test" />,
    );
    const anchor = container.querySelector("[data-share-whatsapp]");
    expect(anchor?.getAttribute("data-share-message")).toContain("ريمكو");
  });
});

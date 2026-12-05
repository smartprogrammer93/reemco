// @vitest-environment jsdom
/**
 * REEA-1689 — the PARTIAL stamp the degrade path paints above a last-good
 * shelf.
 *
 * The success condition is explicit: the stamp must name the shelf time, the
 * staleness age and the missing lanes, must never claim a fresh collection,
 * and must offer a same-query re-check. It renders nothing on a normal live
 * serve. These pins render the real component against a stamped shelf.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { Suspense, act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh }),
}));

import PartialShelfStamp from "@/components/PartialShelfStamp";
import type { LiveSearchResult } from "@/lib/collect/coverage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  replace.mockReset();
  refresh.mockReset();
});

function shelf(at: string, ageMs: number, missingLanes: string[]): LiveSearchResult {
  return {
    products: [
      {
        productId: "p",
        title: "Panadol",
        brand: "Panadol",
        offers: [],
        coupons: [],
        variations: [],
        alternatives: [],
      },
    ],
    notes: [],
    settled: true,
    collectedAt: at,
    collectedAtEpochMs: Date.parse(at),
    lastGoodShelf: { at, ageMs, missingLanes, reason: "admission" },
  };
}

async function renderStamp(snap: LiveSearchResult) {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <PartialShelfStamp stage={Promise.resolve(snap)} locale="en" />
      </Suspense>,
    );
  });
}

describe("REEA-1689 PARTIAL shelf stamp", () => {
  it("names the shelf time, the staleness age and the missing lanes", async () => {
    await renderStamp(shelf("2026-12-05T20:00:00.000Z", 2 * 60 * 60 * 1000, ["Xcite", "Jarir"]));
    const stamp = document.querySelector('[data-partial-shelf="true"]');
    expect(stamp).not.toBeNull();
    expect(stamp?.getAttribute("data-partial-shelf-at")).toBe("2026-12-05T20:00:00.000Z");
    expect(stamp?.getAttribute("data-partial-shelf-age-s")).toBe(String(2 * 60 * 60));
    expect(stamp?.getAttribute("data-partial-shelf-missing")).toBe("Xcite|Jarir");
    expect(stamp?.getAttribute("data-partial-shelf-reason")).toBe("admission");
    const text = stamp?.textContent ?? "";
    expect(text).toContain("PARTIAL");
    // 20:00Z is 23:00 in Kuwait (UTC+3).
    expect(text).toContain("23:00");
    expect(text).toContain("2h ago");
    expect(text).toContain("Xcite");
    expect(text).toContain("Jarir");
    expect(text).toContain("Check again");
    // Never claims a fresh collection.
    expect(text).toContain("could not refresh");
  });

  it("renders nothing on a normal live serve", async () => {
    await renderStamp({ products: [], notes: [], settled: true });
    expect(document.querySelector('[data-partial-shelf="true"]')).toBeNull();
  });

  it("re-checks the SAME query through the one-shot refresh path", async () => {
    await renderStamp(shelf("2026-12-05T20:00:00.000Z", 60_000, ["Xcite"]));
    const button = screen.getByRole("button", { name: /check again/i });
    expect(button).not.toBeNull();
    // The component reads window.location at click time; jsdom's default URL
    // is http://localhost:3000/, so the replace call must carry the same path
    // (and the `_r` bypass stamp) instead of a bare "/".
    button.click();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(String(replace.mock.calls[0][0])).toContain("_r=");
  });
});

// @vitest-environment jsdom
/**
 * REEA-1657 — 375 PARTIAL strip wrap-point hygiene.
 *
 * The count line used to be one wrapping text run, so the browser could break
 * before a `·` separator and inside a multi-word label. Measured live at
 * 375×812: EN line 2 began `· 12 NO RESPONSE…` and AR line 2 began `يرد`
 * (the `1 لم يرد` label split). This file pins the fix: every segment and its
 * trailing separator is one `.collection-strip-seg` non-breaking unit, the
 * only break opportunity is the span boundary, and the HH:MM stays bound to
 * the last segment. Text content is unchanged (plain spaces), so screen
 * readers and the existing state pins still read the same sentence.
 */
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import CollectionStrip, { countSegments } from "@/components/CollectionStrip";
import type { LiveSearchResult } from "@/lib/collect/coverage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => cleanup());

const COLLECTED = "2026-12-03T17:00:00Z";

function missSnapshot(): LiveSearchResult {
  return {
    products: [],
    notes: [
      { merchant: "Xcite", hits: 0, error: "HTTP 403", errorClass: "http_rejection" },
      { merchant: "Jarir", hits: 5 },
      { merchant: "Eureka", hits: 3 },
      { merchant: "Sultan Center", hits: 2 },
    ],
    settled: false,
    collectedAt: COLLECTED,
  };
}

function segmentsOf(container: HTMLElement): string[] {
  return [...container.querySelectorAll(".collection-strip-seg")].map(
    (el) => el.textContent ?? "",
  );
}

describe("REEA-1657 — count segments never break mid-label or before a separator", () => {
  it("binds each EN segment to its separator and the clock to the last segment", () => {
    const { container } = render(
      <CollectionStrip
        snapshot={missSnapshot()}
        laneTotal={4}
        locale="en"
        missedLanes={["Xcite"]}
      />,
    );
    const count = container.querySelector('[data-collection-count="true"]');
    const segs = segmentsOf(container);
    expect(segs.length).toBeGreaterThan(1);
    // No rendered segment begins with the separator, so no wrapped line can.
    expect(segs.every((s) => !s.startsWith("·"))).toBe(true);
    // Every head segment carries its own trailing separator.
    expect(segs.slice(0, -1).every((s) => s.endsWith(" ·"))).toBe(true);
    // The clock is bound to the MISSING segment, never a lone line.
    expect(segs.at(-1)).toMatch(/^1 MISSING · \d{2}:\d{2}$/);
    // Plain spaces only: the visible/announced sentence is unchanged.
    expect(count?.textContent).toBe(
      "3 CHECKED · 3 ANSWERED · 0 NO RESPONSE · 1 MISSING · 20:00",
    );
  });

  it("keeps the AR labels whole and the clock bound under RTL", () => {
    const { container } = render(
      <CollectionStrip
        snapshot={missSnapshot()}
        laneTotal={4}
        locale="ar"
        missedLanes={["Xcite"]}
      />,
    );
    const segs = segmentsOf(container);
    expect(segs.length).toBeGreaterThan(1);
    expect(segs.every((s) => !s.startsWith("·"))).toBe(true);
    expect(segs.slice(0, -1).every((s) => s.endsWith(" ·"))).toBe(true);
    expect(segs.at(-1)).toMatch(/^1 لم يرد · \d{2}:\d{2}$/);
    // `لم يرد` (MISSING) is one unit, never split into `لم` / `يرد`.
    expect(segs.some((s) => s.includes("لم يرد"))).toBe(true);
  });

  it("does not leave a segment longer than the narrow count box", () => {
    // 239px EN / 267px AR at 375; the longest segment here is
    // `1 MISSING · 20:00` (~17 mono cells), so the nowrap span cannot overflow.
    const { container } = render(
      <CollectionStrip
        snapshot={missSnapshot()}
        laneTotal={4}
        locale="en"
        missedLanes={["Xcite"]}
      />,
    );
    const longest = Math.max(...segmentsOf(container).map((s) => s.length));
    expect(longest).toBeLessThanOrEqual(24);
  });

  it("ships the nowrap binding and the 375 LTR tracking that keeps the 5-segment line in 2 rows", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(
      /\.collection-strip-count \.collection-strip-seg\s*\{[\s\S]*?white-space:\s*nowrap/,
    );
    // A 5-segment PARTIAL line needs 243.2px against the 239.9px column the
    // 58px PARTIAL stamp leaves at 375; the −0.015em LTR tracking is the
    // sub-perceptual shave that keeps it on two 16px rows (measured live).
    expect(css).toMatch(
      /\[dir="ltr"\] \.collection-strip-count \.collection-strip-seg\s*\{[\s\S]*?letter-spacing:\s*-0\.015em/,
    );
  });
});

describe("countSegments helper", () => {
  it("returns the single text run untouched when there is no separator", () => {
    const nodes = countSegments("20 STORES");
    expect(nodes).toHaveLength(1);
  });

  it("binds a two-segment line (all answered / stopped) into one unit", () => {
    const nodes = countSegments("ALL 19 ANSWERED · 06:07");
    expect(nodes).toHaveLength(1);
  });

  it("interleaves a plain space break opportunity between head segments", () => {
    const nodes = countSegments("19 CHECKED · 1 ANSWERED · 18 NO RESPONSE · 1 MISSING · 04:47");
    // head (3) + 3 breakable spaces + bound tail = 7 nodes.
    expect(nodes).toHaveLength(7);
    expect(nodes.filter((n) => typeof n === "string")).toHaveLength(3);
    expect(nodes.filter((n) => typeof n === "string").every((n) => n === " ")).toBe(true);
  });
});

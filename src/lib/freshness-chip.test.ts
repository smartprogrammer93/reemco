import { describe, expect, it } from "vitest";

import { FRESH_CHIP_ALT_RE, FRESH_CHIP_RE } from "./freshness-chip";
import { fill, getStrings } from "./i18n";

// REEA-1092 — /api/health is a blocking deploy gate. Its freshness assertion
// went stale against REEA-1069 AC10 ("Updated just now"), so a healthy Shelf
// build answered 503 and rolled itself back (deploy run 45125867791). This pin
// asserts the matcher against the copy FreshnessBadge actually renders, and
// keeps the duplicate literal in scripts/smoke-check.mjs step 4 in sync.
const en = getStrings("en");

function renderedChip(mins: number): string {
  const label =
    mins === 0
      ? en.freshJustNow
      : mins === 1
        ? en.freshUpdatedMinute
        : fill(en.freshUpdatedMinutes, { n: mins });
  return `<span class="fresh-chip"><span class="fresh-dot" aria-hidden></span>${label}</span>`;
}

describe("REEA-1092 freshness-chip matcher", () => {
  it("matches every age the Shelf UI can render, including just now", () => {
    for (const mins of [0, 1, 4, 59, 120]) {
      const html = renderedChip(mins);
      expect(new RegExp(FRESH_CHIP_RE, "i").test(html), html).toBe(true);
    }
    // Legacy spellings stay accepted so an older artifact never false-fails.
    expect(new RegExp(FRESH_CHIP_RE, "i").test("Verified 2d ago")).toBe(true);
    expect(new RegExp(FRESH_CHIP_RE, "i").test("updated <!-- -->minutes ago")).toBe(true);
    // REEA-1897 — the catalog shelf's coverage line abbreviates the unit.
    expect(new RegExp(FRESH_CHIP_RE, "i").test("170 products · 10 Kuwait stores · updated 6 min ago")).toBe(
      true,
    );
    expect(new RegExp(FRESH_CHIP_RE, "i").test("updated 2 mins ago")).toBe(true);
  });

  it("matches the hour/day copy the catalog shelf actually renders", () => {
    // localizedUpdatedFor renders "updated 1 hr ago" / "updated 2 days ago".
    // A catalog whose newest offer is hours old is still valid (under 48 h),
    // so the deploy gate must not read its honest chip as missing.
    for (const copy of [
      "170 products · 10 Kuwait stores · updated 1 hr ago",
      "updated 23 hr ago",
      "updated 1 day ago",
      "updated 3 days ago",
    ]) {
      expect(new RegExp(FRESH_CHIP_RE, "i").test(copy), copy).toBe(true);
    }
  });

  it("matches the stale and unknown badges", () => {
    expect(new RegExp(FRESH_CHIP_ALT_RE, "i").test(en.staleSuffix)).toBe(true);
    expect(new RegExp(FRESH_CHIP_ALT_RE, "i").test(en.freshUnknown)).toBe(true);
  });

  // The deploy smoke no longer renders the freshness chip (it is a plain HTTP
  // check); /api/health owns the chip matcher on the wire.
});

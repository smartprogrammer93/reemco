/**
 * The webfont budget guard.
 *
 * An Arabic first visit used to fetch eight faces (~194 KB on production): four
 * Arabic weights and four Latin weights. Only the three the design uses
 * (400/600/700) are declared now, so the browser has one fewer face to fetch
 * per family, and the 500 utility renders on the loaded semibold face instead
 * of pulling a fourth file. The Arabic face keeps `display: "optional"` — the
 * CLS fix from REEA-1893 — never `swap`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const layout = readFileSync("src/app/layout.tsx", "utf8");
const theme = readFileSync("src/app/theme.css", "utf8");

describe("webfont weights", () => {
  it("declares only 400/600/700 for the two shopper families", () => {
    expect(layout).not.toContain('weight: ["400", "500", "600", "700"]');
    expect(layout.match(/weight: \["400", "600", "700"\]/g)).toHaveLength(2);
  });

  it("keeps the Arabic face on optional display, never swap", () => {
    const arabic = layout.slice(layout.indexOf("const plexArabic"));
    expect(arabic).toContain('display: "optional"');
    expect(arabic.slice(0, arabic.indexOf("});"))).not.toContain('display: "swap"');
  });

  it("renders the medium utility on the loaded semibold face", () => {
    expect(theme).toMatch(/\.font-medium\s*\{\s*font-weight:\s*600;/);
  });
});

/**
 * Static guard for the brand and chrome v2 header geometry (docs/design/chrome.md).
 *
 * The live measurements are the acceptance gate; this cheap check keeps the
 * stylesheet from drifting back to the rejected v1 bar (inset, boxed icon
 * buttons, a black rule and a desktop hamburger) between live probes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");
const chrome = read("src/app/chrome.css");
const layout = read("src/app/layout.tsx");
const header = read("src/components/chrome/SiteHeader.tsx");

describe("chrome v2 header geometry", () => {
  it("pins one 72px desktop row on the 1200px content grid", () => {
    expect(chrome).toMatch(/\.sc-header-inner \{[\s\S]*?min-block-size: 72px;/);
    expect(chrome).toMatch(/--container-content/);
    expect(chrome).toMatch(/--gutter-desktop/);
  });

  it("uses the hairline separator, not a black rule", () => {
    expect(chrome).toMatch(/\.sc-header \{[\s\S]*?border-block-end: 1px solid var\(--color-line\);/);
  });

  it("stacks brand + 44px search on mobile and hides the nav there", () => {
    expect(chrome).toMatch(/@media \(max-width: 1023px\) \{[\s\S]*?grid-template-areas: "brand utils" "search search";/);
    expect(chrome).toMatch(/@media \(max-width: 1023px\) \{[\s\S]*?\.sc-nav \{\s*display: none;/);
    expect(chrome).toMatch(/\.sc-search \{[\s\S]*?block-size: 44px;/);
  });

  it("shows the hamburger only below 1024 and has no desktop hamburger", () => {
    expect(chrome).toMatch(/\.sc-menu-btn \{\s*display: none;/);
    expect(chrome).toMatch(/@media \(max-width: 1023px\) \{[\s\S]*?\.sc-menu-btn \{\s*display: grid;/);
  });

  it("tightens the tablet-landscape row so the EN search placeholder is not clipped", () => {
    expect(chrome).toMatch(
      /@media \(min-width: 1024px\) and \(max-width: 1099px\) \{[\s\S]*?\.sc-header-inner \{\s*gap: 22px;/,
    );
    expect(chrome).toMatch(
      /@media \(min-width: 1024px\) and \(max-width: 1099px\) \{[\s\S]*?\.sc-nav \{\s*gap: 18px;\s*margin-inline-start: 20px;/,
    );
  });

  it("keeps the header search out of Home and on every other page", () => {
    expect(layout).toContain("SiteHeader");
    expect(layout).not.toContain("HeaderSearch");
    expect(header).toContain('data-search={isHome ? "false" : "true"}');
    expect(header).toMatch(/\{!isHome \? \(/);
    expect(header).toContain('role="search"');
  });
});

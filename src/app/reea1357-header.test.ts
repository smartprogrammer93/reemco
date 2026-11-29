/**
 * REEA-1357 — static guard for the header geometry contract.
 *
 * The live geometry is measured by scripts/reea1357-header-probe.mjs on the
 * served head; this cheap check keeps the stylesheet from regressing to the
 * rejected 109/117px stacked bar between probe runs, and keeps the header
 * search (the row that made the bar grow) out of the layout.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");
const globals = read("src/app/globals.css");
const layout = read("src/app/layout.tsx");
const headerBlock = globals.slice(globals.indexOf("REEA-1357 — HEADER GEOMETRY"));

describe("REEA-1357 header geometry", () => {
  it("pins the bar to exactly 56px at 375 and 64px at >=1024", () => {
    expect(headerBlock).toContain("height: 56px");
    expect(headerBlock).toContain("block-size: 56px");
    expect(headerBlock).toContain("height: 64px");
    expect(headerBlock).toContain("block-size: 64px");
    expect(headerBlock).toContain("box-sizing: border-box");
  });

  it("uses the ink hairline and 40x40 header controls", () => {
    expect(headerBlock).toContain("border-block-end: 1px solid var(--rc-ink)");
    expect(headerBlock).toMatch(
      /\.rc-header-actions \.rc-icon-btn,\s*\.rc-header-actions \.rc-lang-btn \{[\s\S]*?inline-size: 40px;[\s\S]*?block-size: 40px;/,
    );
  });

  it("hides the nav and dateline below 1024 and keeps no header search", () => {
    expect(layout).not.toContain("HeaderSearch");
    expect(layout).not.toMatch(/<header[\s\S]*?<form/);
    expect(headerBlock).toMatch(
      /@media \(max-width: 1023px\) \{\s*\.rc-primary-nav,\s*\.rc-dateline \{\s*display: none;/,
    );
  });

  it("centres the dateline instead of letting flex place it", () => {
    expect(headerBlock).toMatch(
      /\.rc-dateline \{[\s\S]*?position: absolute;[\s\S]*?left: 50%;[\s\S]*?transform: translate\(-50%, -50%\);/,
    );
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1682 — results search submit label containment (CSS pins).
 *
 * REEA-1359 pinned the §4.2 in-flow/sticky search submit to a fixed 44px grid
 * track. The shared 600 14px action font paints the EN label "Search" at
 * ~45px, so the white glyph overflowed the 44px blue pill on both sides
 * (scrollWidth 45 > clientWidth 42) and the outer sliver of the final "h"
 * fell off the painted background — the ticket's "Searc" read. The track is
 * now a 44px FLOOR that grows to the label's max-content, and the label can
 * never wrap inside the pill.
 *
 * These pins fail if a future edit restores the fixed 44px track or drops the
 * no-wrap/min-width floor.
 */
const CSS_PATH = join(process.cwd(), "src/app/globals.css");
const raw = readFileSync(CSS_PATH, "utf8");
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

function blockBody(src: string, openIndex: number): string {
  let depth = 0;
  for (let i = openIndex; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(openIndex + 1, i);
    }
  }
  throw new Error("unbalanced braces in globals.css");
}

const ruleFor = (src: string, selector: string) => {
  const at = src.indexOf(`${selector} {`);
  if (at < 0) return null;
  const open = src.indexOf("{", at);
  return blockBody(src, open);
};

describe("REEA-1682 — search submit pill contains its label", () => {
  it("the submit track is a 44px floor, not a fixed 44px track", () => {
    const body = ruleFor(css, ".rc-sticky-search-form") ?? "";
    expect(body).toContain("grid-template-columns: minmax(0, 1fr) minmax(44px, max-content) auto");
    expect(body).not.toContain("grid-template-columns: minmax(0, 1fr) 44px auto");
  });

  it("the submit keeps its 44px tap floor and cannot wrap its label", () => {
    const body = ruleFor(css, ".rc-sticky-search-submit") ?? "";
    expect(body).toContain("min-inline-size: 44px");
    expect(body).toContain("min-block-size: 44px");
    expect(body).toContain("white-space: nowrap");
  });

  it("the input track still yields space (no horizontal overflow)", () => {
    const body = ruleFor(css, ".rc-sticky-search-form") ?? "";
    expect(body).toContain("min-inline-size: 0");
    const input = ruleFor(css, ".rc-sticky-search-input") ?? "";
    expect(input).toContain("min-inline-size: 0");
  });

  it("≥641 keeps the desktop row hidden (the change is mobile-only)", () => {
    const bodies: string[] = [];
    const marker = "@media (min-width: 641px)";
    for (let from = 0; ; ) {
      const at = css.indexOf(marker, from);
      if (at < 0) break;
      bodies.push(blockBody(css, css.indexOf("{", at)));
      from = at + marker.length;
    }
    const block = bodies.find((b) => b.includes(".rc-results-searchrow")) ?? "";
    expect(block).toContain(".rc-results-searchrow");
    expect(block).toContain(".rc-sticky-search");
    expect(block).toContain("display: none");
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1560 — PDP first-paint footer flash guard.
 *
 * The PDP streams its live collection, so the shell can paint before the offers
 * land. On the served stamp 570cb3747ab3 that shell left `main#main` at 91px,
 * which put the 810px `.rc-footer` inside the first viewport at 375; when the
 * collection arrived the footer was pushed off-screen and layout-shift recorded
 * 0.759-0.767 at 375 / 0.282-0.390 at 1280. The fix is a layout guard, not a
 * style change: `main#main { min-block-size: 100svh }` reserves the first
 * viewport so the footer never paints above the fold, while the settled PDP is
 * already taller than 100svh so final geometry is unchanged.
 *
 * These pins fail if a future edit drops the rule, scopes it behind a media
 * query (desktop flash returns), swaps the viewport unit for a fixed pixel
 * value (breaks the 57/64px header heights), or lets a colour/type/spacing
 * declaration ride along in the guard.
 */
const CSS_PATH = join(process.cwd(), "src/app/globals.css");
const PDP_PATH = join(process.cwd(), "src/app/product/[productId]/page.tsx");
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

/** Brace depth at `index` — 0 means the rule is top-level, not inside @media. */
function depthAt(src: string, index: number): number {
  let depth = 0;
  for (let i = 0; i < index; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
  }
  return depth;
}

describe("REEA-1560 — main reserves the first viewport so the footer never flashes", () => {
  it("declares the guard on main#main at top level", () => {
    const at = css.indexOf("main#main {");
    expect(at, "globals.css is missing `main#main {`").toBeGreaterThanOrEqual(0);
    expect(depthAt(css, at), "the guard must not sit inside a media query").toBe(0);
    const body = blockBody(css, css.indexOf("{", at));
    expect(body).toContain("min-block-size: 100svh");
  });

  it("uses the small-viewport unit, never a fixed pixel height", () => {
    const at = css.indexOf("main#main {");
    const body = blockBody(css, css.indexOf("{", at));
    expect(body).not.toMatch(/min-(block-size|height)\s*:\s*\d+px/);
    expect(body).not.toContain("100vh");
  });

  it("is a layout guard only — no colour, type or spacing declaration", () => {
    const at = css.indexOf("main#main {");
    const body = blockBody(css, css.indexOf("{", at));
    const declarations = body
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => d.split(":")[0].trim());
    expect(declarations).toEqual(["min-block-size"]);
  });

  it("ships on the PDP route (globals.css is imported by the page entry)", () => {
    const pdp = readFileSync(PDP_PATH, "utf8");
    expect(pdp).toContain('import "../../globals.css"');
  });
});

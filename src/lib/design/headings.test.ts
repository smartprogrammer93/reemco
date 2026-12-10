import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1917 item 4 — the heading colour rules must stay in the base layer with
 * zero specificity. They used to be unlayered, which always beats Tailwind's
 * utilities layer, so `text-white` on the teal "Shop by department" heading was
 * silently ignored (measured 2.37:1).
 */
describe("heading colour cascade", () => {
  const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");

  it("declares heading colours through :where inside @layer base", () => {
    expect(css).toContain("@layer base {");
    expect(css).toMatch(/:where\(h1, h2, h3, h4\)\s*\{/);
    expect(css).toMatch(/:where\(h1, h2, h3\)\s*\{/);
  });

  it("has no unlayered bare heading colour rule", () => {
    expect(css).not.toMatch(/(^|\n)h1,\n(?:h2|h3)/);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1592 — PDP first-paint media loading state.
 *
 * The hero photo is in the server HTML but its bytes arrive after first paint;
 * on the pre-fix stamp the frame painted its #FFFFFF ground (an empty white
 * ~320px box) until the photo decoded. These pins keep the deliberate fill in
 * the same reserved box, behind the photo, with no text of its own — the
 * served-stamp visual pass belongs to QA.
 */
const ROOT = process.cwd();
const hero = readFileSync(join(ROOT, "src/components/ProductHero.tsx"), "utf8");
const surfaces = readFileSync(join(ROOT, "src/app/surfaces.css"), "utf8");
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("REEA-1592 — PDP media loading fill", () => {
  it("renders one empty aria-hidden fill before the hero image", () => {
    const fillAt = hero.indexOf('<span className="rc-media-skeleton" aria-hidden />');
    // REEA-1773 — the photo now goes through SafeProductImage so a failed
    // decode swaps to the category glyph instead of leaving an empty box.
    const imageAt = hero.indexOf("<SafeProductImage src={src}", fillAt);
    expect(fillAt).toBeGreaterThan(-1);
    expect(imageAt).toBeGreaterThan(fillAt);
    // The fill carries no copy: the honesty sentence already rides the shell.
    expect(hero.slice(fillAt, fillAt + 48)).not.toMatch(/>[^/]/);
  });

  it("the fill is absolutely positioned in the existing frame box", () => {
    const rule = /\.rc-media-skeleton\s*\{([^}]*)\}/.exec(stripComments(surfaces));
    expect(rule).not.toBeNull();
    const body = rule?.[1] ?? "";
    expect(body).toMatch(/position:\s*absolute/);
    expect(body).toMatch(/inset:\s*0/);
    // Reuses the shipped warm neutral fill token; no new hex/token.
    expect(body).toMatch(/background:\s*var\(--rc-sunken\)/);
    expect(body).toMatch(/animation:\s*rc-sheen/);
  });

  it("the photo paints above the fill", () => {
    expect(stripComments(surfaces)).toMatch(/\.rc-product-media\s*>\s*img\s*\{[^}]*z-index:\s*1/);
  });

  it("reduced motion keeps the fill but drops the sheen", () => {
    expect(stripComments(surfaces)).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.rc-media-skeleton\s*\{[^}]*animation:\s*none/,
    );
  });
});

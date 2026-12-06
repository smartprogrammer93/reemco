/**
 * REEA-1706 — the results page must keep a usable query field at EVERY width.
 *
 * Measured on the served head (c97cfd7) with a real Chromium: at 375 EN/AR,
 * light/dark the in-flow row paints at first (top 89px, prefilled) and the
 * sticky twin appears after the headline scrolls out — correct. At 1280 the
 * same four cases painted ZERO query inputs: `.rc-results-searchrow` and
 * `.rc-sticky-search` were both `display: none` at ≥641 (REEA-1359), and the
 * REEA-1357 header deliberately carries no search. That is the board
 * complaint: "you do one search and then there is no search bar to change the
 * search".
 *
 * These are the cheap pins that keep the desktop affordance from being hidden
 * again, plus the behaviour pins (locale-preserving action, prefilled query,
 * no second clock/locale read) that the live probe cannot run in CI.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import ResultsStickySearch from "@/components/ResultsStickySearch";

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

const mediaBodies = (marker: string) => {
  const bodies: string[] = [];
  for (let from = 0; ; ) {
    const at = css.indexOf(marker, from);
    if (at < 0) break;
    bodies.push(blockBody(css, css.indexOf("{", at)));
    from = at + marker.length;
  }
  return bodies;
};

describe("REEA-1706 — results search row is not hidden on desktop", () => {
  it("no ≥641 block hides the in-flow row or the sticky twin", () => {
    for (const body of mediaBodies("@media (min-width: 641px)")) {
      const hidden = /\.rc-results-searchrow[^{]*\{[^}]*display:\s*none/.test(body);
      expect(hidden).toBe(false);
      const stickyHidden = /\.rc-sticky-search(?![\w-])[^{]*\{[^}]*display:\s*none/.test(body);
      expect(stickyHidden).toBe(false);
    }
  });

  it("the ≥641 sticky twin is fixed and docks under the 56/64px header, below it", () => {
    const blocks = mediaBodies("@media (min-width: 641px)").filter((b) =>
      b.includes('.rc-sticky-search[data-sticky-visible="true"]'),
    );
    expect(blocks.length).toBeGreaterThan(0);
    const body = blocks.join("\n");
    expect(body).toContain("position: fixed");
    expect(body).toMatch(/inset-block-start:\s*57px/);
    expect(body).toMatch(/z-index:\s*15/);
    // The header owns z-index 20 (REEA-1357), so the bar must stay under it.
    expect(css).toMatch(/\.site-header\s*\{[\s\S]*?z-index:\s*20/);
  });

  it("the ≥1024 sticky twin docks at the 64px header edge, not at 0", () => {
    const body = mediaBodies("@media (min-width: 1024px)").find((b) =>
      b.includes('.rc-sticky-search[data-sticky-visible="true"]'),
    );
    expect(body).toMatch(/inset-block-start:\s*64px/);
  });

  it("375 keeps the original top-of-viewport bar (no regression)", () => {
    const base = blockBody(css, css.indexOf('.rc-sticky-search[data-sticky-visible="true"] {'));
    expect(base).toContain("inset-block-start: 0");
    expect(base).toContain("z-index: 25");
  });
});

describe("REEA-1706 — the form keeps the query and the locale", () => {
  const render = (locale: "en" | "ar", query: string) =>
    renderToStaticMarkup(
      <ResultsStickySearch
        query={query}
        locale={locale}
        country={null}
        showOutOfStock={false}
        onSelectCountry={() => {}}
        onToggleStock={() => {}}
        onRefresh={() => {}}
      />,
    );

  it("the one in-flow form posts to the locale-scoped results address", () => {
    const en = render("en", "washing machine");
    expect(en).toContain('action="/results"');
    expect(en).toContain('id="results-flow-q"');
    // REEA-1773 — the sticky bar is a status row, not a duplicate form: it
    // shows the query as text and keeps only the Filters trigger.
    expect(en).not.toContain('id="results-sticky-q"');
    expect(en).toContain('data-sticky-search="true"');
    expect(en).toContain("<bdi>washing machine</bdi>");
    expect(en.match(/<form/g)).toHaveLength(1);

    const ar = render("ar", "غسالة");
    expect(ar).toContain('action="/ar/results"');
    expect(ar).toContain('value="غسالة"');
    // The Arabic page must not fall back to the EN address.
    expect(ar).not.toContain('action="/results"');
  });

  it("renders the same markup twice (no Date.now/Math.random/locale read in render)", () => {
    const a = render("en", "iphone");
    const b = render("en", "iphone");
    expect(a).toBe(b);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1286 — design-system CSS split parity.
 *
 * The results document is gated on first-card paint. With `experimental.inlineCss`
 * the route stylesheet ships once in `<head>` and once per RSC tree (~3x), so
 * every KB in `globals.css` costs ~3 KB ahead of the first card. REEA-1286 split
 * the rules (and the selector-list entries of shared rules) that only the PDP,
 * home, category and static pages render into `surfaces.css`, which those routes
 * import and `/results` does not. Declarations are unchanged; this test pins the
 * split so a future edit cannot quietly put a results selector back into
 * `surfaces.css` (where /results would render it unstyled) or drop an import from
 * a surface that needs it.
 */
const ROOT = process.cwd();
const globals = readFileSync(join(ROOT, "src/app/globals.css"), "utf8");
const surfaces = readFileSync(join(ROOT, "src/app/surfaces.css"), "utf8");

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

function assertBalanced(css: string, label: string) {
  let depth = 0;
  for (const ch of stripComments(css)) {
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth < 0) throw new Error(`unbalanced braces in ${label}`);
    }
  }
  if (depth !== 0) throw new Error(`unbalanced braces in ${label}`);
}

/** Selector text of every rule in a stylesheet, at-rule bodies included. */
function selectorsOf(css: string): string[] {
  const out: string[] = [];
  const src = stripComments(css);
  let i = 0;
  let segStart = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "{") {
      const head = src.slice(segStart, i).trim();
      if (!head.startsWith("@")) out.push(head);
      // skip the block
      let depth = 0;
      for (; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
      i++;
      segStart = i;
    } else if (ch === "}") {
      i++;
      segStart = i;
    } else i++;
  }
  return out;
}

/**
 * The results shelf's own contract. These selectors are rendered by the results
 * document (shelf cards, offer rows, coverage, legend, empty state, filter bar)
 * and must stay in `globals.css`, the only stylesheet /results loads.
 */
const RESULTS_SELECTORS = [
  ".rc-card",
  ".rc-offer-row",
  ".rc-offer-line",
  ".rc-price-block",
  ".rc-price-card",
  ".rc-row-savings",
  ".rc-savings",
  ".rc-status",
  ".rc-legend",
  ".rc-partial",
  ".rc-filter-bar",
  ".rc-results-head",
  ".rc-hidden-escape",
  ".coverage-line",
  ".related-band",
  ".result-card",
  ".empty-state",
  ".rc-share-wa",
  // REEA-1318 — the shelf card renders the copy-failed fallback, so its box
  // must ship with /results (it was left behind in surfaces.css by REEA-1286).
  ".rc-share-wa__fallback",
  ".rc-share-wa__fallback-prompt",
  ".rc-share-wa__fallback-message",
];

/** Surfaces that render the moved rules; each must import surfaces.css. */
const SURFACE_ROUTES = [
  // src/app/page.tsx is deliberately absent: the rebuilt home is
  // design-system-only and ships globals.css alone (REEA-1796).
  "src/app/about/page.tsx",
  "src/app/privacy/page.tsx",
  "src/app/contact/page.tsx",
];

/**
 * The catalog PDP is the design-system component tree (CatalogPdp /
 * CatalogPdpView); none of its classes resolve to a surfaces.css rule. CSS
 * coverage of the served page matched 69 B of that 51 KB sheet, so the route
 * imports globals.css alone — a second render-blocking request bought no style.
 */
const GLOBALS_ONLY_ROUTES = [
  "src/app/product/[productId]/page.tsx",
  "src/app/product/loading.tsx",
];

describe("REEA-1286 — results stylesheet keeps the shelf contract", () => {
  it("both stylesheets are balanced", () => {
    assertBalanced(globals, "globals.css");
    assertBalanced(surfaces, "surfaces.css");
  });

  it("every results-shelf selector stays in globals.css", () => {
    for (const selector of RESULTS_SELECTORS) {
      expect(globals.includes(selector), `globals.css is missing ${selector}`).toBe(true);
    }
  });

  it("no selector in surfaces.css is anchored only on results-owned classes", () => {
    // A selector may only live in surfaces.css when it carries a class /results
    // never renders (an ancestor such as .rc-offers-table, or a state class only
    // OfferCard/ProductHero set). A bare `.rc-card` or `.result-card` there would
    // leave the results shelf unstyled.
    const selectors = selectorsOf(surfaces);
    expect(selectors.length).toBeGreaterThan(50);
    const owned = RESULTS_SELECTORS.map((s) => s.slice(1));
    const pattern = (name: string) => new RegExp(`\\.${name}(?![\\w-])`);
    for (const selector of selectors) {
      const hits = owned.filter((name) => pattern(name).test(selector));
      if (hits.length === 0) continue;
      const otherClasses = [...selector.matchAll(/\.([a-zA-Z_][\w-]*)/g)]
        .map((m) => m[1])
        .filter((name) => !owned.includes(name));
      expect(
        otherClasses.length,
        `surfaces.css selector "${selector}" only names results-owned classes (${hits.join(", ")})`,
      ).toBeGreaterThan(0);
    }
  });

  it("the other-surface rules moved out of globals.css", () => {
    const selectorRe = (selector: string) =>
      new RegExp(`${selector.replace(/\./g, "\\.")}(?![\\w-])`);
    const moved = [
      ".rc-product-hero",
      ".rc-offers-table",
      ".rc-hero",
      ".rc-cat-other",
      ".rc-drop-card",
      ".rc-method-band",
      ".rc-trust-list",
      ".rc-module",
      ".rc-suggestions",
    ];
    for (const selector of moved) {
      expect(selectorRe(selector).test(globals), `globals.css still carries ${selector}`).toBe(false);
      expect(selectorRe(selector).test(surfaces), `surfaces.css is missing ${selector}`).toBe(true);
    }
  });

  it("REEA-1318 — the copy-failed fallback box stays in the results stylesheet", () => {
    // The shelf card renders this <output>, so /results must ship its box;
    // leaving it in surfaces.css made the card fallback `max-inline-size:none`
    // on the served head and clipped 51px of the prompt outside the media.
    for (const selector of [
      ".rc-share-wa__fallback",
      ".rc-share-wa__fallback-prompt",
      ".rc-share-wa__fallback-message",
    ]) {
      expect(globals.includes(selector), `globals.css is missing ${selector}`).toBe(true);
      expect(surfaces.includes(selector), `surfaces.css still carries ${selector}`).toBe(false);
    }
  });

  it("globals.css keeps the tokens, theme map and fonts path", () => {
    expect(globals).toContain("@import \"tailwindcss\"");
    expect(globals).toContain("--rc-canvas");
    expect(globals).toMatch(/:root\[data-theme="dark"\]/);
    expect(globals).toContain(".site-header");
    expect(globals).toContain(".rc-footer");
  });
});

describe("REEA-1286 — route import wiring", () => {
  // Match an actual `import "…css"` statement, not a prose mention in a
  // comment (several files discuss surfaces.css/globals.css without importing
  // it). Position is used to pin the emitted <link> order.
  const importAt = (src: string, file: string) => {
    const match = new RegExp(`^import\\s+["'][^"']*${file.replace(/\./g, "\\.")}["']`, "m").exec(src);
    return match ? match.index : -1;
  };

  it("keeps the build-graph import on the 404 page and /results free of surfaces.css", () => {
    // REEA-1395 — the app sheet is a hashed external asset referenced by a
    // <link>; each route entry imports it directly. The layout must NOT import
    // it (a layout import emits globals before surfaces.css and flips the
    // cascade), and /results must not import surfaces.css or it would ship the
    // other-surface rules again.
    const notFound = readFileSync(join(ROOT, "src/app/not-found.tsx"), "utf8");
    expect(importAt(notFound, "globals.css")).toBeGreaterThan(-1);
    const layout = readFileSync(join(ROOT, "src/app/layout.tsx"), "utf8");
    expect(importAt(layout, "globals.css")).toBe(-1);
    for (const page of ["src/app/results/page.tsx", "src/app/results/loading.tsx"]) {
      const src = readFileSync(join(ROOT, page), "utf8");
      expect(importAt(src, "globals.css"), `${page} must import globals.css`).toBeGreaterThan(-1);
      expect(importAt(src, "surfaces.css"), `${page} must not import surfaces.css`).toBe(-1);
    }
  });

  it("keeps globals.css last on every surface route (cascade order)", () => {
    // The external <link> order follows the import order. globals.css must come
    // after surfaces.css so the three selectors that declare the same property
    // in both sheets resolve exactly as they did when globals was the document
    // <style> (surfaces first, globals last).
    for (const page of SURFACE_ROUTES) {
      const src = readFileSync(join(ROOT, page), "utf8");
      const surfacesAt = importAt(src, "surfaces.css");
      const globalsAt = importAt(src, "globals.css");
      expect(surfacesAt, `${page} must import surfaces.css`).toBeGreaterThan(-1);
      expect(globalsAt, `${page} must import globals.css`).toBeGreaterThan(-1);
      expect(globalsAt, `${page} must import globals.css after surfaces.css`).toBeGreaterThan(surfacesAt);
    }
  });

  it("every surface that renders the moved rules imports surfaces.css", () => {
    for (const page of SURFACE_ROUTES) {
      const src = readFileSync(join(ROOT, page), "utf8");
      expect(importAt(src, "surfaces.css"), `${page} must import surfaces.css`).toBeGreaterThan(-1);
    }
  });

  it("the catalog PDP ships globals.css only", () => {
    for (const page of GLOBALS_ONLY_ROUTES) {
      const src = readFileSync(join(ROOT, page), "utf8");
      expect(importAt(src, "globals.css"), `${page} must import globals.css`).toBeGreaterThan(-1);
      expect(importAt(src, "surfaces.css"), `${page} must not import surfaces.css`).toBe(-1);
    }
  });

  it("the rebuilt home ships the app sheet only", () => {
    const home = readFileSync(join(ROOT, "src/app/page.tsx"), "utf8");
    expect(importAt(home, "globals.css")).toBeGreaterThan(-1);
    expect(importAt(home, "surfaces.css")).toBe(-1);
  });
});

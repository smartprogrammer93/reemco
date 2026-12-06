/* WCAG AA audit for the brand v2 token pairs.
 *
 *   node docs/design/mockups/chrome/contrast.mjs
 *
 * Reads docs/design/theme.css, measures every documented text/background pair
 * in light and dark with the WCAG 2.1 relative-luminance formula, prints a
 * table, and exits non-zero if a body-text pair is under 4.5:1 or a UI
 * boundary is under 3:1. No dependencies.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const cssPath = path.resolve(here, "../../theme.css");
const css = await readFile(cssPath, "utf8");

function block(source, marker) {
  const at = source.indexOf(marker);
  if (at === -1) throw new Error(`missing block: ${marker}`);
  const open = source.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`unbalanced block: ${marker}`);
}

function tokens(source) {
  const out = {};
  for (const m of source.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2];
  return out;
}

const light = tokens(block(css, "@theme"));
const dark = { ...light, ...tokens(block(css, ".dark {")) };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const f = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a, b) => {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

/* [label, foreground token, background token, minimum ratio] */
const pairs = [
  ["Body text on page", "ink", "canvas", 4.5],
  ["Secondary text on page", "ink-muted", "canvas", 4.5],
  ["Helper text on page", "ink-subtle", "canvas", 4.5],
  ["Body text on card", "ink", "surface", 4.5],
  ["Secondary text on card", "ink-muted", "surface", 4.5],
  ["Link / primary on card", "primary", "surface", 4.5],
  ["Primary button label", "on-primary", "primary", 4.5],
  ["Accent text on page", "accent-ink", "surface", 4.5],
  ["Deal CTA label", "on-accent", "accent", 4.5],
  ["Deal text on deal tint", "deal-600", "deal-50", 4.5],
  ["Warning text on warning tint", "warning-600", "warning-50", 4.5],
  ["Error text on error tint", "danger-600", "danger-50", 4.5],
  ["Footer link", "footer-muted", "footer", 4.5],
  ["Footer body text", "ink", "footer", 4.5],
  ["Input / chip boundary", "line-strong", "surface", 3],
  ["Input / chip boundary on page", "line-strong", "canvas", 3],
];

let failures = 0;
const rows = [];
for (const theme of ["light", "dark"]) {
  const set = theme === "light" ? light : dark;
  for (const [label, fg, bg, min] of pairs) {
    const a = set[fg];
    const b = set[bg];
    if (!a || !b) {
      rows.push({ theme, label, a, b, r: null, min, pass: false });
      failures++;
      continue;
    }
    const r = ratio(a, b);
    const pass = r >= min;
    if (!pass) failures++;
    rows.push({ theme, label, a, b, r, min, pass });
  }
}

console.log("| Theme | Pair | Foreground | Background | Ratio | Min | Result |");
console.log("|---|---|---|---|---|---|---|");
for (const r of rows) {
  console.log(
    `| ${r.theme} | ${r.label} | ${r.a ?? "-"} | ${r.b ?? "-"} | ${r.r ? r.r.toFixed(2) : "-"} | ${r.min}:1 | ${r.pass ? "PASS" : "FAIL"} |`,
  );
}
console.log(`\nSUMMARY: ${rows.length} pairs measured, ${failures} below the minimum`);
process.exit(failures === 0 ? 0 : 1);

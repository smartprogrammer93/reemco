/**
 * REEA-1363 — static guard for the token/type/radius/status contract.
 *
 * The live measurements are the acceptance gate; this cheap check keeps the
 * §7 alias map, the closed type scale, the 0/2px radii and the per-status
 * fills from drifting between live probes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
const surfaces = readFileSync(path.join(process.cwd(), "src/app/surfaces.css"), "utf8");

describe("REEA-1363 G-01a — §7 token aliases", () => {
  const aliases = [
    "--rc-paper",
    "--rc-sunken",
    "--rc-ink-2",
    "--rc-brand",
    "--rc-brand-deep",
    "--rc-brand-tint",
    "--rc-brand-fill",
    "--rc-verified",
    "--rc-verified-bg",
    "--rc-warn",
    "--rc-warn-bg",
    "--rc-stale",
    "--rc-stale-bg",
    "--rc-save",
    "--rc-danger",
    "--rc-danger-bg",
  ];

  it("declares every brief token name", () => {
    for (const name of aliases) expect(css).toContain(`${name}:`);
  });

  it("ships the dark brand/tint/fill overrides the acceptance names", () => {
    expect(css).toMatch(/--rc-brand:\s*#8FA2FF/);
    expect(css).toMatch(/--rc-brand-tint:\s*#1B2340/);
    expect(css).toMatch(/--rc-brand-fill:\s*#3D4EFF/);
    // The light lavender tint must not survive into dark (1.01:1 case).
    expect(css).toMatch(/--rc-primary-tint:\s*var\(--rc-dark-primary-tint\)/);
  });
});

describe("REEA-1363 G-03 — closed type scale", () => {
  it("display/hero price snap to 34/40 mobile and 52 desktop", () => {
    expect(css).toMatch(/--rc-text-display:\s*700 34px\/34px/);
    expect(css).toMatch(/--rc-text-price:\s*700 40px\/40px/);
    expect(css).toMatch(/@media \(min-width: 1024px\)\{[\s\S]*?--rc-text-display:\s*700 52px\/52px/);
    expect(css).toMatch(/--rc-text-price:\s*700 52px\/52px/);
  });

  it("keeps AR headings at a >=1.35 line ratio", () => {
    expect(css).toMatch(/\[dir="rtl"\] \.rc-results-head h1 \{\s*font: 600 40px\/54px/);
  });
});

describe("REEA-1363 G-06 — radii", () => {
  it("savings chip and offer rows are 0/2px, never 4/6px", () => {
    expect(css).toMatch(/\.rc-savings \{[\s\S]*?border-radius: var\(--rc-radius-control\)/);
    expect(css).not.toContain("border-radius: 6px");
    expect(surfaces).not.toContain("border-radius: 8px");
  });
});

describe("REEA-1363 G-05/G-12 — status fills", () => {
  it("gives verified/warn/stale their own fills and ink", () => {
    expect(css).toMatch(/\.rc-status\.is-verified \{\s*background: var\(--rc-verified-bg\)/);
    expect(css).toMatch(/\.rc-status\.is-unverified \{\s*background: var\(--rc-warn-bg\)/);
    expect(css).toMatch(/\.rc-status\.is-stale \{\s*background: var\(--rc-stale-bg\)/);
  });
});

describe("REEA-1363 N-06 — footer geometry", () => {
  it("uses 24px at 375 and 48px at 1280", () => {
    expect(css).toMatch(/\.rc-footer \{[\s\S]*?padding-block: 24px/);
    expect(css).toMatch(/@media \(min-width: 1024px\)\{\s*\.rc-footer \{\s*padding-block: 48px/);
    expect(css).toMatch(/\.rc-disclosure \{[\s\S]*?font: 400 12px\/1\.6/);
  });
});

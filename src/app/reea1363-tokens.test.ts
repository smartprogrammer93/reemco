/**
 * REEA-1363 — static guard for the Mizan Warm v1 token/type/radius contract.
 *
 * The live measurements are the acceptance gate; this cheap check keeps the
 * warm token sheet, the 12px shopper type floor, the warm radii and the
 * per-status fills from drifting between live probes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
const surfaces = readFileSync(path.join(process.cwd(), "src/app/surfaces.css"), "utf8");

describe("REEA-1363 — Mizan Warm v1 palette and §7 aliases", () => {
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

  it("declares every §7 token name", () => {
    for (const name of aliases) expect(css).toContain(`${name}:`);
  });

  it("ships the warm paper and dark brand/tint/fill values", () => {
    expect(css).toMatch(/--rc-bg:\s*#FBF7F0/);
    expect(css).toMatch(/--rc-canvas:\s*var\(--rc-bg\)/);
    expect(css).toMatch(/--rc-brand:\s*#5B6CFF/);
    expect(css).toMatch(/--rc-brand-tint:\s*#23284F/);
    expect(css).toMatch(/--rc-brand-fill:\s*#5B6CFF/);
    expect(css).toMatch(/--rc-primary-tint:\s*#23284F/);
  });
});

describe("REEA-1363 — 12px shopper type floor", () => {
  it("uses the Mizan Warm type sheet", () => {
    expect(css).toMatch(/--rc-text-display:\s*700 clamp\(30px,3\.2vw,40px\)/);
    expect(css).toMatch(/--rc-text-h1:\s*700 clamp\(26px,2\.4vw,30px\)/);
    expect(css).toMatch(/--rc-text-price:\s*700 clamp\(34px,3\.6vw,44px\)/);
    expect(css).toMatch(/--rc-text-price-card:\s*700 clamp\(30px,3vw,38px\)/);
    expect(css).toMatch(/--rc-text-meta:\s*400 12px\/1\.4/);
  });

  it("has no shopper font below 12px in either sheet", () => {
    const below = /font:\s*\d{3}\s+(?:8|9|10|11)px|font-size:\s*(?:8|9|10|11)px/;
    expect(below.test(css), "globals.css has a <12px font").toBe(false);
    expect(below.test(surfaces), "surfaces.css has a <12px font").toBe(false);
  });
});

describe("REEA-1363 — warm radii", () => {
  it("uses 12/14/8/8/10, never 0 or 4/6px on the warm surfaces", () => {
    expect(css).toMatch(/--rc-radius-card:\s*12px/);
    expect(css).toMatch(/--rc-radius-panel:\s*14px/);
    expect(css).toMatch(/--rc-radius-row:\s*8px/);
    expect(css).toMatch(/--rc-radius-chip:\s*8px/);
    expect(css).toMatch(/--rc-radius-image:\s*10px/);
    expect(css).not.toContain("border-radius: 6px");
    expect(surfaces).not.toContain("border-radius: 8px");
  });
});

describe("REEA-1363 — status fills", () => {
  it("gives verified/warn/stale their own warm fills and ink", () => {
    expect(css).toMatch(/\.rc-status\.is-verified \{\s*background: var\(--rc-verified-bg\)/);
    expect(css).toMatch(/\.rc-status\.is-unverified \{\s*background: var\(--rc-warn-bg\)/);
    expect(css).toMatch(/\.rc-status\.is-stale \{\s*background: var\(--rc-stale-bg\)/);
  });
});

describe("REEA-1363 — footer geometry", () => {
  it("uses 24px at 375 and 48px at 1280", () => {
    expect(css).toMatch(/\.rc-footer \{[\s\S]*?padding-block: 24px/);
    expect(css).toMatch(/@media \(min-width: 1024px\)\{\s*\.rc-footer \{\s*padding-block: 48px/);
    expect(css).toMatch(/\.rc-colophon-brand \.rc-disclosure\{[\s\S]*?font:400 13px\/1\.6/);
  });
});

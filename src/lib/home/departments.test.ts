/**
 * Pins the department tile art contract for the home grid (departments plan
 * D1/D2): eight symbols in one sprite, under the home-page weight budget, with
 * no text baked into the art and the committed contact sheet on disk.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const DESIGN = path.join(process.cwd(), "docs", "design");
const SPRITE = path.join(process.cwd(), "public", "design", "departments", "departments.svg");
const SYMBOL_IDS = [
  "dept-electronics",
  "dept-home",
  "dept-fashion",
  "dept-beauty",
  "dept-grocery",
  "dept-pharmacy",
  "dept-toys",
  "dept-deals",
];

describe("department tile art — sprite contract", () => {
  const svg = readFileSync(SPRITE, "utf8");

  it("ships exactly the seven departments and the Deals tile", () => {
    expect([...svg.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1])).toEqual(SYMBOL_IDS);
  });

  it("stays inside the 25 KB home-page weight gate", () => {
    expect(statSync(SPRITE).size).toBeLessThanOrEqual(25 * 1024);
  });

  it("draws on the 64 px grid with no text or raster in the art", () => {
    for (const id of SYMBOL_IDS) {
      expect(svg).toContain(`<symbol id="${id}" viewBox="0 0 64 64">`);
    }
    expect(svg).not.toMatch(/<text|<tspan|<image|<script/);
  });

  it("is self-contained (no gradients, filters or external references)", () => {
    expect(svg).not.toMatch(/url\(|<filter|<image/);
  });
});

describe("department tile art — evidence", () => {
  it("commits the contact sheet at 1440 EN and 375 AR", () => {
    for (const file of [
      "departments-contact-sheet.html",
      "departments-contact-sheet-1440-en.png",
      "departments-contact-sheet-375-ar.png",
      "render-contact-sheet.mjs",
    ]) {
      expect(existsSync(path.join(DESIGN, file))).toBe(true);
    }
  });
});

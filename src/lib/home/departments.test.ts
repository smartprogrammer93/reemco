/**
 * Pins the department tile art contract for the home grid (departments plan
 * D1/D2): eight symbols in one sprite, under the 40 KB budget, readable at
 * 72/120 px on light and dark, with no text baked into the art. The contact
 * sheet and the renderer are committed next to the sprite.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const DESIGN = path.join(process.cwd(), "docs", "design");
const SPRITE = path.join(process.cwd(), "public", "design", "departments", "departments.svg");
const COMPONENT = path.join(process.cwd(), "src", "components", "ds", "DepartmentArt.tsx");
const SYMBOL_IDS = [
  "dept-art-electronics",
  "dept-art-home-furniture",
  "dept-art-fashion",
  "dept-art-beauty-care",
  "dept-art-groceries",
  "dept-art-pharmacy-health",
  "dept-art-toys",
  "dept-art-deals",
];

describe("department tile art — sprite contract", () => {
  const svg = readFileSync(SPRITE, "utf8");

  it("ships exactly the seven departments and the Deals tile", () => {
    expect([...svg.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1])).toEqual(SYMBOL_IDS);
  });

  it("stays inside the 40 KB budget", () => {
    expect(statSync(SPRITE).size).toBeLessThanOrEqual(40 * 1024);
  });

  it("draws on the 120 px grid with no text or raster in the art", () => {
    for (const id of SYMBOL_IDS) {
      expect(svg).toContain(`<symbol id="${id}" viewBox="0 0 120 120">`);
    }
    expect(svg).not.toMatch(/<text|<tspan|<image|<script/);
  });

  it("is self-contained (no gradients, filters or external references)", () => {
    expect(svg).not.toMatch(/url\(|<filter|<image/);
  });

  it("is the same file the component inlines", () => {
    const component = readFileSync(COMPONENT, "utf8");
    expect(component).toContain("departments.svg");
    expect(component).toContain('viewBox="0 0 120 120"');
  });
});

describe("department tile art — evidence", () => {
  it("commits the light/dark contact sheet at 1440 EN and 375 AR", () => {
    for (const file of [
      "departments-contact-sheet.html",
      "departments-contact-sheet-1440-en.png",
      "departments-contact-sheet-375-ar.png",
      "render-contact-sheet.mjs",
    ]) {
      expect(existsSync(path.join(DESIGN, file))).toBe(true);
    }
  });

  it("the contact sheet covers 72/120 px on light and dark", () => {
    const html = readFileSync(path.join(DESIGN, "departments-contact-sheet.html"), "utf8");
    for (const text of ["72 px", "120 px", "light", "dark"]) {
      expect(html.toLowerCase()).toContain(text.toLowerCase());
    }
  });
});

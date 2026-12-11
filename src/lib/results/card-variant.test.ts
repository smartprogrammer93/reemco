import { describe, expect, it } from "vitest";
import { disambiguateCardTitles, type CardTitleSource } from "./card-variant";

/**
 * The results grid must never paint two cards with the same visible title and
 * image. These pin the one live case (five Greenland Pro MS colour/device rows
 * that share a cleaned title) and the escalation path that keeps the rule true
 * for any answer.
 */

const GREENLAND: CardTitleSource[] = [
  {
    id: "clear-17-pro",
    title: "Dbramante1928 Greenland Pro Ms",
    rawTitle: "dbramante1928 Greenland Pro MS - iPhone 18 Pro/iPhone 17 Pro - Clear",
    store: "Xcite",
  },
  {
    id: "clear-17-pro-code",
    title: "Dbramante1928 Greenland Pro Ms",
    rawTitle:
      "dbramante1928 Greenland Pro MS - iPhone 18 Pro/iPhone 17 Pro - Clear GP63CL006747",
    store: "Xcite",
  },
  {
    id: "glacier-17-pro-max",
    title: "Dbramante1928 Greenland Pro Ms",
    rawTitle:
      "dbramante1928 Greenland Pro MS - iPhone 18 Pro Max/iPhone 17 Pro Max - Glacier GP69PLBU6769",
    store: "Xcite",
  },
  {
    id: "clear-17-pro-max",
    title: "Dbramante1928 Greenland Pro Ms",
    rawTitle:
      "dbramante1928 Greenland Pro MS - iPhone 18 Pro Max/iPhone 17 Pro Max - Clear GP69CL006749",
    store: "Xcite",
  },
  {
    id: "night-black-17-pro-max",
    title: "Dbramante1928 Greenland Pro Ms",
    rawTitle:
      "dbramante1928 Greenland Pro MS - iPhone 18 Pro Max/iPhone 17 Pro Max - Night Black GP69NIBL6745",
    store: "Xcite",
  },
];

describe("disambiguateCardTitles", () => {
  it("makes the five Greenland variants distinguishable by colour/device", () => {
    const resolved = disambiguateCardTitles(GREENLAND);
    const titles = [...resolved.values()].map((entry) => entry.title);
    expect(new Set(titles).size).toBe(GREENLAND.length);
    for (const title of titles) expect(title.startsWith("Dbramante1928 Greenland Pro Ms · ")).toBe(true);
    // Every card shows its own colourway token, never the bare model head.
    const chips = [...resolved.values()].map((entry) => entry.variantChip);
    expect(chips).toEqual([
      "Clear",
      "Clear GP63CL006747",
      "Glacier GP69PLBU6769",
      "Clear GP69CL006749",
      "Night Black GP69NIBL6745",
    ]);
    for (const chip of chips) expect(chip).toBeTruthy();
  });

  it("leaves a card whose title is already unique untouched", () => {
    const resolved = disambiguateCardTitles([
      {
        id: "phone",
        title: "Apple iPhone 17 Pro 256 GB",
        rawTitle: "Apple iPhone 17 Pro 256 GB Deep Blue",
      },
    ]);
    expect(resolved.get("phone")).toEqual({ title: "Apple iPhone 17 Pro 256 GB" });
  });

  it("escalates past a shared colourway to the device target", () => {
    const resolved = disambiguateCardTitles([
      {
        id: "pro",
        title: "Dbramante Greenland Pro Ms",
        rawTitle: "dbramante Greenland Pro MS - iPhone 17 Pro - Clear",
      },
      {
        id: "pro-max",
        title: "Dbramante Greenland Pro Ms",
        rawTitle: "dbramante Greenland Pro MS - iPhone 17 Pro Max - Clear",
      },
    ]);
    const titles = [...resolved.values()].map((entry) => entry.title);
    expect(new Set(titles).size).toBe(2);
  });

  it("uses the retailer's colour clause for a shared phone model", () => {
    const resolved = disambiguateCardTitles([
      {
        id: "blue",
        title: "Apple iPhone 17 Pro Max 1 TB",
        rawTitle:
          'Apple iPhone 17 Pro Max - 1 TB / Deep Blue / 5G / 6.9" / Middle East Version',
      },
      {
        id: "orange",
        title: "Apple iPhone 17 Pro Max 1 TB",
        rawTitle:
          "Apple iPhone 17 Pro Max - 1 TB / Cosmic Orange / Nano Physical SIM + E-Sim",
      },
    ]);
    expect(resolved.get("blue")?.variantChip).toBe("Deep Blue");
    expect(resolved.get("orange")?.variantChip).toBe("Cosmic Orange");
    expect(resolved.get("blue")?.title).not.toContain("Middle East Version");
  });

  it("adds the distinguishing clause when two rows share a colourway", () => {
    const resolved = disambiguateCardTitles([
      {
        id: "sim",
        title: "Apple iPhone 17 Pro Max 2 TB",
        rawTitle:
          "Apple iPhone 17 Pro Max - 2 TB / Cosmic Orange / Nano Physical SIM + E-Sim",
      },
      {
        id: "5g",
        title: "Apple iPhone 17 Pro Max 2 TB",
        rawTitle: 'Apple iPhone 17 Pro Max - 2 TB / Cosmic Orange / 5G / 6.9" / Middle East Version',
      },
    ]);
    expect(resolved.get("sim")?.variantChip).toBe(
      "Cosmic Orange · Nano Physical SIM + E-Sim",
    );
    expect(resolved.get("5g")?.variantChip).toBe("Cosmic Orange · 5G");
  });

  it("never appends a unit or boolean from a space-separated title", () => {
    const resolved = disambiguateCardTitles([
      {
        id: "space",
        title: "Apple iPhone 17 Pro Max 1 TB",
        rawTitle:
          "Apple iPhone 17 Pro Max 6.9 Inch 1 TB 5G Cosmic Orange 6.9 inches Yes",
      },
      {
        id: "slash",
        title: "Apple iPhone 17 Pro Max 1 TB",
        rawTitle:
          "Apple iPhone 17 Pro Max - 1 TB / Cosmic Orange / Nano Physical SIM + E-Sim",
      },
    ]);
    // The space-separated row's own colour window wins, not its "inches Yes"
    // tail; both rows still stay distinguishable.
    const spaceChip = resolved.get("space")?.variantChip;
    expect(spaceChip).toContain("Cosmic Orange");
    expect(spaceChip).not.toMatch(/inches|Yes/i);
    expect(resolved.get("slash")?.variantChip).not.toBe(spaceChip);
    expect(new Set([...resolved.values()].map((entry) => entry.title)).size).toBe(2);
  });

  it("reads the colour from a space-separated attribute list", () => {
    const resolved = disambiguateCardTitles([
      {
        id: "space",
        title: "Apple iPhone 17 Pro Max 1 TB",
        rawTitle: "Apple iPhone 17 Pro Max 6.9 Inch 1 TB 5G Cosmic Orange",
      },
      {
        id: "slash",
        title: "Apple iPhone 17 Pro Max 1 TB",
        rawTitle:
          "Apple iPhone 17 Pro Max - 1 TB / Cosmic Orange / Nano Physical SIM + E-Sim",
      },
    ]);
    const chips = [resolved.get("space")?.variantChip, resolved.get("slash")?.variantChip];
    expect(new Set(chips).size).toBe(2);
    for (const chip of chips) expect(chip).toContain("Cosmic Orange");
  });

  it("keeps two Night Black colourways apart by their model code", () => {
    const resolved = disambiguateCardTitles([
      {
        id: "night-pro",
        title: "Dbramante1928 Greenland Pro Ms",
        rawTitle:
          "dbramante1928 Greenland Pro MS - iPhone 18 Pro/iPhone 17 Pro - Night Black GP63NIBL6743",
      },
      {
        id: "night-pro-max",
        title: "Dbramante1928 Greenland Pro Ms",
        rawTitle:
          "dbramante1928 Greenland Pro MS - iPhone 18 Pro Max/iPhone 17 Pro Max - Night Black GP69NIBL6745",
      },
    ]);
    expect(resolved.get("night-pro")?.variantChip).toBe("Night Black GP63NIBL6743");
    expect(resolved.get("night-pro-max")?.variantChip).toBe("Night Black GP69NIBL6745");
  });

  it("falls back to the store when two rows share every title token", () => {
    const resolved = disambiguateCardTitles([
      { id: "a", title: "Anker Power Bank", rawTitle: "Anker Power Bank", store: "Xcite" },
      { id: "b", title: "Anker Power Bank", rawTitle: "Anker Power Bank", store: "Eureka" },
    ]);
    expect(resolved.get("a")?.title).toBe("Anker Power Bank · Xcite");
    expect(resolved.get("b")?.title).toBe("Anker Power Bank · Eureka");
  });
});

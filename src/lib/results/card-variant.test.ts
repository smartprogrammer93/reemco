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

  it("falls back to the store when two rows share every title token", () => {
    const resolved = disambiguateCardTitles([
      { id: "a", title: "Anker Power Bank", rawTitle: "Anker Power Bank", store: "Xcite" },
      { id: "b", title: "Anker Power Bank", rawTitle: "Anker Power Bank", store: "Eureka" },
    ]);
    expect(resolved.get("a")?.title).toBe("Anker Power Bank · Xcite");
    expect(resolved.get("b")?.title).toBe("Anker Power Bank · Eureka");
  });
});

/**
 * The in-process shelves that are keyed by shopper input must not grow with
 * it. These pin the eviction policy itself; the two shelves that use it
 * (search chip counts, the deals API's limit/floor/category) are wired to it
 * so a crawler can never mint an unbounded number of entries on the one
 * process that serves shoppers.
 */
import { describe, expect, it } from "vitest";
import { boundedSet } from "./bounded-cache";

describe("boundedSet", () => {
  it("evicts the oldest entry once the cap is exceeded", () => {
    const shelf = new Map<string, { at: number }>();
    boundedSet(shelf, "a", { at: 1 }, 2);
    boundedSet(shelf, "b", { at: 2 }, 2);
    expect(shelf.size).toBe(2);
    boundedSet(shelf, "c", { at: 3 }, 2);
    expect(shelf.size).toBe(2);
    expect(shelf.has("a")).toBe(false);
    expect(shelf.has("b")).toBe(true);
    expect(shelf.has("c")).toBe(true);
  });

  it("stays at the cap under a burst of distinct keys", () => {
    const shelf = new Map<string, { at: number }>();
    for (let i = 0; i < 500; i += 1) boundedSet(shelf, `q-${i}`, { at: i }, 50);
    expect(shelf.size).toBe(50);
    // The newest working set survives; the first 450 keys are gone.
    expect(shelf.has("q-499")).toBe(true);
    expect(shelf.has("q-0")).toBe(false);
  });

  it("keeps a refreshed key", () => {
    const shelf = new Map<string, { at: number }>();
    boundedSet(shelf, "hot", { at: 1 }, 1);
    boundedSet(shelf, "hot", { at: 10 }, 1);
    boundedSet(shelf, "cold", { at: 2 }, 1);
    expect(shelf.size).toBe(1);
    // "hot" is the newest entry, so the colder one is the one evicted.
    expect(shelf.has("hot")).toBe(true);
  });
});

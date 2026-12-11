import { describe, expect, it } from "vitest";
import type { CatalogDb } from "@/lib/catalog/db";
import { cachedSearchCatalog } from "./search-memo";

/** A catalog that counts the statements it was handed and answers no rows. */
function countingDb(): { db: CatalogDb; count: () => number } {
  let queries = 0;
  const db = {
    async query() {
      queries += 1;
      return { rows: [] };
    },
    async exec() {},
    async transaction<T>(fn: (scoped: CatalogDb) => Promise<T>) {
      return fn(db as unknown as CatalogDb);
    },
    async close() {},
  } as unknown as CatalogDb;
  return { db, count: () => queries };
}

describe("catalog search memo", () => {
  it("answers the same scope from this process without another read", async () => {
    const { db, count } = countingDb();
    const now = new Date("2026-12-06T12:00:00Z");
    const first = await cachedSearchCatalog(db, { query: "rice 5kg", now });
    const afterFirst = count();
    expect(afterFirst).toBeGreaterThan(0);
    const second = await cachedSearchCatalog(db, { query: "rice 5kg", now: new Date("2026-12-06T12:00:30Z") });
    // The second answer is the memo's: no statement ran, and the published
    // timings say so instead of replaying the first request's cost.
    expect(count()).toBe(afterFirst);
    expect(second.total).toBe(first.total);
    expect(second.timings.candidatesMs).toBe(0);
    expect(second.timings.totalMs).toBeLessThan(first.timings.totalMs + 1);
  });

  it("does not answer a different scope from the first answer", async () => {
    const { db, count } = countingDb();
    const now = new Date("2026-12-06T12:00:00Z");
    await cachedSearchCatalog(db, { query: "rice 5kg", now });
    const afterRice = count();
    await cachedSearchCatalog(db, { query: "perfume", now });
    expect(count()).toBeGreaterThan(afterRice);
    await cachedSearchCatalog(db, { query: "rice 5kg", now, dept: "groceries" });
    expect(count()).toBeGreaterThan(afterRice);
  });

  it("keeps each database's memo apart", async () => {
    const a = countingDb();
    const b = countingDb();
    const now = new Date("2026-12-06T12:00:00Z");
    await cachedSearchCatalog(a.db, { query: "rice 5kg", now });
    const before = b.count();
    await cachedSearchCatalog(b.db, { query: "rice 5kg", now });
    expect(b.count()).toBeGreaterThan(before);
  });
});

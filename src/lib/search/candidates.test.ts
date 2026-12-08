import { describe, expect, it } from "vitest";
import type { CatalogDb } from "@/lib/catalog/db";
import { exactCandidateRows } from "./candidates";
import { buildSearchQuery } from "./query";

/** A catalog that records the SQL it was handed and answers no rows. */
function recorder(): { db: CatalogDb; sql: () => string; params: () => unknown[] } {
  let lastSql = "";
  let lastParams: unknown[] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      lastSql = sql;
      lastParams = params;
      return { rows: [] };
    },
    async exec() {},
    async transaction<T>(fn: (scoped: CatalogDb) => Promise<T>) {
      return fn(db as unknown as CatalogDb);
    },
    async close() {},
  } as unknown as CatalogDb;
  return { db, sql: () => lastSql, params: () => lastParams };
}

describe("exact candidate lookup", () => {
  it("does not probe product identities for a query with no model code", async () => {
    const catalog = recorder();
    const query = buildSearchQuery("laptop");
    expect(query.modelTokens).toEqual([]);
    await exactCandidateRows(catalog.db, query, null, 400);
    // A correlated identity subquery over every FTS match was the generic
    // term search's dominant cost; with no code it is a constant `false`.
    expect(catalog.sql()).not.toContain("product_identities");
    expect(catalog.sql()).toContain("false as identity_hit");
    expect(catalog.params()).toHaveLength(3);
  });

  it("keeps the identity lookup for a query that carries a model code", async () => {
    const catalog = recorder();
    const query = buildSearchQuery("ps5");
    expect(query.modelTokens.length).toBeGreaterThan(0);
    await exactCandidateRows(catalog.db, query, null, 2000);
    expect(catalog.sql()).toContain("product_identities");
    expect(catalog.params()).toHaveLength(4);
    expect(catalog.params()[1]).toEqual(query.modelTokens);
  });

  it("binds the brand guard and the candidate limit as the last parameters", async () => {
    const catalog = recorder();
    await exactCandidateRows(catalog.db, buildSearchQuery("nivea cream"), "Nivea", 400);
    const params = catalog.params();
    expect(params[params.length - 2]).toBe("Nivea");
    expect(params[params.length - 1]).toBe(400);
  });
});

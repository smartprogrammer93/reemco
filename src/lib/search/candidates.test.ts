import { describe, expect, it } from "vitest";
import type { CatalogDb } from "@/lib/catalog/db";
import { exactCandidateRows, legacyCandidateRows } from "./candidates";
import { buildSearchQuery } from "./query";

interface Recorded {
  sql: string;
  params: unknown[];
}

/** A catalog that records every statement it was handed. */
function recorder(rowsFor?: (sql: string) => unknown[]): {
  db: CatalogDb;
  statements: () => Recorded[];
} {
  const statements: Recorded[] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      statements.push({ sql, params });
      return { rows: rowsFor ? rowsFor(sql) : [] };
    },
    async exec() {},
    async transaction<T>(fn: (scoped: CatalogDb) => Promise<T>) {
      return fn(db as unknown as CatalogDb);
    },
    async close() {},
  } as unknown as CatalogDb;
  return { db, statements: () => statements };
}

describe("exact candidate lookup", () => {
  it("does not probe product identities for a query with no model code", async () => {
    const catalog = recorder();
    const query = buildSearchQuery("laptop");
    expect(query.modelTokens).toEqual([]);
    await exactCandidateRows(catalog.db, query, null, 400);
    const statements = catalog.statements();
    // One read: the identity clause is a constant `false`, so there is no
    // identity lookup and no per-row correlated subquery.
    expect(statements).toHaveLength(1);
    expect(statements[0].sql).not.toContain("product_identities");
    expect(statements[0].sql).toContain("false as identity_hit");
    expect(statements[0].params).toHaveLength(3);
  });

  it("reads the identity hits once, through the normalized index", async () => {
    const catalog = recorder((sql) =>
      sql.includes("product_identities") ? [{ product_id: "p1" }, { product_id: "p2" }] : [],
    );
    const query = buildSearchQuery("ps5");
    expect(query.modelTokens.length).toBeGreaterThan(0);
    await exactCandidateRows(catalog.db, query, null, 2000);
    const [identity, main] = catalog.statements();
    // The identity read is one indexed statement over the codes, never a
    // correlated EXISTS repeated for every candidate row.
    expect(identity.sql).toContain("from product_identities");
    expect(identity.sql).toContain("normalized = any($1::text[])");
    expect(identity.params).toEqual([query.modelTokens]);
    expect(main.sql).not.toContain("exists (");
    expect(main.sql).toContain("p.id = any($2::uuid[])");
    // The ids the identity read returned are what the candidate SQL binds.
    expect(main.params[1]).toEqual(["p1", "p2"]);
  });

  it("states a constant false when the codes match no identity row", async () => {
    const catalog = recorder();
    const query = buildSearchQuery("ps5");
    await exactCandidateRows(catalog.db, query, null, 2000);
    const main = catalog.statements()[1];
    expect(main.sql).toContain("false as identity_hit");
    expect(main.sql).not.toContain("::uuid[]");
    expect(main.params).toHaveLength(3);
  });

  it("binds the brand guard and the candidate limit as the last parameters", async () => {
    const catalog = recorder();
    await exactCandidateRows(catalog.db, buildSearchQuery("nivea cream"), "Nivea", 400);
    const params = catalog.statements().at(-1)?.params ?? [];
    expect(params[params.length - 2]).toBe("Nivea");
    expect(params[params.length - 1]).toBe(400);
  });
});

describe("legacy candidate lookup", () => {
  it("reads the identity hits once instead of probing per row", async () => {
    const catalog = recorder((sql) =>
      sql.includes("product_identities") ? [{ product_id: "p9" }] : [],
    );
    const query = buildSearchQuery("galaxy s25");
    await legacyCandidateRows(catalog.db, query, null, 400);
    const [identity, main] = catalog.statements();
    expect(identity.sql).toContain("normalized = any($1::text[])");
    expect(main.sql).not.toContain("exists (");
    expect(main.sql).toContain("p.id = any(");
  });
});

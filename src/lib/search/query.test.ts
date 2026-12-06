/**
 * Query-intent golden test over the PM's fixed top-500 shopper query list
 * (docs/queries/top500.csv).
 *
 * The acceptance yardstick is measured over this file, so every row must at
 * least produce a non-empty Postgres tsquery; a row that normalizes to nothing
 * would be a zero by construction, not by catalog coverage.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSearchQuery } from "./query";

function top500(): { query: string; language: string }[] {
  const csv = readFileSync(resolve(process.cwd(), "docs/queries/top500.csv"), "utf8");
  return csv
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => {
      const columns = line.split(",");
      return { query: columns[1] ?? "", language: columns[2] ?? "" };
    })
    .filter((row) => row.query.trim().length > 0);
}

describe("top-500 query intent", () => {
  const rows = top500();

  it("reads the fixed 500-query list", () => {
    expect(rows).toHaveLength(500);
  });

  it("produces a non-empty tsquery for every row", () => {
    const empty = rows.filter((row) => buildSearchQuery(row.query).tsquery.length === 0);
    expect(empty.map((row) => row.query)).toEqual([]);
  });

  it("bridges every Arabic-script row to at least one Latin token", () => {
    const arabic = rows.filter((row) => row.language === "ar");
    const bridged = arabic.filter((row) => /[a-z]/.test(buildSearchQuery(row.query).tsquery));
    expect(bridged).toHaveLength(arabic.length);
  });

  it("resolves every category-intent row to a curated shelf", () => {
    const categoryRows = rows.filter((row) => {
      const intent = buildSearchQuery(row.query);
      return intent.intent === "category";
    });
    expect(categoryRows.length).toBeGreaterThan(100);
    const unresolved = categoryRows.filter((row) => buildSearchQuery(row.query).category === null);
    expect(unresolved.map((row) => row.query)).toEqual([]);
  });
});

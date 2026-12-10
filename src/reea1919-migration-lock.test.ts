import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  alteredTables,
  assess,
  indexWarnings,
  nonConcurrentIndexTables,
  rewrittenTables,
} from "../scripts/migration-lock-check.mjs";

// REEA-1919 — a migration that takes ACCESS EXCLUSIVE on a populated table and
// then rewrites it in the same transaction holds the lock for the whole rewrite
// (0014's shape blocked every page for 73 s on production). The runner's 5 s
// lock_timeout only bounds acquiring the lock. CI checks pending migrations
// against the gate DB's row counts before applying them.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

describe("REEA-1919 migration lock safety", () => {
  it("reads the tables a migration alters, rewrites and indexes", () => {
    const sql = `
      alter table products add column if not exists department_id uuid;
      update products set department_id = null;
      create index products_department_idx on products (department_id);
    `;
    expect([...alteredTables(sql)]).toEqual(["products"]);
    expect([...rewrittenTables(sql)]).toEqual(["products"]);
    expect([...nonConcurrentIndexTables(sql)]).toEqual(["products"]);
  });

  it("flags an alter plus a rewrite of a populated table", () => {
    const risks = assess(
      "0099_example.sql",
      "alter table products add column x int; update products set x = 1;",
      { products: 384000 },
    );
    expect(risks).toHaveLength(1);
    expect(risks[0]).toContain("alters products and rewrites it");
  });

  it("does not flag the same shape on a small table or a rewrite without DDL", () => {
    expect(
      assess("0099_example.sql", "alter table products add column x int; update products set x = 1;", {
        products: 12,
      }),
    ).toHaveLength(0);
    expect(
      assess("0099_example.sql", "update products set x = 1;", { products: 384000 }),
    ).toHaveLength(0);
  });

  it("reads only the SQL the migration executes, not function bodies or comments", () => {
    const fn = `alter table offers add column x int;
      create or replace function f() returns void as $fn$ begin update offers set x = 1; end $fn$ language plpgsql;`;
    expect(assess("0099.sql", fn, { offers: 384000 })).toHaveLength(0);
    const doBlock = `alter table offers add column x int;
      do $ begin update offers set x = 1; end $;`;
    expect(assess("0099.sql", doBlock, { offers: 384000 })).toHaveLength(1);
    const comment = "alter table offers add column x int; -- update offers later";
    expect(assess("0099.sql", comment, { offers: 384000 })).toHaveLength(0);
  });

  it("lets a -- no-transaction file batch its own backfill", () => {
    expect(
      assess(
        "0099_example.sql",
        "-- no-transaction\nalter table products add column x int; update products set x = 1;",
        { products: 384000 },
      ),
    ).toHaveLength(0);
  });

  it("notes a non-concurrent index build on a populated table, and not a concurrent one", () => {
    expect(
      indexWarnings("0099_example.sql", "create index x_idx on products (x);", { products: 384000 }),
    ).toHaveLength(1);
    expect(
      indexWarnings(
        "0099_example.sql",
        "create index concurrently if not exists x_idx on products (x);",
        { products: 384000 },
      ),
    ).toHaveLength(0);
    // The index shape is advice, not a gate: the fail rule is ALTER + rewrite.
    expect(
      assess("0099_example.sql", "create index x_idx on products (x);", { products: 384000 }),
    ).toHaveLength(0);
  });

  it("runs in the CI gate legs before the migrations are applied", () => {
    const workflow = read(".github/workflows/deploy-selfhosted.yml");
    const checks = workflow.match(/node scripts\/migration-lock-check\.mjs/g) ?? [];
    expect(checks).toHaveLength(3);
    expect(workflow).toMatch(
      /node scripts\/migration-lock-check\.mjs\n\s+DATABASE_URL="\$GATE_DATABASE_URL" npm run migrate/,
    );
  });

  it("serializes the worker and deploy migration runners on an advisory lock", () => {
    const migrate = read("scripts/migrate.mjs");
    expect(migrate).toContain("pg_try_advisory_lock(424242)");
    expect(migrate).toContain("another migration run holds the advisory lock");
  });

  it("records the rollback target only immediately before the switch", () => {
    const deploy = read("infra/scripts/deploy.sh");
    const prevAt = deploy.indexOf('write_prev "$ACTIVE_TAG" "$ACTIVE"');
    const migrateAt = deploy.indexOf('migrate_catalog "$TAG"');
    const switchAt = deploy.indexOf('if ! switch_upstream "$TARGET"');
    expect(prevAt).toBeGreaterThan(-1);
    expect(migrateAt).toBeGreaterThan(-1);
    expect(switchAt).toBeGreaterThan(-1);
    expect(prevAt).toBeGreaterThan(migrateAt);
    expect(prevAt).toBeLessThan(switchAt);
    // Exactly one call: the old pre-mutation write is gone.
    expect(deploy.split('write_prev "$ACTIVE_TAG" "$ACTIVE"').length - 1).toBe(1);
  });
});

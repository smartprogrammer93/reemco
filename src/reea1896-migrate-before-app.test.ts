import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Migrations must be applied with the new image BEFORE the new app slot starts,
 * so a deploy never serves a build against the previous schema. The old slot
 * keeps serving when a migration fails.
 */
const deploy = readFileSync(join(process.cwd(), "infra/scripts/deploy.sh"), "utf8");
const runner = readFileSync(join(process.cwd(), "scripts/migrate.mjs"), "utf8");
const catalog = readFileSync(join(process.cwd(), "src/lib/catalog/migrate.ts"), "utf8");
const migration = readFileSync(join(process.cwd(), "db/migrations/0018_ingest_jobs_due_kind.sql"), "utf8");

describe("catalog migrations on deploy", () => {
  it("runs the migration before the new slot starts", () => {
    const migrateAt = deploy.indexOf('if ! migrate_catalog "$TAG"; then');
    const startAt = deploy.indexOf('compose up -d --no-deps --force-recreate "$TARGET"');
    expect(migrateAt).toBeGreaterThan(-1);
    expect(startAt).toBeGreaterThan(-1);
    expect(migrateAt).toBeLessThan(startAt);
  });

  it("runs the new ingest image and stops the deploy when a migration fails", () => {
    expect(deploy).toContain('REEMCO_INGEST_TAG="$tag" run_long "catalog migration"');
    expect(deploy).toContain("node scripts/migrate.mjs");
    expect(deploy).toContain('log "catalog migration failed for $TAG');
  });

  it("bounds the lock wait and retries in both runners", () => {
    for (const source of [runner, catalog]) {
      expect(source).toContain("lock_timeout");
      expect(source).toContain("REEMCO_MIGRATION_LOCK_RETRIES");
      // SQLSTATE 55P03 is the lock-timeout cancellation.
      expect(source).toContain("55P03");
    }
  });

  it("supports a -- no-transaction file for CONCURRENTLY indexes", () => {
    for (const source of [runner, catalog]) {
      expect(source).toContain("no-transaction");
      expect(source).toContain("schema_migrations");
    }
    expect(migration.startsWith("-- no-transaction")).toBe(true);
    expect(migration.toLowerCase()).toContain("concurrently");
    expect(migration.toLowerCase()).toContain("if not exists");
  });

  it("documents the expand -> deploy -> contract rule", () => {
    const agents = readFileSync(join(process.cwd(), "AGENTS.md"), "utf8");
    expect(agents).toContain("Expand, deploy, contract");
  });
});

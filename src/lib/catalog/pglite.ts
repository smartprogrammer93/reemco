/**
 * In-process Postgres for tests (`@electric-sql/pglite`, devDependency).
 *
 * Tests run the real migrations and the real catalog SQL against this adapter,
 * so the framework is proven against Postgres semantics without a server.
 * Kept out of `db.ts` so the production bundle never imports the WASM build.
 */
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { CatalogDb, QueryResult } from "@/lib/catalog/db";

export interface PgliteDb extends CatalogDb {
  /** Underlying instance, for test assertions that need raw access. */
  readonly pglite: PGlite;
}

export async function createPgliteCatalogDb(options: { dataDir?: string } = {}): Promise<PgliteDb> {
  // The search migration installs pg_trgm; PGlite loads it from contrib.
  const pglite = new PGlite({
    extensions: { pg_trgm },
    ...(options.dataDir ? { dataDir: options.dataDir } : {}),
  });
  const db: PgliteDb = {
    pglite,
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const result = await pglite.query(sql, params);
      return { rows: result.rows as T[] };
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    },
    async transaction<T>(fn: (inner: CatalogDb) => Promise<T>): Promise<T> {
      await pglite.exec("begin");
      try {
        const out = await fn(db);
        await pglite.exec("commit");
        return out;
      } catch (error) {
        await pglite.exec("rollback").catch(() => {});
        throw error;
      }
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
  return db;
}

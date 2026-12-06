/**
 * Catalog database access. The catalog lives in Postgres on the box; this
 * module is the only place a connection is opened.
 *
 * `CatalogDb` is deliberately tiny (`query`, `exec`, `transaction`) so the
 * ingestion framework can be tested against an in-process Postgres (PGlite)
 * with exactly the same SQL it runs in production.
 */
import { Pool, type PoolClient } from "pg";

export interface QueryResult<T> {
  rows: T[];
}

export interface CatalogDb {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Multi-statement DDL/DML without parameters (migrations, maintenance). */
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (db: CatalogDb) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

class PgDb implements CatalogDb {
  private readonly pool: Pool;
  private readonly client?: PoolClient;

  constructor(pool: Pool, client?: PoolClient) {
    this.pool = pool;
    this.client = client;
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const target = this.client ?? this.pool;
    const result = await target.query(sql, params);
    return { rows: result.rows as T[] };
  }

  async exec(sql: string): Promise<void> {
    const target = this.client ?? this.pool;
    await target.query(sql);
  }

  async transaction<T>(fn: (db: CatalogDb) => Promise<T>): Promise<T> {
    if (this.client) throw new Error("nested catalog transactions are not supported");
    const client = await this.pool.connect();
    const scoped = new PgDb(this.pool, client);
    try {
      await client.query("begin");
      const out = await fn(scoped);
      await client.query("commit");
      return out;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (!this.client) await this.pool.end();
  }
}

/** Postgres connection for the worker/ingest process and admin routes. */
export function createPgCatalogDb(connectionString = process.env.DATABASE_URL): CatalogDb {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  // The app reads the catalog on the request path (image resolution on the
  // results page), so acquiring a connection must be bounded: an unreachable
  // Postgres degrades to the live image URLs instead of stalling the page.
  const pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 2000 });
  return new PgDb(pool);
}

let singleton: CatalogDb | null = null;

/**
 * Process-wide catalog connection for server routes. Route handlers reuse one
 * pool instead of opening a connection per request.
 */
export function catalogDb(): CatalogDb {
  if (!singleton) singleton = createPgCatalogDb();
  return singleton;
}

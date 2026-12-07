/** Retailer rows: registration and the politeness config the worker enforces. */
import type { CatalogDb } from "@/lib/catalog/db";
import type { PolitenessConfig, RetailerSourceKind } from "@/lib/retailers/types";

export interface RetailerSeed {
  slug: string;
  name: string;
  baseUrl: string;
  sourceKind: RetailerSourceKind;
  politeness: PolitenessConfig;
  enabled?: boolean;
  /** The source publishes a changed-since feed (Shopify `updated_at_min`). */
  incremental?: boolean;
}

export interface RetailerRow {
  id: string;
  slug: string;
  name: string;
  enabled: boolean;
  incremental: boolean;
}

/** Register a retailer from its source (idempotent; run before ingesting). */
export async function upsertRetailer(db: CatalogDb, seed: RetailerSeed): Promise<RetailerRow> {
  const { rows } = await db.query<RetailerRow>(
    `insert into retailers (slug, name, base_url, source_kind, politeness, enabled, incremental)
     values ($1, $2, $3, $4, $5::jsonb, $6, $7)
     on conflict (slug) do update
       set name = excluded.name,
           base_url = excluded.base_url,
           source_kind = excluded.source_kind,
           politeness = excluded.politeness,
           enabled = excluded.enabled,
           incremental = excluded.incremental,
           updated_at = now()
     returning id, slug, name, enabled, incremental`,
    [
      seed.slug,
      seed.name,
      seed.baseUrl,
      seed.sourceKind,
      JSON.stringify(seed.politeness),
      seed.enabled ?? true,
      seed.incremental ?? false,
    ],
  );
  return rows[0];
}

export async function getRetailer(db: CatalogDb, slug: string): Promise<RetailerRow | null> {
  const { rows } = await db.query<RetailerRow>(
    "select id, slug, name, enabled, incremental from retailers where slug = $1",
    [slug],
  );
  return rows[0] ?? null;
}

export async function setRetailerEnabled(db: CatalogDb, slug: string, enabled: boolean): Promise<void> {
  await db.query("update retailers set enabled = $2, updated_at = now() where slug = $1", [slug, enabled]);
}

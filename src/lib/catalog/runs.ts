/** Run logging for ingesters: what ran, what it saw, what it wrote, what failed. */
import type { CatalogDb } from "@/lib/catalog/db";

export interface RunCounters {
  itemsSeen: number;
  productsCreated: number;
  productsMatched: number;
  offersUpserted: number;
  priceChanges: number;
  imagesSeen: number;
  httpRequests: number;
  http429: number;
  http403: number;
  http5xx: number;
}

export function emptyCounters(): RunCounters {
  return {
    itemsSeen: 0,
    productsCreated: 0,
    productsMatched: 0,
    offersUpserted: 0,
    priceChanges: 0,
    imagesSeen: 0,
    httpRequests: 0,
    http429: 0,
    http403: 0,
    http5xx: 0,
  };
}

export type RunStatus = "running" | "ok" | "partial" | "failed";
export type RunKind = "full" | "refresh" | "delta";

export async function startRun(db: CatalogDb, retailerId: string, kind: RunKind): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into ingest_runs (retailer_id, kind, status) values ($1, $2, 'running') returning id",
    [retailerId, kind],
  );
  return rows[0].id;
}

/**
 * Close the run rows a dead worker left behind. Only one ingest worker runs, so
 * every `running` row found at startup belongs to a process that was killed
 * mid-sweep (a deploy restart or an OOM). Left alone it shows in /admin/ingest
 * as a run frozen forever; closing it as `partial` keeps the run log honest and
 * the counters it had are kept. The job itself is requeued separately.
 */
export async function closeOrphanedRuns(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ id: string }>(
    `update ingest_runs
        set status = 'partial',
            finished_at = now(),
            notes = 'interrupted by a worker restart; the job resumes from the stored offers'
      where status = 'running'
      returning id`,
  );
  return rows.length;
}

export async function finishRun(
  db: CatalogDb,
  runId: string,
  status: RunStatus,
  counters: RunCounters,
  notes?: string,
): Promise<void> {
  await db.query(
    `update ingest_runs
        set status = $2, finished_at = now(), items_seen = $3, products_created = $4,
            products_matched = $5, offers_upserted = $6, price_changes = $7,
            images_seen = $8, http_requests = $9, http_429 = $10, http_403 = $11,
            http_5xx = $12, notes = $13
      where id = $1`,
    [
      runId,
      status,
      counters.itemsSeen,
      counters.productsCreated,
      counters.productsMatched,
      counters.offersUpserted,
      counters.priceChanges,
      counters.imagesSeen,
      counters.httpRequests,
      counters.http429,
      counters.http403,
      counters.http5xx,
      notes ?? null,
    ],
  );
}

/** Append one error to the run, capped so a bad source cannot bloat the row. */
export async function recordRunError(db: CatalogDb, runId: string, message: string): Promise<void> {
  await db.query(
    `update ingest_runs
        set errors = case
          when jsonb_array_length(errors) < 50 then errors || $2::jsonb
          else errors
        end
      where id = $1`,
    [runId, JSON.stringify([{ at: new Date().toISOString(), message: message.slice(0, 500) }])],
  );
}

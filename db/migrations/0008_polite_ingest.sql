-- REEA-1841 — polite ingestion and honest store counts.
--
--  - a run records the HTTP 403s that stopped it, so /admin/ingest can show a
--    daily 429/403 line per store without guessing from prose;
--  - an incremental `delta` sweep is a first-class job kind: Shopify stores
--    publish `updated_at_min`, so between the daily full sweep the worker reads
--    only the products that changed instead of walking the whole catalog again;
--  - `retailers.incremental` tells the scheduler which sources support that
--    delta feed, so the core has no per-retailer special case.

alter table ingest_runs
  add column if not exists http_403 integer not null default 0;

alter table ingest_jobs
  drop constraint if exists ingest_jobs_kind_check;
alter table ingest_jobs
  add constraint ingest_jobs_kind_check check (kind in ('full', 'refresh', 'delta'));

alter table ingest_runs
  drop constraint if exists ingest_runs_kind_check;
alter table ingest_runs
  add constraint ingest_runs_kind_check check (kind in ('full', 'refresh', 'delta'));

alter table retailers
  add column if not exists incremental boolean not null default false;

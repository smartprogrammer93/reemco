-- no-transaction
-- The scheduler claims the next due job by ordering the queued rows on kind
-- and run_after. With tens of thousands of queued refresh rows that was a
-- 43k-row sort on every claim (37 ms); this index lets the claim walk in order
-- (0.3 ms). Built CONCURRENTLY because the queue table is live: a plain
-- CREATE INDEX would block every claim for the duration of the build.
create index concurrently if not exists ingest_jobs_due_kind
  on ingest_jobs ((case kind when 'full' then 0 when 'delta' then 1 else 2 end), run_after)
  where status = 'queued';

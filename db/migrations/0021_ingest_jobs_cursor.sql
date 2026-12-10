-- A full sweep's listing position (category + page, or offset) saved after each
-- page is stored, so a deploy restart resumes there instead of re-reading the
-- listing from the first page. Null on a fresh job.
alter table ingest_jobs
  add column if not exists cursor jsonb;

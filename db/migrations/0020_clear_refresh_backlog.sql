-- no-transaction
-- REEA-1891 — the first per-store lane enqueued 2,000 jobs per store (45,400
-- queued) and the worker drains 4 per tick, so the lane's Lulu jobs could not
-- reach the 12 h target. The lane is now 500 per store; clear the stale queued
-- refresh jobs so the scheduler rebuilds the queue at the drainable size.
-- Refresh jobs are idempotent; deleting a queued one only defers it.
delete from ingest_jobs where kind = 'refresh' and status = 'queued';

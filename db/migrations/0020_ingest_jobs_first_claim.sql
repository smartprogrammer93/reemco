-- The first time a queued job was claimed. A resumed full sweep uses it as the
-- cut-off for "already stored by this sweep": offers fetched after that time
-- were written by an earlier attempt of the same job, so a restart does not
-- re-read them. Null means the job has never been claimed.
alter table ingest_jobs
  add column if not exists first_claimed_at timestamptz;

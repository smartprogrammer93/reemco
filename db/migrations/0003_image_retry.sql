-- P1.6 — retry bookkeeping for the image worker.
--
-- A source that answers 502/429/timeout is a transient failure, but the
-- worker's attempt budget is per-row and runs out fast when a retailer's CDN
-- has a bad minute (measured: Alpha Store's image host answered 200 for one
-- photo and 502 for the next while the sweep ran). Without a requeue marker a
-- product stays imageless forever even though the source recovered.
--
-- `requeued_at` lets the worker retry transient failures at most once per
-- hour, while structural failures (http-404, not-an-image, too-small,
-- not-a-public-https-url) are left alone.
alter table images add column if not exists requeued_at timestamptz;

create index if not exists images_requeue
  on images (status, requeued_at)
  where status = 'failed';

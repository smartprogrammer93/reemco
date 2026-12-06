-- P1.6 — image pipeline state (Recovery Plan §3.4).
--
-- The ingesters record the image URLs a source published (`images`), and the
-- ingest worker's image job downloads each one once, validates it, and stores
-- WebP renditions at /img/<sha>-<w>.webp. This migration adds what the job
-- needs to do that safely and what the app needs to resolve a stored photo:
--   * `sha`            the content hash that names the rendition files;
--   * `renditions`     the byte weight of each width, so a results page can
--                      report its image weight without reading the disk;
--   * `attempts`/`last_error`  bounded retries with the reason recorded;
--   * `claimed_at`     the worker's lease on a row it is downloading, so a
--                      restarted worker resumes instead of downloading twice.
--
-- The original bytes are not kept: 267k source images on the first sweep
-- would be tens of GB, while the three renditions are the only files anything
-- serves. `stored_path` holds the content hash (the `/img/` basename).

alter table images add column if not exists sha text;
alter table images add column if not exists renditions jsonb not null default '{}'::jsonb;
alter table images add column if not exists bytes integer not null default 0;
alter table images add column if not exists attempts integer not null default 0;
alter table images add column if not exists last_error text;
alter table images add column if not exists claimed_at timestamptz;

-- The results page resolves a shopper-visible retailer photo to its stored
-- rendition by source URL; that lookup must not scan the table.
create index if not exists images_source_url on images (source_url);
-- The fallback chain (own photo -> another retailer's photo of the same
-- matched product) reads stored rows for one product.
create index if not exists images_product_stored
  on images (product_id, position)
  where status = 'stored';
-- A failed row is retried a bounded number of times, then stays failed until
-- the source publishes a new URL.
create index if not exists images_retry on images (status, attempts);

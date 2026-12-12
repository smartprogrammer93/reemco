-- no-transaction
-- REEA-1950 — photo provenance is per retailer.
--
-- `images` recorded one row per (product, source_url). When two retailers
-- publish the same photo URL for the same matched product, the second
-- retailer's row collides with the first and the merge/copy paths drop it
-- (`on conflict do nothing`, then delete the source), so the dropped
-- retailer's offers read as image-less on the ingest lane. Every retailer's
-- URL is its own today, but the catalog must not depend on that.
--
-- The new key allows one row per retailer, and the code copies rows with
-- `on conflict do nothing` so it stays valid under both this key and the old
-- (product_id, source_url) one; the old constraint is dropped in a later
-- deploy once every build writes the per-retailer shape. One idempotent
-- statement, concurrent so the live ingest keeps writing while it builds.
create unique index concurrently if not exists images_product_retailer_source_url
  on images (product_id, retailer_id, source_url);

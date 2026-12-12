-- REEA-1950 — the per-retailer photo key replaces the product-wide one.
--
-- 0030 added unique (product_id, retailer_id, source_url), and every image
-- write now uses `on conflict do nothing`, which is valid under either key, so
-- the build that can roll back to is already safe on the wider shape. Dropping
-- the old constraint lets two retailers keep their own provenance row when they
-- publish the same photo URL for one matched product, instead of a merge
-- keeping one retailer's row and deleting the other's.
alter table images drop constraint if exists images_product_id_source_url_key;

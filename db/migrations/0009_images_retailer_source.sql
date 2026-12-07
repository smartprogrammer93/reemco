-- Matcher v3 rebuild support: the rebuild realigns each offer's image rows to
-- the rebuilt product. That lookup is (retailer_id, source_url), and `images`
-- had no index on retailer_id, so every image-bearing item scanned ~700k rows
-- and the catalog re-run crawled. This index makes the lookup a point read.
create index if not exists images_retailer_source on images (retailer_id, source_url);

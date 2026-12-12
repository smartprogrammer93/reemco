-- no-transaction
-- REEA-1934 — the product page's family-variant read ORs five lookups over
-- products, and the fifth compares a normalised family key (lower, then strip
-- the "bundle " and "brand|" prefixes) that no index covered. The planner
-- therefore seq-scanned the whole table for every PDP: 328,960 rows, 95,532
-- buffers and 2.4 s measured on the served head, which was the product page's
-- entire server render and a large share of the box's database load.
--
-- This expression index matches familyNormSql in
-- src/lib/catalog/variants-read.ts exactly, so that OR becomes a BitmapOr over
-- the id, family_id and normalised-key indexes (0.8 ms, 24 buffers). One
-- idempotent statement; CONCURRENTLY so the live catalog keeps serving while
-- it builds.
create index concurrently if not exists products_family_norm_active
  on products ((regexp_replace(regexp_replace(lower(coalesce(family_key, '')), '^bundle ', ''), '^[a-z0-9]+\|', '')))
  where status = 'active';

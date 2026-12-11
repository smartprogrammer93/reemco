-- Warranty and delivery badges are per-product facts every listing paints:
-- the store and category cards show them, and the warranty/delivery facets
-- count them over every row. They were computed by scanning every offer of
-- every row on each scan; carrying them beside the other aggregates makes the
-- listing read a stats join instead. Additive: the previous build ignores
-- these columns, and migrate.mjs rebuilds product_stats after this file.
alter table product_stats add column if not exists has_official boolean not null default false;
alter table product_stats add column if not exists delivery_today boolean not null default false;

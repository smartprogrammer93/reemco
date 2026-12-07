-- Matcher v3 (Recovery Plan §3.3) — variant axes are identity, bundles are
-- their own product, and the catalog can be rebuilt in place.
--
-- The 2026-W50 live review found both directions wrong: one washer product
-- held 7 kg / 8 kg / 9 kg / 11 kg / 13 kg / 18 kg offers, and the same iPhone
-- sat as six single-store products. The columns below make the variant tuple
-- queryable so a join candidate is found by brand + model head + storage /
-- capacity instead of an arbitrary "first 80 of a brand" slice, and make the
-- capacity/model mix check a real SQL assertion (result 0).

-- The product tuple the matcher resolves on. family_key groups colourways of
-- one model; variant_key is the sellable variant inside that family. The
-- individual axis columns narrow the candidate lookup.
alter table products add column if not exists family_key text;
alter table products add column if not exists variant_key text;
alter table products add column if not exists brand_norm text;
alter table products add column if not exists model_head text;
alter table products add column if not exists capacity text;
alter table products add column if not exists storage text;
alter table products add column if not exists screen_size text;
alter table products add column if not exists pack_size text;
alter table products add column if not exists model_number text;
alter table products add column if not exists colour text;
alter table products add column if not exists bundle boolean not null default false;
alter table products add column if not exists axes jsonb not null default '{}'::jsonb;

create index if not exists products_family_key on products (family_key) where status = 'active';
create index if not exists products_variant_key on products (variant_key) where status = 'active';
create index if not exists products_brand_model on products (brand_norm, model_head) where status = 'active';
create index if not exists products_brand_capacity on products (brand_norm, capacity) where status = 'active';
create index if not exists products_brand_storage on products (brand_norm, storage) where status = 'active';

-- Every offer carries the variant axes its own title stated. The integrity
-- check reads this: one product row must not hold two different capacities,
-- storages, model numbers, screen sizes, pack sizes or bundle/single states.
alter table offers add column if not exists axes jsonb not null default '{}'::jsonb;

-- The rebuild's own state: which matcher version produced the catalog, when,
-- and the report the worker wrote. One row, read by /api/catalog/stats.
create table if not exists matcher_state (
  id text primary key,
  version integer not null,
  ran_at timestamptz not null default now(),
  report jsonb not null default '{}'::jsonb
);

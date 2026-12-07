-- Catalog enrichment (Recovery Plan R2.2): category, accessory flag, brand and
-- a shopper-facing display title for every catalog product.
--
-- Every product ends in a category from the curated `categories` registry or
-- the honest "Other" bucket (category_id null). The decision's provenance is
-- stored next to it (`category_source`, `source_category`), so a reader can
-- tell a retailer-tree mapping from a title rule from a model answer.
--
-- `title_en` stays the raw retailer title: matching reads it and the offer
-- payload keeps it. `display_title` is the cleaned shopper title the read
-- surfaces paint. `enriched_version` lets a later rule revision re-run the
-- whole catalog without guessing which rows are stale.

alter table products add column if not exists display_title text;
alter table products add column if not exists category_source text
  check (category_source in ('retailer_path', 'title_rule', 'llm', 'manual', 'other'));
alter table products add column if not exists source_category text;
alter table products add column if not exists accessory boolean not null default false;
alter table products add column if not exists brand_source text
  check (brand_source in ('retailer_field', 'title', 'gtin_prefix', 'none'));
alter table products add column if not exists enriched_version integer not null default 0;

create index if not exists products_enriched_version on products (enriched_version);
create index if not exists products_category_source on products (category_source);
create index if not exists products_accessory on products (accessory) where accessory;

-- One cached classification per normalized title. The bounded model pass reads
-- this before asking the model, so a title is classified once and a re-run of
-- the rules costs no model call. `category_slug` null means the model also
-- found nothing (kept so the title is not asked again).
create table if not exists enrichment_decisions (
  key text primary key,
  title_key text not null,
  category_slug text,
  accessory boolean not null default false,
  confidence numeric(4, 3),
  model text,
  created_at timestamptz not null default now()
);

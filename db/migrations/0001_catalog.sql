-- Reemco catalog schema (Kuwait only, KWD only).
--
-- Migrations are applied by `npm run migrate` on deploy (scripts/migrate.mjs)
-- and recorded in schema_migrations. The catalog is filled by scheduled
-- per-retailer ingesters; nothing here is written from a page request.
--
-- Source fidelity: every offer row carries a public `source_url` and a
-- `fetched_at`; price_history is append-only; raw_offers keeps the payload the
-- ingester parsed. An offer older than 48 h must not be used as "best price"
-- (query rule, not a schema rule).

create table if not exists schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);

-- A retailer we ingest. Kuwait only; a non-KWD source is rejected at ingest.
create table if not exists retailers (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  country char(2) not null default 'KW' check (country = 'KW'),
  currency char(3) not null default 'KWD' check (currency = 'KWD'),
  base_url text not null,
  source_kind text not null check (source_kind in ('shopify_json', 'platform_api', 'sitemap', 'search_api', 'headless')),
  enabled boolean not null default true,
  -- PolitenessConfig: concurrency, requestsPerMinute, minGapMs, backoff, robots, userAgent.
  politeness jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Categories are curated (seeded), never invented from a retailer's taxonomy.
create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name_en text not null,
  name_ar text,
  parent_id uuid references categories(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Canonical catalog product. Joins across retailers happen on
-- product_identities only; title similarity never creates a product join.
create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title_en text not null,
  title_ar text,
  brand text,
  category_id uuid references categories(id) on delete set null,
  attributes jsonb not null default '{}'::jsonb,
  -- Views/alerts rank used by the hourly top-SKU refresh (0 until tracking fills it).
  popularity numeric not null default 0,
  status text not null default 'active' check (status in ('active', 'review', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists products_brand on products (brand);
create index if not exists products_category on products (category_id);
create index if not exists products_popularity on products (popularity desc);

-- Identity-first matching. A global identity (gtin/mpn/model/part number) may
-- exist only once in the catalog, so the same SKU from two retailers resolves
-- to one product. A retailer-scoped identity (their own SKU) is unique inside
-- that retailer and never joins across stores.
create table if not exists product_identities (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  kind text not null check (kind in ('gtin', 'mpn', 'model', 'part_number', 'sku')),
  value text not null,
  normalized text not null,
  retailer_id uuid references retailers(id) on delete cascade,
  created_at timestamptz not null default now()
);
create unique index if not exists product_identities_global
  on product_identities (kind, normalized) where retailer_id is null;
create unique index if not exists product_identities_scoped
  on product_identities (retailer_id, kind, normalized) where retailer_id is not null;
create index if not exists product_identities_product on product_identities (product_id);

-- One row per ingestion attempt: what ran, what it saw, what it wrote.
create table if not exists ingest_runs (
  id uuid primary key default gen_random_uuid(),
  retailer_id uuid not null references retailers(id) on delete cascade,
  kind text not null check (kind in ('full', 'refresh')),
  status text not null default 'running' check (status in ('running', 'ok', 'partial', 'failed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  items_seen integer not null default 0,
  products_created integer not null default 0,
  products_matched integer not null default 0,
  offers_upserted integer not null default 0,
  price_changes integer not null default 0,
  images_seen integer not null default 0,
  http_requests integer not null default 0,
  http_429 integer not null default 0,
  http_5xx integer not null default 0,
  errors jsonb not null default '[]'::jsonb,
  notes text
);
create index if not exists ingest_runs_recent on ingest_runs (retailer_id, started_at desc);

-- Queue for the scheduler. A daily full sweep and an hourly refresh of the top
-- SKUs are enqueued here; a worker claims one job at a time with SKIP LOCKED.
create table if not exists ingest_jobs (
  id uuid primary key default gen_random_uuid(),
  retailer_id uuid not null references retailers(id) on delete cascade,
  kind text not null check (kind in ('full', 'refresh')),
  product_id uuid references products(id) on delete cascade,
  run_after timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  locked_by text,
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One live job per (retailer, kind, product): a sweep already queued is not
-- queued again by the next scheduler tick.
create unique index if not exists ingest_jobs_active
  on ingest_jobs (retailer_id, kind, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status in ('queued', 'running');
create index if not exists ingest_jobs_due on ingest_jobs (run_after) where status = 'queued';

-- The parsed payload an ingester produced, kept for audit and re-parsing.
create table if not exists raw_offers (
  id bigserial primary key,
  retailer_id uuid not null references retailers(id) on delete cascade,
  run_id uuid references ingest_runs(id) on delete set null,
  external_id text not null,
  source_url text not null,
  payload jsonb not null,
  fetched_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists raw_offers_item on raw_offers (retailer_id, external_id, fetched_at desc);

-- A live price for a retailer listing. Kuwait only, KWD with 3 decimals.
create table if not exists offers (
  id uuid primary key default gen_random_uuid(),
  retailer_id uuid not null references retailers(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  external_id text not null,
  source_url text not null,
  price_kwd numeric(12, 3) not null check (price_kwd > 0),
  was_price_kwd numeric(12, 3) check (was_price_kwd is null or was_price_kwd > price_kwd),
  in_stock boolean not null default false,
  delivery_fee_kwd numeric(12, 3) check (delivery_fee_kwd is null or delivery_fee_kwd >= 0),
  delivery_eta text,
  payment_methods text[] not null default '{}',
  warranty_type text not null default 'unknown' check (warranty_type in ('official', 'international', 'grey_import', 'unknown')),
  fetched_at timestamptz not null,
  run_id uuid references ingest_runs(id) on delete set null,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (retailer_id, external_id)
);
create index if not exists offers_product_price on offers (product_id, price_kwd) where in_stock;
create index if not exists offers_retailer on offers (retailer_id, fetched_at desc);

-- Append-only price observations. Written only when price or stock changed.
create table if not exists price_history (
  id bigserial primary key,
  offer_id uuid not null references offers(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  retailer_id uuid not null references retailers(id) on delete cascade,
  price_kwd numeric(12, 3) not null,
  was_price_kwd numeric(12, 3),
  in_stock boolean not null,
  observed_at timestamptz not null,
  run_id uuid references ingest_runs(id) on delete set null,
  unique (offer_id, observed_at)
);
create index if not exists price_history_product on price_history (product_id, observed_at desc);

-- Image URLs the source published. The image worker downloads once and stores
-- WebP renditions; this table records provenance and pipeline state.
create table if not exists images (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  retailer_id uuid not null references retailers(id) on delete cascade,
  source_url text not null,
  position integer not null default 0,
  status text not null default 'pending' check (status in ('pending', 'stored', 'failed')),
  stored_path text,
  content_type text,
  width integer,
  height integer,
  fetched_at timestamptz,
  created_at timestamptz not null default now(),
  unique (product_id, source_url)
);
create index if not exists images_pending on images (status) where status = 'pending';

-- Decisions that should never be made twice: title/model aliases and LLM
-- adjudications, cached so each pair is decided once.
create table if not exists aliases (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('title', 'brand', 'model', 'llm')),
  alias text not null,
  normalized text not null,
  product_id uuid not null references products(id) on delete cascade,
  confidence numeric(4, 3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  decided_by text not null default 'manual' check (decided_by in ('manual', 'matcher', 'llm')),
  created_at timestamptz not null default now(),
  unique (kind, normalized)
);

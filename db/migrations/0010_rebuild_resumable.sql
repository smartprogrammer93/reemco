-- Resumable catalog rebuild (board review 2026-12-07).
--
-- The one-transaction rebuild could not finish: a push to `main` deploys,
-- deploy reconciles the ingest worker, and the worker restart rolled the
-- whole rebuild back after ~30 minutes of work. The rebuild now commits in
-- small chunks and records its cursor, so a restart continues where it
-- stopped.
--
-- Shoppers keep the catalog they have while it runs: the chunk pass writes
-- the new assignment into `offers.product_id_next`, never `product_id`, so
-- every card, facet and price is unchanged until the final swap commits in
-- one short transaction.

-- The assignment the chunk pass is building. Cleared by the swap.
alter table offers add column if not exists product_id_next uuid;

-- Products created by the running rebuild. The matcher's candidate lookup is
-- scoped to the version being built, so a chunk cannot join an item onto a
-- stale row from the catalog it is replacing; shopper queries do not read
-- this column, so old rows stay live until the swap.
alter table products add column if not exists rebuild_version integer not null default 0;

create index if not exists offers_product_id_next on offers (product_id_next)
  where product_id_next is not null;
create index if not exists products_rebuild_version on products (rebuild_version)
  where rebuild_version > 0;

-- The rebuild's cursor and progress. The report jsonb carries the shopper-safe
-- summary (/api/catalog/stats, /api/catalog/audit); these columns carry the
-- resume point the worker needs after a restart.
alter table matcher_state add column if not exists cursor_retailer uuid;
alter table matcher_state add column if not exists cursor_external text;
alter table matcher_state add column if not exists items integer not null default 0;
alter table matcher_state add column if not exists chunks integer not null default 0;

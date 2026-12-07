-- REEA-1845 — per-product catalog aggregates.
--
-- The product page's "similar products" rail, the category listing, the
-- trending shelf and the results cards all rank products by how many Kuwait
-- stores carry them and by their lowest fresh price. Those numbers were
-- computed with a per-row lateral aggregate over every offer of every product
-- in the category (30,773 products for /c/phones): the similar-products query
-- measured 9.6 s and the category listing 13.2 s on the live catalog.
--
-- The aggregates are derived data: they are written by the ingest path
-- (lib/catalog/product-stats.ts) whenever an offer for a product changes, and
-- rebuilt wholesale after a matcher rebuild. Readers join this table by
-- product_id instead of aggregating `offers` per request.
create table if not exists product_stats (
  product_id uuid primary key references products(id) on delete cascade,
  -- Denormalised so the category listing can be found by index. Kept current
  -- by the trigger below when a product is re-categorised.
  category_id uuid,
  -- Distinct enabled Kuwait (KWD) retailers with any offer row for the
  -- product — the same count the results card and the product page quote.
  store_count int not null default 0,
  -- Fresh (< 48 h) in-stock Kuwait offers, and how many distinct stores
  -- carry one (the home page's "trending" rank).
  fresh_offer_count int not null default 0,
  fresh_store_count int not null default 0,
  -- Newest fresh in-stock observation behind those offers, for the category
  -- page's "catalog updated" line.
  last_fresh_at timestamptz,
  -- Cheapest fresh in-stock Kuwait offer, and when it was observed. Readers
  -- require `lowest_price_at > now() - 48 h`, so an expired offer can never
  -- set a price even if no refresh has run since.
  lowest_price_kwd numeric(12,3),
  lowest_price_at timestamptz,
  -- Cheapest fresh in-stock total (price + stated delivery), same freshness
  -- rule as the category card's "from" price.
  lowest_total_kwd numeric(12,3),
  lowest_total_at timestamptz,
  refreshed_at timestamptz not null default now()
);

-- The product page rail: same category, ranked by store count then price.
create index if not exists product_stats_category_stores
  on product_stats (category_id, store_count desc, lowest_price_kwd asc);
-- The category listing: same category, ranked by store count (accessory and
-- popularity come from `products`, so the top-N is sorted after the limit).
create index if not exists product_stats_category_total
  on product_stats (category_id, store_count desc, lowest_total_kwd asc);
-- The home page's "trending in Kuwait": widest store coverage first.
create index if not exists product_stats_stores
  on product_stats (fresh_store_count desc, lowest_price_kwd asc);

-- Re-categorisation (enrichment, the matcher) must not leave the product in
-- its old category listing. Only a real change fires; a no-op update does not.
create or replace function product_stats_category_sync() returns trigger
language plpgsql
as $fn$
begin
  update product_stats
     set category_id = new.category_id,
         refreshed_at = now()
   where product_id = new.id
     and category_id is distinct from new.category_id;
  return null;
end
$fn$;

drop trigger if exists products_category_stats_sync on products;
create trigger products_category_stats_sync
  after update of category_id on products
  for each row
  when (old.category_id is distinct from new.category_id)
  execute function product_stats_category_sync();

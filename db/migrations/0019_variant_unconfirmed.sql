-- REEA-1891 — an offer whose store page sells several variants but cannot be
-- bound to one of them must never set a headline "from" price. The ingester
-- writes the flag; the catalog's price aggregates and the product page read it.
alter table offers
  add column if not exists variant_unconfirmed boolean not null default false;

-- The cheapest-price aggregates filter on this flag; keep the read cheap.
create index if not exists offers_confirmed_price
  on offers (product_id, price_kwd)
  where in_stock and not variant_unconfirmed;

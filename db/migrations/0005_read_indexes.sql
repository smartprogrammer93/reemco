-- Indexes for the catalog read APIs (product detail, price history, deals).
--
-- The request path reads Postgres only and must stay under the plan's p75
-- budget, so every read query gets its own access path:
--  - deals and price history window price_history by observation time;
--  - product detail reads every offer for one product (in stock or not), which
--    the partial `offers_product_price` index (in-stock only) cannot serve.
--
-- No new tables, no new columns: the catalog schema from 0001 is unchanged.

create index if not exists price_history_observed_at
  on price_history (observed_at desc);

create index if not exists offers_product
  on offers (product_id, fetched_at desc);

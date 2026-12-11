-- no-transaction
-- validatedDrops looks price history up by offer id: `ph.offer_id = any($3)`
-- for a listing, then a per-offer lateral for the was-price. price_history
-- only carried indexes on product_id and observed_at, so every listing read
-- (store, category, deals) seq-scanned the observation table. One idempotent
-- statement, concurrent so a deploy never locks a live ingest write.
create index concurrently if not exists price_history_offer
  on price_history (offer_id, observed_at desc);

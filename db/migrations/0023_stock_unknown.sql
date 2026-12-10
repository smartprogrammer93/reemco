-- REEA-1918 — honest stock. An offer whose source publishes no availability
-- signal (a listing card with no state, and no refresh has read one yet) is
-- recorded as unknown, not counted as in stock. The offer stays sellable so a
-- shopper can still reach it; only the per-store in-stock share excludes it.
--
-- The ingester writes the flag. An unknown observation never overwrites a
-- state a refresh already read (see storeRawProduct), so a daily listing sweep
-- cannot turn a known out-of-stock offer back into "in stock".
alter table offers
  add column if not exists stock_unknown boolean not null default false;

-- The per-store in-stock share reads known offers only; keep that read cheap.
create index if not exists offers_stock_known
  on offers (retailer_id)
  where not stock_unknown;

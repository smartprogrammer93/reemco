-- REEA-1846 — placeholder prices never reach shoppers.
--
-- A store that publishes "call for price" as a round amount (Wibi's 100000 /
-- 1000000 / 10000, a grocery 0.001) is not quoting a price. The offer row is
-- still stored with the source's own amount, but `price_available` says whether
-- that amount is a buyable price. Every shopper read filters on it, so a
-- placeholder can never set a lowest price, a card price, a deal, a price
-- alert or JSON-LD. `price_note` records why the amount was withheld.
--
-- Price history is the same: an observation of a placeholder is not a price
-- point. The column is default true so the append-only rows already stored
-- keep their meaning until the catalog re-run marks the placeholder ones.

alter table offers
  add column if not exists price_available boolean not null default true;
alter table offers
  add column if not exists price_note text;
-- A human decision on a withheld price is durable: the backfill and the ingest
-- guard skip a reviewed offer, so an accepted price is not suppressed again on
-- the next worker start.
alter table offers
  add column if not exists price_reviewed_at timestamptz;

-- The shopper read paths filter on price_available; this partial index keeps
-- the cheapest-price rollups a point read instead of a table scan.
create index if not exists offers_available_price
  on offers (product_id, price_kwd) where price_available;

alter table price_history
  add column if not exists price_available boolean not null default true;

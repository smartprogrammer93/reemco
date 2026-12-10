-- REEA-1920 — a promotion must state when it ends.
--
-- Before this, `ends_at` was nullable and every read treated null as "open
-- forever", so a bank-card offer seeded without an end date showed on the
-- product page indefinitely (review 7, carried finding #14). The schema now
-- requires an end date.
--
-- Rows stored without one get a conservative 30-day validity from the read
-- that stored them: the loader must re-read the source inside that window to
-- keep the row current, and every read hides an expired row. The backfill is
-- a policy window, not a claim the bank made.

update bank_card_offers
   set ends_at = fetched_at + interval '30 days'
 where ends_at is null;

update retailer_coupons
   set ends_at = fetched_at + interval '30 days'
 where ends_at is null;

alter table bank_card_offers alter column ends_at set not null;
alter table retailer_coupons alter column ends_at set not null;

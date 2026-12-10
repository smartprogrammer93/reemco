-- no-transaction
-- The guard added by 0022 is derived from offers + raw_offers, so every offer
-- already in the catalogue must be scored once at deploy. One statement, and
-- idempotent: the function clears every flag and recomputes it from the same
-- rows. Runs outside a transaction (no lock_timeout) because it touches every
-- offer row and would otherwise lose the race with a live ingest write.
select reemco_rebuild_suspect_offers();

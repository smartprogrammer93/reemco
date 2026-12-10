-- no-transaction
-- A model-token search reads the identities whose normalized code it carries.
-- The only indexes on product_identities lead with `kind` or `product_id`, so
-- that read walked the whole table; this one leads with `normalized`.
create index concurrently if not exists product_identities_normalized on product_identities (normalized);

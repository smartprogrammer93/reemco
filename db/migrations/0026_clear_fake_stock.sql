-- REEA-1918 — the old parsers fabricated "in stock" for Jarir (the Constructor
-- feed has no availability field) and for noon cards the listing's ItemList did
-- not cover. Those known states are not evidence, and the preserve-known rule
-- in storeRawProduct would keep a fabricated "known in stock" forever. Clear
-- them to unknown: the offer stays sellable, but the per-store in-stock share
-- counts it as unknown. A noon product-page refresh reads the real state;
-- Jarir's refresh reads the same silent feed and stays unknown.
update offers o
   set stock_unknown = true, updated_at = now()
  from retailers r
 where r.id = o.retailer_id
   and r.slug in ('jarir-kw', 'noon-kw')
   and not o.stock_unknown;

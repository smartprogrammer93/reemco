-- REEA-1918 — the matcher rebuild reactivated the archived Saudi-gift-card
-- products because their parked offers still existed. Delete the parked offers
-- (the raw_offers payload keeps the evidence) and archive the products left
-- with no offers, so no later pass can bring them back. A product that also
-- has a Kuwaiti offer keeps it.
with removed as (
  delete from offers where price_note = 'non_kw' returning product_id
)
update products p
   set status = 'archived', updated_at = now()
 where p.id in (select product_id from removed)
   -- The main query and the CTE share one snapshot, so the deleted rows are
   -- still visible here: a product that had any other offer keeps it and stays
   -- active; one that had only parked offers is archived.
   and not exists (
     select 1 from offers o
      where o.product_id = p.id
        and o.price_note is distinct from 'non_kw'
   );

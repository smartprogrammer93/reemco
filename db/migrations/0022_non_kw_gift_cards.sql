-- REEA-1918 — Saudi gift cards and region-locked digital codes are redeemable
-- only in Saudi Arabia, so a Kuwait shopper cannot use them. The Xcite
-- ingester now drops them; this cleans up what is already stored: park each
-- offer so it can never set a price, then archive the products that hold only
-- such offers. Kuwaiti gift cards (KWD, no region token) stay.
--
-- `SAR` and `KSA` are unambiguous currency/region codes. The bare word "Saudi"
-- only marks an item when it is also a gift card or digital code, because a
-- real Kuwait product can be named "Saudi Cushion".
--
-- `price_note` is the catalog's existing "not a buyable price" channel, and
-- every shopper read already filters on `price_available`, so a parked offer
-- stays as evidence without ever being served or refreshed back into a price.

update offers o
   set price_available = false,
       price_note = 'non_kw',
       updated_at = now()
 where exists (
   select 1
     from (
       select ro.payload
         from raw_offers ro
        where ro.retailer_id = o.retailer_id
          and ro.external_id = o.external_id
        order by ro.fetched_at desc
        limit 1
     ) latest
    where o.retailer_id = (select id from retailers where slug = 'xcite')
      and (
        (latest.payload->>'title') ~* '\m(SAR|KSA)\M|ريال سعودي|السعودية'
        or (
          (latest.payload->>'title') ~* '\mSaudi\M'
          and (
            (latest.payload->>'title') ~* '\m(gift|voucher|subscription|esd|wallet|card|store)\M'
            or coalesce(latest.payload->>'categorySlug', '') ~* 'gift|card|voucher|subscription'
          )
        )
      )
 );

-- Archive the products that now hold only parked offers. A product that still
-- has a Kuwaiti offer from any store stays active.
update products p
   set status = 'archived',
       updated_at = now()
 where p.status = 'active'
   and exists (select 1 from offers o where o.product_id = p.id)
   and not exists (
     select 1 from offers o
      where o.product_id = p.id
        and o.price_note is distinct from 'non_kw'
   );

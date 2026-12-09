-- REEA-1884 — a product split moves offers to a new product, but the image
-- rows were created against the old product. Move each image to the product
-- of the offer whose latest raw payload lists it. One-time repair for the
-- rows split before the split itself learned to move them; the split now
-- carries the images with the offers.
--
-- A data repair, not a new ledger: the marker is `schema_migrations`, the
-- same one every migration uses.
set local statement_timeout = 0;

create temp table image_realign on commit drop as
select distinct on (img.id)
       img.id as image_id,
       o.product_id as target_id,
       img.retailer_id,
       img.source_url
  from offers o
  join lateral (
    select payload
      from raw_offers
     where retailer_id = o.retailer_id and external_id = o.external_id
     order by fetched_at desc
     limit 1
  ) ro on true
 cross join lateral jsonb_array_elements_text(
   case when jsonb_typeof(ro.payload->'imageUrls') = 'array'
        then ro.payload->'imageUrls' else '[]'::jsonb end
 ) as u(url)
  join images img
    on img.retailer_id = o.retailer_id
   and img.source_url = u.url
 where img.product_id <> o.product_id
 order by img.id, o.product_id;

-- A target that already holds the same source URL keeps its row; drop the
-- duplicate instead of violating (product_id, source_url).
delete from images i
 using image_realign p
 where i.id = p.image_id
   and exists (
     select 1 from images t
      where t.product_id = p.target_id
        and t.retailer_id = p.retailer_id
        and t.source_url = p.source_url
   );

update images i
   set product_id = p.target_id
  from image_realign p
 where i.id = p.image_id;

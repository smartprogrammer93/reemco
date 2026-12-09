-- REEA-1884 — a product split moves offers to a new product, but the image
-- rows were created against the old product. Move each image to the product
-- of the offer whose latest raw payload lists it. One-time repair for the
-- rows split before the split itself learned to move them; the split now
-- carries the images with the offers.
--
-- A data repair, not a new ledger: the marker is `schema_migrations`, the
-- same one every migration uses. Batched by offer id so the repair does not
-- hold one giant sort over the whole catalog.
set local statement_timeout = 0;

do $$
declare
  last_id uuid := '00000000-0000-0000-0000-000000000000';
  batch uuid[];
  moved int := 0;
begin
  loop
    select array_agg(id) into batch
      from (select id from offers where id > last_id order by id limit 2000) b;
    exit when batch is null;
    last_id := batch[array_length(batch, 1)];

    create temp table if not exists image_realign_batch (
      image_id uuid primary key,
      target_id uuid not null,
      source_url text not null
    ) on commit drop;
    truncate image_realign_batch;

    insert into image_realign_batch (image_id, target_id, source_url)
    select distinct on (img.id)
           img.id, o.product_id, img.source_url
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
     where o.id = any(batch)
       and img.product_id <> o.product_id
     order by img.id, o.product_id;

    -- A target that already holds the same source URL keeps its row; drop the
    -- duplicate instead of violating (product_id, source_url).
    delete from images i
     using image_realign_batch p
     where i.id = p.image_id
       and exists (
         select 1 from images t
          where t.product_id = p.target_id
            and t.source_url = p.source_url
       );

    -- Two rows in the SAME batch can land on the same (target_id, source_url)
    -- when one photo is listed by two offers of the split. Keep one — a stored
    -- row wins, then the lowest image id — and drop the rest, which are
    -- duplicates under the same unique key.
    delete from image_realign_batch p
     using images pi
     where pi.id = p.image_id
       and exists (
         select 1
           from image_realign_batch q
           join images qi on qi.id = q.image_id
          where q.target_id = p.target_id
            and q.source_url = p.source_url
            and q.image_id <> p.image_id
            and ( (qi.status = 'stored') > (pi.status = 'stored')
                  or ((qi.status = 'stored') = (pi.status = 'stored')
                      and q.image_id < p.image_id) )
       );

    update images i
       set product_id = p.target_id
      from image_realign_batch p
     where i.id = p.image_id;

    get diagnostics moved = row_count;
  end loop;
end $$;

-- no-transaction
-- REEA-1950 — re-attach the photos of offers the matcher moved.
--
-- A path that reassigns `offers.product_id` without copying the offer's
-- `images` rows left Sultan Center 1,172 and Oscar 1,154 offers with a photo
-- URL in their latest raw payload but no row on the product they now sit on.
-- The rows were not deleted: Sultan holds 29,541 rows for 20,612 offers, so
-- they sit on the products those offers left. This copies the stored row back
-- (keeping its sha and rendition, so nothing is downloaded twice) and falls
-- back to a pending row for a URL that has no row anywhere. Idempotent: a
-- re-run is a no-op against the unique key.
with missing as materialized (
  select o.id, o.product_id, o.retailer_id, o.external_id
    from offers o
   where not exists (
           select 1 from images i
            where i.product_id = o.product_id and i.retailer_id = o.retailer_id
         )
)
insert into images (product_id, retailer_id, source_url, position, status, stored_path,
                    content_type, width, height, fetched_at, sha, renditions, bytes,
                    attempts, last_error)
select m.product_id, m.retailer_id, u.url, (u.ord - 1)::int,
       coalesce(i.status, 'pending'), i.stored_path, i.content_type, i.width, i.height,
       i.fetched_at, i.sha, coalesce(i.renditions, '{}'::jsonb), coalesce(i.bytes, 0),
       coalesce(i.attempts, 0), i.last_error
  from missing m
  join lateral (
         select ro.payload
           from raw_offers ro
          where ro.retailer_id = m.retailer_id and ro.external_id = m.external_id
          order by ro.fetched_at desc
          limit 1
       ) ro on true
 cross join lateral jsonb_array_elements_text(coalesce(ro.payload->'imageUrls', '[]'::jsonb))
        with ordinality as u(url, ord)
  left join lateral (
         select * from images i
          where i.retailer_id = m.retailer_id and i.source_url = u.url
            and i.product_id <> m.product_id
          order by (i.status = 'stored') desc
          limit 1
       ) i on true
on conflict do nothing;

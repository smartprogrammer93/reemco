-- REEA-1918 — the first Sephora re-fetch ran while an older worker was still
-- draining the queue, so it fetched the static Commerce Cloud host and stored
-- the red-X placeholder again. Move every stored Sephora photo URL to the
-- store's image-service host (same path) and re-queue it: the card and product
-- page then serve the real photo directly, and any worker that re-reads the row
-- fetches the host that renders it.
delete from images i
 using images n
 where i.retailer_id = (select id from retailers where slug = 'sephora-kw')
   and i.source_url like 'https://bkwk-prd.my.commercecloud.salesforce.com/%'
   and n.product_id = i.product_id
   and n.source_url = replace(
     i.source_url,
     'https://bkwk-prd.my.commercecloud.salesforce.com',
     'https://img-product.sephora.me/dw/image/v2/BKWK_PRD'
   );

update images i
   set source_url = replace(
         i.source_url,
         'https://bkwk-prd.my.commercecloud.salesforce.com',
         'https://img-product.sephora.me/dw/image/v2/BKWK_PRD'
       ),
       status = 'pending', sha = null, stored_path = null, renditions = '{}'::jsonb,
       content_type = null, width = null, height = null, bytes = 0,
       fetched_at = null, claimed_at = null, attempts = 0, last_error = null,
       requeued_at = now()
  from retailers r
 where i.retailer_id = r.id
   and r.slug = 'sephora-kw'
   and i.source_url like 'https://bkwk-prd.my.commercecloud.salesforce.com/%';

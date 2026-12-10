-- REEA-1918 — broken store images. Two one-time repairs.
--
-- 1) Sephora's photos were fetched from the Commerce Cloud static host, which
--    answers the box with a red-X placeholder. The adapter now fetches the
--    store's image-service host; re-queue the stored rows so they are re-read
--    through the adapter's image-URL rewrite.
--
-- 2) Taw9eel's grey-"9" placeholder is a valid image, so the worker stored it
--    as a product photo. Its content hash says it is not a photo: mark those
--    rows failed so the product resolves to another store's photo or the
--    category illustration.

update images i
   set status = 'pending', sha = null, stored_path = null, renditions = '{}'::jsonb,
       content_type = null, width = null, height = null, bytes = 0,
       fetched_at = null, claimed_at = null, attempts = 0, last_error = null,
       requeued_at = now()
  from retailers r
 where i.retailer_id = r.id
   and r.slug = 'sephora-kw'
   and i.status = 'stored';

update images
   set status = 'failed', last_error = 'placeholder', claimed_at = null
 where status = 'stored'
   and sha in (
     'bd5f01ce9763492d0f8ba1804f602c04',
     '4246b592708dee2032b3957e091fec6c',
     '8e912568065f8206210471ab9a762d98'
   );

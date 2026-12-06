-- The Eureka full sweep that ran before the index price-partition fix covered
-- only the first 3,000 of the 4,875 live index items (the index paginates its
-- first 3,000 records) but was recorded as ok, which holds off the next daily
-- sweep for 24 hours. Mark that run failed so the scheduler re-enqueues the
-- sweep with the fixed source; the run row keeps its counters and notes.
update ingest_runs
   set status = 'failed',
       notes = coalesce(nullif(notes, ''), '') ||
               case when coalesce(notes, '') = '' then '' else ' | ' end ||
               'truncated at 3000 of 4875 index items'
 where kind = 'full'
   and status = 'ok'
   and items_seen = 3000
   and retailer_id in (select id from retailers where slug = 'eureka');

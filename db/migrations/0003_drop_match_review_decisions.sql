-- The match review queue now lives in the matcher's `review_queue` table
-- (0002_matcher.sql), which carries its own pending/accepted/rejected state.
-- This page-local decision log from the first cut of /admin/match is unused.
drop table if exists match_review_decisions;

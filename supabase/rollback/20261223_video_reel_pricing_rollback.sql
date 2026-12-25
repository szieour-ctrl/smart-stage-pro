-- Undo 20261223_video_reel_pricing.sql. Run ONLY AFTER the previous site code is published again.
-- Columns are kept (they are additive and ignored by the previous code), so no record of a charge is lost.
drop function if exists public.video_claim_slot(uuid, date);
drop function if exists public.video_release_slot(uuid);
drop function if exists public.reel_consume_download_v2(text, uuid, uuid, date, integer, integer, integer);
drop function if exists public.reel_revert_download_v2(text, uuid, integer, uuid, date);

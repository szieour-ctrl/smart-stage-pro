-- Rollback for 20261223_ux001_phase2_smart_correct.sql. Removes the new functions only. The table, the two columns and every row
-- written through them are records of subscriber work and charges, and are kept. Deploy the previous Netlify build first.
drop function if exists ux_gallery(uuid);
drop function if exists ux_listing_library(uuid, uuid);
drop function if exists staged_register_source(uuid, uuid, uuid);
drop function if exists listing_asset_attach_original(uuid, uuid, text);
drop function if exists listing_asset_relabel(uuid, uuid, uuid, text, text, text);
drop function if exists sc_run_decide(uuid, uuid, text);
drop function if exists sc_run_complete(uuid, boolean, text, text, bigint, integer, integer, jsonb, boolean, boolean, boolean, boolean, integer);
drop function if exists sc_run_get(uuid);
drop function if exists sc_runs_create(uuid, uuid, uuid[], text, boolean, integer);
drop function if exists sc_quote(uuid, integer);
drop function if exists sc_expire(uuid);
drop function if exists ux_listing_gate(uuid, uuid);

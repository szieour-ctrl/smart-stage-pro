-- Rollback for 20261227_hero_metadata.sql. Older code never reads these, so leaving them in place is also safe.
-- Dropping the columns discards any Hero Shot style, composition and parent recorded since the migration.
drop function if exists hero_meta_register(uuid,uuid,text,text,uuid,boolean);
drop function if exists hero_render_record(uuid,text,text,text,text,text,text);
drop table if exists hero_render_log;
alter table staged_images drop constraint if exists staged_images_hero_style_chk;
alter table staged_images drop column if exists hero_style, drop column if exists hero_composition_ref, drop column if exists hero_parent_asset_id, drop column if exists hero_claim;

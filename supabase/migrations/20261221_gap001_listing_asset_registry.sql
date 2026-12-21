-- GAP-001 rev11 (applied to production Dec 21 2026 as migration gap001_listing_asset_registry_dark; no listing is activated). Additive only: no column or table is dropped or retyped, no existing row is changed by
-- the migration itself, and no existing code path has to change for it to be safe. Activation (per listing) and historical backfill
-- are separate steps: nothing here attributes any historical row, and a listing works as soon as it is activated.
--
-- Model: media_assets = the stored object (one row per distinct file per owner) + lineage + treatment.
--        listing_assets = which listing uses which asset (many listings may reference one asset). Deleting an association never deletes bytes.
-- Ownership: an asset belongs to exactly one owner; it can be linked only into that owner's listings; parent and root must have the same owner.
-- Privacy: newly registered assets are private. Private rows carry listing_slug = '' (enforced by a CHECK), so every existing query that
--          selects media_assets by slug (media-gallery.js, upload-original.js sequence counting) can never see them, and their keys live
--          outside every public bucket-policy prefix (smart-stage-originals/, smart-stage-finals/, listings/, staging-prospects/, smart-stage-thumbnails/).
-- Nothing here touches credit_ledger.

-- ---------------------------------------------------------------- media_assets: extend
alter table media_assets
  add column if not exists owner_user_id    uuid,
  add column if not exists owner_basis      text,          -- upload | slug_unique (backfill) ; null = ownership not verified
  add column if not exists asset_kind       text,
  add column if not exists root_asset_id    uuid references media_assets(id),
  add column if not exists parent_asset_id  uuid references media_assets(id),
  add column if not exists treatment        text,
  add column if not exists generation_type  text,
  add column if not exists provider         text,
  add column if not exists provider_ref     text,
  add column if not exists status           text not null default 'approved',
  add column if not exists disclosure_class text,
  add column if not exists access           text not null default 'public',
  add column if not exists content_sha256   text,
  add column if not exists byte_size        bigint,
  add column if not exists width            integer,
  add column if not exists height           integer,
  add column if not exists orig_filename    text,
  add column if not exists processing_key   text,          -- optimized working copy; the native original is never overwritten
  add column if not exists staged_image_id  uuid,
  add column if not exists external_photo_id uuid,
  add column if not exists hero_final_id    uuid,
  add column if not exists lineage_status   text,
  add column if not exists approved_at      timestamptz;

do $$ begin alter table media_assets add constraint media_assets_status_chk check (status in ('draft','approved','rejected','superseded')); exception when duplicate_object then null; end $$;
do $$ begin alter table media_assets add constraint media_assets_access_chk check (access in ('public','private')); exception when duplicate_object then null; end $$;
do $$ begin alter table media_assets add constraint media_assets_kind_chk check (asset_kind is null or asset_kind in ('source_original','camera_ready','enhanced','staged','hero_final','hero_clean','derived')); exception when duplicate_object then null; end $$;
do $$ begin alter table media_assets add constraint media_assets_lineage_chk check (lineage_status is null or lineage_status in ('exact','unrecorded','unverified','n/a')); exception when duplicate_object then null; end $$;
do $$ begin alter table media_assets add constraint media_assets_basis_chk check (owner_basis is null or owner_basis in ('upload','slug_unique')); exception when duplicate_object then null; end $$;
-- Legacy invisibility: a private asset can never carry a real listing slug.
do $$ begin alter table media_assets add constraint media_assets_private_noslug_chk check (access <> 'private' or listing_slug = ''); exception when duplicate_object then null; end $$;
do $$ begin alter table media_assets add constraint media_assets_private_owned_chk check (access <> 'private' or owner_user_id is not null); exception when duplicate_object then null; end $$;

create unique index if not exists media_assets_owner_sha_uq on media_assets (owner_user_id, content_sha256)
  where owner_user_id is not null and content_sha256 is not null and asset_kind in ('source_original','camera_ready');
create index if not exists media_assets_root_idx   on media_assets (root_asset_id)   where root_asset_id is not null;
create index if not exists media_assets_parent_idx on media_assets (parent_asset_id) where parent_asset_id is not null;
create unique index if not exists media_assets_staged_uq    on media_assets (staged_image_id)    where staged_image_id is not null;
create unique index if not exists media_assets_extphoto_uq  on media_assets (external_photo_id)  where external_photo_id is not null;
create unique index if not exists media_assets_herofinal_uq on media_assets (hero_final_id)      where hero_final_id is not null;

-- Parent and root must exist, be owned by the same verified owner, and agree with each other. No cycles.
create or replace function media_assets_lineage_guard() returns trigger language plpgsql as $$
declare po uuid; ro uuid; pr uuid;
begin
  if new.parent_asset_id is null and new.root_asset_id is null then return new; end if;
  if new.owner_user_id is null then raise exception 'LINEAGE_UNOWNED' using errcode = 'P0001'; end if;
  if new.parent_asset_id is not null then
    if new.parent_asset_id = new.id then raise exception 'LINEAGE_CYCLE' using errcode = 'P0001'; end if;
    select owner_user_id, root_asset_id into po, pr from media_assets where id = new.parent_asset_id;
    if po is null or po <> new.owner_user_id then raise exception 'LINEAGE_OWNER_MISMATCH' using errcode = 'P0001'; end if;
    if new.root_asset_id is not null and new.root_asset_id <> coalesce(pr, new.parent_asset_id) then
      raise exception 'LINEAGE_ROOT_MISMATCH' using errcode = 'P0001'; end if;
  end if;
  if new.root_asset_id is not null and new.root_asset_id <> new.id then
    select owner_user_id into ro from media_assets where id = new.root_asset_id;
    if ro is null or ro <> new.owner_user_id then raise exception 'LINEAGE_OWNER_MISMATCH' using errcode = 'P0001'; end if;
  end if;
  return new;
end $$;
drop trigger if exists media_assets_lineage_guard_t on media_assets;
create trigger media_assets_lineage_guard_t before insert or update of owner_user_id, parent_asset_id, root_asset_id on media_assets
  for each row execute function media_assets_lineage_guard();

-- ---------------------------------------------------------------- activation: per listing, independent of any backfill
create table if not exists registry_activation (
  listing_id   uuid primary key references listings(id),
  activated_at timestamptz not null default now(),
  activated_by text
);
alter table registry_activation enable row level security;

create or replace function listing_registry_activate(p_listing uuid, p_by text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from listings where id = p_listing) then return jsonb_build_object('ok', false, 'error', 'NO_LISTING'); end if;
  if listing_is_frozen(p_listing) then return jsonb_build_object('ok', false, 'error', 'FROZEN'); end if;
  insert into registry_activation(listing_id, activated_by) values (p_listing, p_by) on conflict (listing_id) do nothing;
  return jsonb_build_object('ok', true);
end $$;
create or replace function listing_registry_active(p_listing uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$ select exists (select 1 from registry_activation where listing_id = p_listing) $$;


-- ---------------------------------------------------------------- frozen listings (Dec 21, 2026 directive)
-- A frozen listing is excluded from activation, backfill, lineage backfill, reassignment, deletion and cleanup until Sam lifts the freeze.
-- The 1515 Demo St landing-page property and the Blackpoint Ct listings are frozen as a precaution. Existing functionality is untouched:
-- nothing in this migration changes a frozen listing's rows.
create table if not exists registry_frozen (
  listing_id uuid primary key,
  reason     text not null,
  frozen_by  text,
  frozen_at  timestamptz not null default now()
);
alter table registry_frozen enable row level security;
insert into registry_frozen(listing_id, reason, frozen_by) values
  ('e80bd134-e7a0-4b86-8022-2180dfba2d6b', '1515 Demo St landing-page listing (szregsolo_1515demost_072726)', 'Sam 2026-12-21'),
  ('b3f963f3-f3b6-4853-b2d6-f4db7576e9ce', '3027 Blackpoint Ct (072726) - same property as the landing page', 'Sam 2026-12-21'),
  ('75913ca5-4da7-446f-a018-dfb1c8314743', '3027 Blackpoint Ct (081526) - precaution until relationship verified', 'Sam 2026-12-21'),
  ('3c45ffb0-5ecd-460d-bc24-0d1665aba334', '3037 Blackpoint Ct - precaution until relationship verified', 'Sam 2026-12-21')
on conflict (listing_id) do nothing;
create or replace function listing_is_frozen(p_listing uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$ select exists (select 1 from registry_frozen where listing_id = p_listing) $$;
-- Used by any future cleanup, reassignment or delete job: an asset is protected if a frozen listing references it in any way.
create or replace function asset_is_frozen_protected(p_asset uuid) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return exists (select 1 from listing_assets la where la.asset_id = p_asset and la.listing_id in (select listing_id from registry_frozen))
      or exists (select 1 from media_assets m join listings l on l.slug = m.listing_slug where m.id = p_asset and l.id in (select listing_id from registry_frozen))
      or exists (select 1 from staged_images s where s.source_asset_id = p_asset and s.listing_id in (select listing_id from registry_frozen));
end $$;

-- ---------------------------------------------------------------- listing_assets: associations
create table if not exists listing_assets (
  id          uuid primary key default gen_random_uuid(),
  listing_id  uuid not null references listings(id),
  asset_id    uuid not null references media_assets(id),
  room_label  text,
  room_group  text,
  role        text not null default 'source' check (role in ('source','staged','hero','clean','reference')),
  position    integer,
  hidden      boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (listing_id, asset_id)
);
create index if not exists listing_assets_listing_idx on listing_assets (listing_id) where not hidden;
alter table listing_assets enable row level security;

-- Unowned assets are rejected; cross-owner links are rejected; parent and root owners are re-verified.
create or replace function listing_assets_owner_guard() returns trigger language plpgsql as $$
declare lo uuid; a media_assets%rowtype; po uuid; ro uuid;
begin
  select user_id into lo from listings where id = new.listing_id;
  select * into a from media_assets where id = new.asset_id;
  if a.owner_user_id is null then raise exception 'UNOWNED_ASSET' using errcode = 'P0001'; end if;
  if lo is distinct from a.owner_user_id then raise exception 'OWNER_MISMATCH' using errcode = 'P0001'; end if;
  if a.parent_asset_id is not null then
    select owner_user_id into po from media_assets where id = a.parent_asset_id;
    if po is distinct from a.owner_user_id then raise exception 'LINEAGE_OWNER_MISMATCH' using errcode = 'P0001'; end if;
  end if;
  if a.root_asset_id is not null then
    select owner_user_id into ro from media_assets where id = a.root_asset_id;
    if ro is distinct from a.owner_user_id then raise exception 'LINEAGE_OWNER_MISMATCH' using errcode = 'P0001'; end if;
  end if;
  return new;
end $$;
drop trigger if exists listing_assets_owner_guard_t on listing_assets;
create trigger listing_assets_owner_guard_t before insert or update of listing_id, asset_id on listing_assets
  for each row execute function listing_assets_owner_guard();

-- ---------------------------------------------------------------- Hero lineage on the compliance record
alter table staged_images
  add column if not exists source_asset_id uuid references media_assets(id),
  add column if not exists source_sha256   text,        -- the Camera Ready file the subscriber chose, recorded even while its save is still in flight
  add column if not exists lineage_status  text;
do $$ begin alter table staged_images add constraint staged_images_lineage_chk check (lineage_status is null or lineage_status in ('exact','pending','unrecorded','unverified','n/a')); exception when duplicate_object then null; end $$;
create index if not exists staged_images_pending_src_idx on staged_images (user_id, source_sha256) where lineage_status = 'pending';

-- ---------------------------------------------------------------- treatment: explicit evidence only; unknown stays unknown
create or replace function ssp_treatment(p_badge text, p_mode text, p_hero boolean) returns text
language sql immutable as $$
  select case
    when p_hero and p_badge = 'virtually_staged'                                   then 'hero_virtually_staged'
    when p_hero and p_badge = 'digitally_enhanced'                                 then 'hero_digitally_enhanced'
    when p_hero and p_badge is null and p_mode in ('vacant_stage','clean_and_stage') then 'hero_virtually_staged'
    when p_hero and p_badge is null and p_mode in ('photo_enhancement','exterior_enhancement','declutter') then 'hero_digitally_enhanced'
    when p_hero                                                                     then 'hero_unknown'
    when p_badge = 'virtually_staged'                                               then 'virtually_staged'
    when p_badge = 'digitally_enhanced'                                             then 'digitally_enhanced'
    when p_mode in ('vacant_stage','clean_and_stage')                               then 'virtually_staged'
    when p_mode in ('photo_enhancement','exterior_enhancement','declutter')         then 'digitally_enhanced'
    else 'unknown' end
$$;

-- A Hero Shot recorded while its source photo was still being saved is completed as soon as that photo is registered for the same owner and listing.
create or replace function ssp_resolve_pending_lineage(p_user uuid, p_listing uuid, p_asset uuid, p_sha text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  update staged_images set source_asset_id = p_asset, lineage_status = 'exact'
   where user_id = p_user and listing_id = p_listing and lineage_status = 'pending' and source_sha256 = p_sha and is_hero_shot;
  get diagnostics n = row_count; return n;
end $$;

-- ---------------------------------------------------------------- save / link (no credits, no generation)
create or replace function listing_asset_save(
  p_user uuid, p_listing uuid, p_s3_key text, p_sha256 text, p_kind text default 'camera_ready',
  p_room text default null, p_filename text default null, p_width int default null, p_height int default null,
  p_bytes bigint default null, p_thumb text default null, p_processing text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare lo uuid; a media_assets%rowtype; created boolean := false; la uuid; pfx text := 'private-inventory/' || p_user::text || '/';
begin
  select user_id into lo from listings where id = p_listing;
  if lo is null or lo <> p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  if listing_is_frozen(p_listing) then return jsonb_build_object('ok',false,'error','FROZEN'); end if;
  if not listing_registry_active(p_listing) then return jsonb_build_object('ok',false,'error','REGISTRY_NOT_ACTIVE'); end if;
  if p_kind not in ('source_original','camera_ready') then return jsonb_build_object('ok',false,'error','BAD_KIND'); end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok',false,'error','BAD_HASH'); end if;
  if p_s3_key is null or left(p_s3_key, length(pfx)) <> pfx or p_s3_key like '%..%' or p_s3_key like '%/_incoming/%'
     or (p_thumb is not null and (left(p_thumb, length(pfx)) <> pfx or p_thumb like '%/_incoming/%')) or (p_processing is not null and (left(p_processing, length(pfx)) <> pfx or p_processing like '%/_incoming/%'))
  then return jsonb_build_object('ok',false,'error','BAD_KEY'); end if;

  select * into a from media_assets where owner_user_id = p_user and content_sha256 = p_sha256 and asset_kind in ('source_original','camera_ready');
  if not found then
    insert into media_assets(listing_slug, room, image_type, s3_key, thumbnail_key, owner_user_id, owner_basis, asset_kind, treatment,
        status, access, content_sha256, byte_size, width, height, orig_filename, processing_key, lineage_status, approved_at)
    values ('', coalesce(p_room,''), 'original', p_s3_key, p_thumb, p_user, 'upload', p_kind, 'none',
        'approved', 'private', p_sha256, p_bytes, p_width, p_height, p_filename, p_processing, 'n/a', now())
    on conflict (owner_user_id, content_sha256) where owner_user_id is not null and content_sha256 is not null
        and asset_kind in ('source_original','camera_ready') do nothing
    returning * into a;
    if found then
      created := true;
      update media_assets set root_asset_id = id where id = a.id returning * into a;
    else
      select * into a from media_assets where owner_user_id = p_user and content_sha256 = p_sha256 and asset_kind in ('source_original','camera_ready');
    end if;
  end if;
  insert into listing_assets(listing_id, asset_id, room_label, role) values (p_listing, a.id, p_room, 'source')
    on conflict (listing_id, asset_id) do nothing returning id into la;
  perform ssp_resolve_pending_lineage(p_user, p_listing, a.id, p_sha256);
  return jsonb_build_object('ok',true,'asset_id',a.id,'created',created,'linked',la is not null);
end $$;

create or replace function listing_asset_link(p_user uuid, p_listing uuid, p_asset uuid, p_room text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare lo uuid; ao uuid; la uuid;
begin
  select user_id into lo from listings where id = p_listing;
  select owner_user_id into ao from media_assets where id = p_asset;
  if lo is null or lo <> p_user or ao is null or ao <> p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  if listing_is_frozen(p_listing) then return jsonb_build_object('ok',false,'error','FROZEN'); end if;
  if not listing_registry_active(p_listing) then return jsonb_build_object('ok',false,'error','REGISTRY_NOT_ACTIVE'); end if;
  insert into listing_assets(listing_id, asset_id, room_label) values (p_listing, p_asset, p_room)
    on conflict (listing_id, asset_id) do nothing returning id into la;
  perform ssp_resolve_pending_lineage(p_user, p_listing, p_asset, (select content_sha256 from media_assets where id = p_asset));
  return jsonb_build_object('ok',true,'linked', la is not null);
end $$;

-- Gallery / SSPP picker read, scoped to the signed-in owner and an active listing. Private rows only ever leave through here.
create or replace function listing_assets_for(p_user uuid, p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare lo uuid;
begin
  select user_id into lo from listings where id = p_listing;
  if lo is null or lo <> p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  if not listing_registry_active(p_listing) then return jsonb_build_object('ok',true,'active',false,'assets','[]'::jsonb); end if;
  return jsonb_build_object('ok',true,'active',true,'assets', coalesce((
    select jsonb_agg(jsonb_build_object('asset_id',a.id,'association_id',la.id,'room',la.room_label,'role',la.role,'kind',a.asset_kind,
        'treatment',a.treatment,'status',a.status,'access',a.access,'s3_key',a.s3_key,'thumbnail_key',a.thumbnail_key,
        'processing_key',a.processing_key,'width',a.width,'height',a.height,'filename',a.orig_filename,'root_asset_id',a.root_asset_id,
        'parent_asset_id',a.parent_asset_id,'lineage_status',a.lineage_status) order by la.position nulls last, la.created_at)
    from listing_assets la join media_assets a on a.id = la.asset_id
    where la.listing_id = p_listing and not la.hidden and a.owner_user_id = p_user and a.status in ('approved','draft')), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- Hero source registration at creation time
-- The caller (the Hero accept path) names the Camera Ready source the subscriber chose. Ownership of the source and of the compliance
-- row, and the source's association with the same listing, are all verified. Anything else is refused; nothing is inferred.
create or replace function hero_register_source(p_user uuid, p_staged uuid, p_asset uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s staged_images%rowtype; a media_assets%rowtype;
begin
  select * into s from staged_images where id = p_staged;
  if not found or s.user_id <> p_user or not coalesce(s.is_hero_shot,false) then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  select * into a from media_assets where id = p_asset;
  if not found or a.owner_user_id is null or a.owner_user_id <> p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  if a.asset_kind not in ('source_original','camera_ready') then return jsonb_build_object('ok',false,'error','NOT_A_SOURCE'); end if;
  if not exists (select 1 from listing_assets where listing_id = s.listing_id and asset_id = a.id) then
    return jsonb_build_object('ok',false,'error','SOURCE_NOT_IN_LISTING'); end if;
  update staged_images set source_asset_id = a.id, lineage_status = 'exact' where id = s.id;
  return jsonb_build_object('ok',true,'source_asset_id',a.id);
end $$;

-- Same as hero_register_source, but by file hash: used when the Hero Shot is created before the original save has finished.
-- If the photo is already registered for this owner and listing the lineage is exact now; if it is not registered yet the claim is kept as
-- 'pending' and completed by the save. A hash that matches a photo registered for a different listing is refused. Nothing is inferred.
create or replace function hero_register_source_hash(p_user uuid, p_staged uuid, p_sha text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s staged_images%rowtype; a media_assets%rowtype;
begin
  if p_sha is null or p_sha !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok',false,'error','BAD_HASH'); end if;
  select * into s from staged_images where id = p_staged;
  if not found or s.user_id <> p_user or not coalesce(s.is_hero_shot,false) then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  if s.lineage_status is not null and s.lineage_status <> 'pending' then return jsonb_build_object('ok',false,'error','SOURCE_CONFLICT'); end if;
  select * into a from media_assets where owner_user_id = p_user and content_sha256 = p_sha and asset_kind in ('source_original','camera_ready');
  if found then
    if not exists (select 1 from listing_assets where listing_id = s.listing_id and asset_id = a.id) then
      return jsonb_build_object('ok',false,'error','SOURCE_NOT_IN_LISTING'); end if;
    update staged_images set source_asset_id = a.id, source_sha256 = p_sha, lineage_status = 'exact' where id = s.id;
    return jsonb_build_object('ok',true,'source_asset_id',a.id,'status','exact');
  end if;
  update staged_images set source_sha256 = p_sha, lineage_status = 'pending' where id = s.id;
  return jsonb_build_object('ok',true,'status','pending');
end $$;

-- ---------------------------------------------------------------- canonical S3 key from a URL (exact, never a suffix match)
-- https only; host must equal the configured bucket host exactly; query and fragment dropped; percent-escapes decoded once;
-- the result must be a clean relative key (no empty, '.' or '..' segments).
create or replace function ssp_url_decode(p text) returns text language plpgsql immutable as $$
declare outb bytea := ''::bytea; i int := 1; n int := length(p); ch text;
begin
  while i <= n loop
    ch := substr(p, i, 1);
    if ch = '%' and i + 2 <= n and substr(p, i+1, 2) ~ '^[0-9A-Fa-f]{2}$' then
      outb := outb || decode(substr(p, i+1, 2), 'hex'); i := i + 3;
    else outb := outb || convert_to(ch, 'UTF8'); i := i + 1; end if;
  end loop;
  return convert_from(outb, 'UTF8');
exception when others then return null;
end $$;

create or replace function ssp_s3_key_from_url(p_url text, p_bucket_host text) returns text language plpgsql immutable as $$
declare rest text; host text; path text; k text; seg text;
begin
  if p_url is null or p_bucket_host is null or p_url !~ '^https://' then return null; end if;
  rest := substr(p_url, 9);
  host := split_part(rest, '/', 1);
  if lower(host) <> lower(p_bucket_host) then return null; end if;
  path := substr(rest, length(host) + 1);
  path := split_part(split_part(path, '#', 1), '?', 1);
  k := ssp_url_decode(ltrim(path, '/'));
  if k is null or k = '' then return null; end if;
  foreach seg in array string_to_array(k, '/') loop
    if seg in ('', '.', '..') then return null; end if;
  end loop;
  return k;
end $$;

-- ---------------------------------------------------------------- backfill: separate from activation, dry-run by default, never guesses
-- p_only restricts the run to ONE listing (used to attribute a single new, unambiguous listing without touching history).
create or replace function listing_assets_backfill(p_dry boolean default true, p_exclude uuid[] default '{}', p_only uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n_unamb int; n_amb int; n_prosp int; n_excl int; n_linked int := 0; n_owned int := 0;
begin
  p_exclude := coalesce(p_exclude,'{}') || coalesce((select array_agg(listing_id) from registry_frozen),'{}');   -- frozen listings are always excluded
  create temporary table if not exists _amb (asset_id uuid) on commit drop; truncate _amb;
  insert into _amb select m.id from media_assets m where (select count(*) from listings l where l.slug = m.listing_slug) > 1;
  select count(*) into n_amb   from _amb a join media_assets m on m.id = a.asset_id where m.owner_user_id is null and m.access = 'public';
  select count(*) into n_prosp from media_assets where s3_key like 'staging-prospects/%' and owner_user_id is null;
  select count(*) into n_excl  from media_assets m join listings l on l.slug = m.listing_slug
     where m.owner_user_id is null and m.access = 'public' and l.id = any(p_exclude) and m.id not in (select asset_id from _amb);
  select count(*) into n_unamb from media_assets m join listings l on l.slug = m.listing_slug
     where m.owner_user_id is null and m.access = 'public' and m.id not in (select asset_id from _amb) and not (l.id = any(p_exclude))
       and m.s3_key not like 'staging-prospects/%' and (p_only is null or l.id = p_only);
  if not p_dry then
    update media_assets m set owner_user_id = l.user_id, owner_basis = 'slug_unique',
           asset_kind = coalesce(m.asset_kind, case when m.image_type = 'original' then 'source_original' else 'enhanced' end),
           lineage_status = coalesce(m.lineage_status, case when m.image_type = 'original' then 'n/a' else 'unrecorded' end)
      from listings l
     where l.slug = m.listing_slug and m.owner_user_id is null and m.access = 'public' and m.id not in (select asset_id from _amb)
       and not (l.id = any(p_exclude)) and m.s3_key not like 'staging-prospects/%' and (p_only is null or l.id = p_only);
    get diagnostics n_owned = row_count;
    insert into listing_assets(listing_id, asset_id, room_label, role)
      select l.id, m.id, nullif(m.room,''), case when m.image_type = 'original' then 'source' else 'staged' end
        from media_assets m join listings l on l.slug = m.listing_slug
       where m.owner_user_id = l.user_id and m.owner_basis = 'slug_unique' and m.access = 'public' and m.id not in (select asset_id from _amb)
         and not (l.id = any(p_exclude)) and m.s3_key not like 'staging-prospects/%' and (p_only is null or l.id = p_only)
      on conflict (listing_id, asset_id) do nothing;
    get diagnostics n_linked = row_count;
  end if;
  return jsonb_build_object('dry', p_dry, 'unambiguous_attributable', n_unamb, 'ambiguous_slug_skipped', n_amb,
     'prospecting_prefix_skipped', n_prosp, 'excluded_listing_rows', n_excl, 'owners_set', n_owned, 'associations_written', n_linked);
end $$;

-- Hero lineage recovery: canonical key EQUALITY on the configured bucket host; the asset must be a source original with a verified owner who
-- is the staged row's owner, and exactly one asset may carry that key. A key match whose owner cannot be verified is 'unverified' (no link).
-- Everything else is 'unrecorded'. Never inferred from appearance or from a suffix.
create or replace function hero_lineage_backfill(p_dry boolean default true, p_exclude uuid[] default '{}', p_bucket_host text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n_exact int; n_unver int; n_unrec int;
begin
  p_exclude := coalesce(p_exclude,'{}') || coalesce((select array_agg(listing_id) from registry_frozen),'{}');   -- frozen listings are always excluded
  if p_bucket_host is null then return jsonb_build_object('ok', false, 'error', 'BUCKET_HOST_REQUIRED'); end if;
  create temporary table if not exists _hl (staged_id uuid, asset_id uuid, verified boolean) on commit drop; truncate _hl;
  insert into _hl
    select s.id, m.id,
           (m.owner_user_id is not null and m.owner_user_id = s.user_id and m.image_type = 'original')
      from staged_images s
      join media_assets m on m.s3_key = ssp_s3_key_from_url(s.cloudinary_original_url, p_bucket_host)
     where s.is_hero_shot and s.lineage_status is null and not (s.listing_id = any(p_exclude))
       and (select count(*) from media_assets m2 where m2.s3_key = m.s3_key) = 1;
  select count(*) into n_exact from _hl where verified;
  select count(*) into n_unver from _hl where not verified;
  select count(*) into n_unrec from staged_images s
   where s.is_hero_shot and s.lineage_status is null and not (s.listing_id = any(p_exclude)) and s.id not in (select staged_id from _hl);
  if not p_dry then
    update staged_images s set source_asset_id = h.asset_id, lineage_status = 'exact' from _hl h where s.id = h.staged_id and h.verified;
    update staged_images s set lineage_status = 'unverified' from _hl h where s.id = h.staged_id and not h.verified;
    update staged_images s set lineage_status = 'unrecorded'
     where s.is_hero_shot and s.lineage_status is null and not (s.listing_id = any(p_exclude));
  end if;
  return jsonb_build_object('ok', true, 'dry', p_dry, 'exact', n_exact, 'unverified', n_unver, 'unrecorded', n_unrec);
end $$;


-- ---------------------------------------------------------------- Walkthrough: video_job_frames stores the stable asset id (Dec 21, 2026)
-- A Walkthrough that uses a saved Camera Ready photo records its asset id here; the signed link is minted at dispatch and never stored.
-- Legacy frames leave the column null. Additive and nullable.
do $$ begin
  if to_regclass('public.video_job_frames') is not null then
    alter table video_job_frames add column if not exists asset_id uuid references media_assets(id);
    create index if not exists video_job_frames_asset_idx on video_job_frames(asset_id) where asset_id is not null;
  end if;
end $$;

-- ---------------------------------------------------------------- the single read view for server-side consumers (service role only)
create or replace view listing_assets_v as
select la.listing_id, la.id as association_id, la.room_label, la.room_group, la.role, la.position, la.hidden,
       a.id as asset_id, a.owner_user_id, a.asset_kind, a.root_asset_id, a.parent_asset_id, a.treatment, a.status,
       a.disclosure_class, a.access, a.s3_key, a.thumbnail_key, a.processing_key, a.width, a.height, a.lineage_status,
       a.created_at as asset_created_at
from listing_assets la join media_assets a on a.id = la.asset_id;
revoke all on listing_assets_v from public, anon, authenticated;

-- ---------------------------------------------------------------- privileges: server-only
do $$ declare f text; begin
  foreach f in array array[
    'listing_asset_save(uuid,uuid,text,text,text,text,text,int,int,bigint,text,text)',
    'listing_asset_link(uuid,uuid,uuid,text)', 'listing_assets_for(uuid,uuid)', 'hero_register_source(uuid,uuid,uuid)',
    'listing_registry_activate(uuid,text)', 'listing_registry_active(uuid)',
    'listing_assets_backfill(boolean,uuid[],uuid)', 'hero_lineage_backfill(boolean,uuid[],text)',
    'listing_is_frozen(uuid)', 'asset_is_frozen_protected(uuid)',
    'hero_register_source_hash(uuid,uuid,text)', 'ssp_resolve_pending_lineage(uuid,uuid,uuid,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
exception when undefined_object then null; end $$;

-- ROLLBACK, preferred = DEACTIVATE (nothing is dropped, no saved photo or association is lost):
--   delete from registry_activation where listing_id = '<listing>';        -- one listing back to legacy behaviour
--   delete from registry_activation;                                         -- every listing back to legacy behaviour (data stays)
-- The new columns, tables and functions are additive and unused by any legacy code path, so they can stay in place indefinitely.
-- Destructive removal (only on explicit instruction, after exporting listing_assets and media_assets rows where owner_user_id is not null):
--   drop function listing_assets_backfill(boolean,uuid[],uuid), hero_lineage_backfill(boolean,uuid[],text), hero_register_source(uuid,uuid,uuid), hero_register_source_hash(uuid,uuid,text),
--     ssp_resolve_pending_lineage(uuid,uuid,uuid,text), listing_assets_for(uuid,uuid), listing_asset_save(uuid,uuid,text,text,text,text,text,int,int,bigint,text,text), listing_asset_link(uuid,uuid,uuid,text),
--     listing_registry_activate(uuid,text), listing_registry_active(uuid), ssp_treatment(text,text,boolean), ssp_s3_key_from_url(text,text), ssp_url_decode(text), listing_is_frozen(uuid), asset_is_frozen_protected(uuid);
--   drop view listing_assets_v; drop table listing_assets, registry_activation, registry_frozen; drop function listing_assets_owner_guard(), media_assets_lineage_guard();
--   alter table staged_images drop column source_asset_id, drop column source_sha256, drop column lineage_status;  alter table video_job_frames drop column asset_id;
--   alter table media_assets: drop the added constraints, then each added column.

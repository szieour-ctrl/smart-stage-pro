-- GAP-001B (Dec 21, 2026): the original photograph behind a Hero Shot, shown on the Compliance Page through the listing asset registry.
-- ADDITIVE and idempotent. Nothing existing is changed, no historical row is touched, no backfill, no credits.
--
-- Model. A Hero Shot's source is a Camera Ready photo in the persistent listing library (staged_images.source_asset_id, lineage_status 'exact').
-- To disclose it publicly the registry holds ONE public disclosure copy per source photograph: a media_assets row with asset_kind 'derived',
-- disclosure_class 'original_disclosure', parent = the private source asset, under listings/<slug>/originals/. Every Hero Shot made from the same
-- original resolves to that same row, so the photograph is stored once. The private-inventory key never leaves the server and no public URL is
-- ever built from it. Nothing is inferred: a Hero Shot without verified ('exact') lineage resolves to nothing.
--
-- Resolution is by registry reference, never by a stored URL: compliance_hero_originals() returns, for staged finals, the disclosure copy's key.

-- one disclosure copy per source photograph
create unique index if not exists media_assets_disclosure_uq on media_assets (parent_asset_id)
  where disclosure_class = 'original_disclosure' and parent_asset_id is not null;

-- ---------------------------------------------------------------- required-but-unresolved disclosure state (Sam, Dec 21 15:19)
-- A failure to register a disclosure original NEVER costs the subscriber a generated Hero Shot, a regeneration or a credit, and never fails silently:
-- the Hero Shot is kept, a pending record says what is missing and why, recovery is idempotent, and an asset with an unresolved record is not "ready"
-- for compliance publication. Shared by SSP and SSPP: kind names the disclosure being required ('hero_original' now; reel/video/recomposed later).
create table if not exists disclosure_requirements (
  staged_id        uuid primary key references staged_images(id),
  listing_id       uuid not null,
  user_id          uuid not null,
  kind             text not null default 'hero_original',
  state            text not null default 'pending' check (state in ('pending','resolved')),
  reason           text,
  attempts         integer not null default 1,
  first_failed_at  timestamptz not null default now(),
  last_attempt_at  timestamptz not null default now(),
  resolved_asset_id uuid,
  resolved_at      timestamptz
);
create index if not exists disclosure_requirements_listing_idx on disclosure_requirements(listing_id) where state = 'pending';
alter table disclosure_requirements enable row level security;

-- open or update a pending requirement; applies only to an owned Hero Shot on a registry-active, non-frozen listing (everything else is legacy behaviour)
create or replace function disclosure_requirement_mark(p_user uuid, p_staged uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s staged_images%rowtype;
begin
  select * into s from staged_images where id = p_staged;
  if not found or s.user_id is distinct from p_user or not coalesce(s.is_hero_shot,false) then return jsonb_build_object('ok',false,'error','NOT_APPLICABLE'); end if;
  if listing_is_frozen(s.listing_id) or not listing_registry_active(s.listing_id) then return jsonb_build_object('ok',false,'error','NOT_APPLICABLE'); end if;
  if s.cloudinary_original_url is not null and not exists (select 1 from disclosure_requirements where staged_id = p_staged and state = 'pending')
     then return jsonb_build_object('ok',true,'state','not_required'); end if;
  insert into disclosure_requirements(staged_id, listing_id, user_id, reason) values (p_staged, s.listing_id, p_user, left(coalesce(p_reason,'UNKNOWN'),80))
  on conflict (staged_id) do update set reason = left(coalesce(p_reason,'UNKNOWN'),80), attempts = disclosure_requirements.attempts + 1, last_attempt_at = now(),
     state = case when disclosure_requirements.state = 'resolved' then 'resolved' else 'pending' end;
  return jsonb_build_object('ok',true,'state',(select state from disclosure_requirements where staged_id = p_staged));
end $$;

-- readiness of a listing's disclosures, for the owner's recovery list and for any release gate
create or replace function disclosure_ready(p_user uuid, p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare lo uuid; u jsonb;
begin
  select user_id into lo from listings where id = p_listing;
  if lo is null or lo is distinct from p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('stagedId',d.staged_id,'kind',d.kind,'reason',d.reason,'attempts',d.attempts,'lastAttemptAt',d.last_attempt_at,'room',s.room_type) order by d.first_failed_at),'[]'::jsonb)
    into u from disclosure_requirements d join staged_images s on s.id = d.staged_id where d.listing_id = p_listing and d.state = 'pending';
  return jsonb_build_object('ok',true,'ready', jsonb_array_length(u) = 0, 'unresolved', u);
end $$;

-- the Compliance Page asks which of these staged finals are still waiting for their required disclosure (service role)
create or replace function compliance_pending_staged(p_staged_urls text[]) returns table(staged_url text)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.cloudinary_staged_url from staged_images s join disclosure_requirements d on d.staged_id = s.id and d.state = 'pending' where s.cloudinary_staged_url = any(p_staged_urls);
$$;

-- ---------------------------------------------------------------- what may be published, and what already is
create or replace function disclosure_original_source(p_user uuid, p_staged uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s staged_images%rowtype; l listings%rowtype; a media_assets%rowtype; d media_assets%rowtype; has_d boolean;
begin
  select * into s from staged_images where id = p_staged;
  if not found or s.user_id is distinct from p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  if coalesce(s.lineage_status,'') <> 'exact' or s.source_asset_id is null then return jsonb_build_object('ok',false,'error','NO_VERIFIED_SOURCE'); end if;
  select * into l from listings where id = s.listing_id;
  if not found or l.user_id is distinct from p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  if listing_is_frozen(l.id) then return jsonb_build_object('ok',false,'error','FROZEN'); end if;
  if not listing_registry_active(l.id) then return jsonb_build_object('ok',false,'error','REGISTRY_NOT_ACTIVE'); end if;
  if coalesce(l.slug,'') = '' then return jsonb_build_object('ok',false,'error','NO_SLUG'); end if;
  if (select count(*) from listings where slug = l.slug) > 1 then return jsonb_build_object('ok',false,'error','SLUG_AMBIGUOUS'); end if;
  select * into a from media_assets where id = s.source_asset_id;
  if not found or a.owner_user_id is distinct from p_user or a.asset_kind not in ('source_original','camera_ready') or a.access <> 'private'
     then return jsonb_build_object('ok',false,'error','NO_VERIFIED_SOURCE'); end if;
  if not exists (select 1 from listing_assets where listing_id = l.id and asset_id = a.id) then
    return jsonb_build_object('ok',false,'error','SOURCE_NOT_IN_LISTING'); end if;
  select * into d from media_assets where parent_asset_id = a.id and disclosure_class = 'original_disclosure' and access = 'public' and status = 'approved' limit 1;
  has_d := found;
  return jsonb_build_object('ok',true,'listing_id',l.id,'slug',l.slug,'room',s.room_type,
    'source', jsonb_build_object('asset_id',a.id,'s3_key',a.s3_key,'processing_key',a.processing_key,'sha256',a.content_sha256,'bytes',a.byte_size,
                                 'width',a.width,'height',a.height,'treatment',a.treatment,'root_asset_id',a.root_asset_id),
    'existing', case when has_d then jsonb_build_object('asset_id',d.id,'s3_key',d.s3_key) else null end);
end $$;

-- ---------------------------------------------------------------- record the published copy (the object is copied by the server first)
create or replace function disclosure_original_register(p_user uuid, p_staged uuid, p_key text, p_url text, p_sha text, p_bytes bigint, p_width integer, p_height integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare src jsonb; a_id uuid; slug text; id_new uuid;
begin
  src := disclosure_original_source(p_user, p_staged);
  if not (src->>'ok')::boolean then return src; end if;
  if src->'existing' is not null and src->'existing' <> 'null'::jsonb then
    update disclosure_requirements set state='resolved', resolved_asset_id=(src->'existing'->>'asset_id')::uuid, resolved_at=now(), last_attempt_at=now() where staged_id=p_staged and state='pending';
    return jsonb_build_object('ok',true,'reused',true,'asset_id',src->'existing'->>'asset_id','s3_key',src->'existing'->>'s3_key');
  end if;
  slug := src->>'slug'; a_id := (src->'source'->>'asset_id')::uuid;
  -- only the public originals folder of this very listing, never a private or traversal key
  if p_key is null or p_key !~ ('^listings/' || replace(slug,'.','\.') || '/originals/[a-z0-9][a-z0-9-]*\.(jpg|png|webp)$') or p_key like '%..%' then
    return jsonb_build_object('ok',false,'error','BAD_KEY'); end if;
  if p_url is null or right(p_url, length(p_key) + 1) <> ('/' || p_key) or p_url !~ '^https://' then return jsonb_build_object('ok',false,'error','BAD_URL'); end if;
  if p_sha is null or p_sha !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok',false,'error','BAD_HASH'); end if;
  begin
    insert into media_assets(listing_slug, room, image_type, s3_key, owner_user_id, owner_basis, asset_kind, parent_asset_id, root_asset_id, treatment, status,
                             disclosure_class, access, content_sha256, byte_size, width, height, lineage_status, approved_at)
    values (slug, src->>'room', 'original', p_key, p_user, 'upload', 'derived', a_id, coalesce((src->'source'->>'root_asset_id')::uuid, a_id), src->'source'->>'treatment',
            'approved', 'original_disclosure', 'public', p_sha, p_bytes, p_width, p_height, 'exact', now())
    returning id into id_new;
  exception when unique_violation then
    -- another request published the same original first: use that one
    select id into id_new from media_assets where parent_asset_id = a_id and disclosure_class = 'original_disclosure' and access = 'public' limit 1;
    if id_new is null then return jsonb_build_object('ok',false,'error','CONFLICT'); end if;
    update disclosure_requirements set state='resolved', resolved_asset_id=id_new, resolved_at=now(), last_attempt_at=now() where staged_id=p_staged and state='pending';
    return jsonb_build_object('ok',true,'reused',true,'asset_id',id_new,'s3_key',(select s3_key from media_assets where id = id_new));
  end;
  -- the compliance record of this Hero Shot now carries its original; only an empty value is ever filled
  update staged_images set cloudinary_original_url = p_url where id = p_staged and cloudinary_original_url is null;
  update disclosure_requirements set state='resolved', resolved_asset_id=id_new, resolved_at=now(), last_attempt_at=now() where staged_id=p_staged and state='pending';
  return jsonb_build_object('ok',true,'reused',false,'asset_id',id_new,'s3_key',p_key);
end $$;

-- ---------------------------------------------------------------- Compliance Page / video / Reel read: staged final -> disclosure copy, by registry reference
create or replace function compliance_hero_originals(p_staged_urls text[]) returns table(staged_url text, original_key text, asset_id uuid, treatment text)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.cloudinary_staged_url, d.s3_key, d.id, d.treatment
  from staged_images s
  join media_assets d on d.parent_asset_id = s.source_asset_id and d.disclosure_class = 'original_disclosure' and d.access = 'public' and d.status = 'approved'
  where s.cloudinary_staged_url = any(p_staged_urls) and s.lineage_status = 'exact' and s.source_asset_id is not null;
$$;

-- service role only: these run inside Netlify functions that have already authenticated the caller
do $$ declare f text; begin
  foreach f in array array['disclosure_original_source(uuid,uuid)',
    'disclosure_original_register(uuid,uuid,text,text,text,bigint,integer,integer)', 'compliance_hero_originals(text[])',
    'disclosure_requirement_mark(uuid,uuid,text)', 'disclosure_ready(uuid,uuid)', 'compliance_pending_staged(text[])'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
exception when undefined_object then null; end $$;

-- ROLLBACK (all additive): drop function compliance_pending_staged(text[]); drop function disclosure_ready(uuid,uuid); drop function disclosure_requirement_mark(uuid,uuid,text); (keep table disclosure_requirements: it is a record) drop function compliance_hero_originals(text[]); drop function disclosure_original_register(uuid,uuid,text,text,text,bigint,integer,integer);
--   drop function disclosure_original_source(uuid,uuid); drop index media_assets_disclosure_uq;
--   (published disclosure copies and their media_assets rows are data and are kept; remove them only by an explicit, owner-scoped decision)

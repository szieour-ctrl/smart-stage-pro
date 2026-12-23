-- UX-001 Phase 2 (approved Dec 23, 2026): server-side Smart Correct runs, photo space type, and source lineage for staging.
-- ADDITIVE and idempotent. No column or table is dropped or retyped, no existing row is changed by the migration, nothing is backfilled,
-- no listing is activated. NOT APPLIED TO PRODUCTION until separately approved.
--
-- Smart Correct drafts live ONLY in smart_correct_runs: an unapproved result is not a media_assets row, so no existing gallery, picker,
-- engine or compliance read can see it. Approval creates the Camera Ready version (parent = the uploaded photo, lineage 'exact').
-- Charging reuses the existing counter functions (5 corrections = 1 Image) and happens in the SAME transaction that marks a result saved.

create table if not exists smart_correct_runs (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null,
  listing_id      uuid not null references listings(id),
  source_asset_id uuid not null references media_assets(id),
  request_key     text not null,
  state           text not null default 'running' check (state in ('running','ready','approved','kept_original','failed')),
  result_key      text not null,
  processing_key  text not null,           -- working copy and thumbnail, written only if the engine needed to make one
  thumb_key       text not null,
  download_key    text not null,           -- full-size JPG, written only when the upload (and so the result) is PNG or WEBP
  has_download    boolean not null default false,
  has_processing  boolean not null default false,
  has_thumb       boolean not null default false,
  result_sha256   text,
  result_bytes    bigint,
  width           integer,
  height          integer,
  unchanged       boolean,
  engine_report   jsonb,
  error           text,
  images_charged  integer not null default 0,
  result_asset_id uuid references media_assets(id),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '30 minutes',
  completed_at    timestamptz,
  decided_at      timestamptz,
  unique (user_id, request_key, source_asset_id)
);
create unique index if not exists smart_correct_runs_one_running_uq on smart_correct_runs (user_id, listing_id, source_asset_id) where state = 'running';
create index if not exists smart_correct_runs_listing_idx on smart_correct_runs (user_id, listing_id, created_at);
alter table smart_correct_runs enable row level security;       -- no policies: browsers never read or write this table
revoke all on smart_correct_runs from public, anon, authenticated;
grant all on smart_correct_runs to service_role;

-- a correction can never write two ledger rows
create unique index if not exists credit_ledger_sc_run_uq on credit_ledger (user_id, description) where description like 'sc:run:%';

alter table listing_assets add column if not exists space_type text;
do $$ begin alter table listing_assets add constraint listing_assets_space_chk check (space_type is null or space_type in ('Interior','Exterior','Floor Plan')); exception when duplicate_object then null; end $$;
alter table media_assets add column if not exists upload_original_key text;   -- the file exactly as uploaded when the browser converted it (HEIC)

-- ---------------------------------------------------------------- guards shared by the functions below
create or replace function ux_listing_gate(p_user uuid, p_listing uuid) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare lo uuid;
begin
  select user_id into lo from listings where id = p_listing;
  if lo is null or lo is distinct from p_user then return 'NOT_OWNER'; end if;
  if listing_is_frozen(p_listing) then return 'FROZEN'; end if;
  if not listing_registry_active(p_listing) then return 'REGISTRY_NOT_ACTIVE'; end if;
  return null;
end $$;

create or replace function sc_expire(p_user uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update smart_correct_runs set state = 'failed', error = 'TIMEOUT', completed_at = now()
   where user_id = p_user and state = 'running' and expires_at < now();
$$;

-- ---------------------------------------------------------------- quote (read only apart from closing timed-out runs)
create or replace function sc_quote(p_user uuid, p_count integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare q record; v_inflight int;
begin
  perform sc_expire(p_user);
  select count(*) into v_inflight from smart_correct_runs where user_id = p_user and state = 'running';
  select * into q from quote_smart_correct_charge(p_user, v_inflight + greatest(coalesce(p_count,0),0));
  return jsonb_build_object('ok',true,'total',q.total_before,'charged',q.credits_charged_before,'inflight',v_inflight,
    'owed', greatest(q.credits_owed,0));
end $$;

-- ---------------------------------------------------------------- accept a batch: all or nothing, entitlements checked first
-- p_can_spend and p_opening_balance come from the existing account rules (debit-credit spendAccess), evaluated by the server function.
create or replace function sc_runs_create(p_user uuid, p_listing uuid, p_sources uuid[], p_request_key text,
                                          p_can_spend boolean, p_opening_balance integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_gate text; v_ext text; v_ids uuid[]; v_new uuid[]; s uuid; q record; v_inflight int; v_bal int; v_owed int; v_run uuid; pfx text;
begin
  -- the same ledger lock the other server-side charge paths take, so balances are read one request at a time
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  v_gate := ux_listing_gate(p_user, p_listing);
  if v_gate is not null then return jsonb_build_object('ok',false,'error',v_gate); end if;
  if coalesce(p_request_key,'') !~ '^[A-Za-z0-9_-]{8,80}$' then return jsonb_build_object('ok',false,'error','BAD_REQUEST_KEY'); end if;
  select array_agg(distinct x) into v_ids from unnest(p_sources) x where x is not null;
  if v_ids is null or array_length(v_ids,1) > 50 then return jsonb_build_object('ok',false,'error','BAD_SELECTION'); end if;
  perform sc_expire(p_user);

  -- every photo must be this owner's, in this listing, a source photograph (never a floor plan or a finished image)
  if exists (select 1 from unnest(v_ids) x where not exists (
        select 1 from listing_assets la join media_assets a on a.id = la.asset_id
         where la.listing_id = p_listing and la.asset_id = x and not la.hidden and la.role = 'source'
           and coalesce(la.space_type,'') <> 'Floor Plan' and a.owner_user_id = p_user and a.status = 'approved'
           and a.asset_kind in ('source_original','camera_ready'))) then
    return jsonb_build_object('ok',false,'error','NOT_ELIGIBLE'); end if;

  -- a repeat of the same request, or a photo already being corrected, is answered with the existing run and never dispatched twice
  select array_agg(x) into v_new from unnest(v_ids) x where not exists (
     select 1 from smart_correct_runs r where r.user_id = p_user and r.listing_id = p_listing and r.source_asset_id = x
        and (r.state = 'running' or r.request_key = p_request_key));

  if v_new is not null then
    select count(*) into v_inflight from smart_correct_runs where user_id = p_user and state = 'running';
    select * into q from quote_smart_correct_charge(p_user, v_inflight + array_length(v_new,1));
    v_owed := greatest(q.credits_owed, 0);
    select balance_after into v_bal from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1;
    v_bal := coalesce(v_bal, p_opening_balance, 0);
    if v_owed > 0 and not coalesce(p_can_spend,false) then return jsonb_build_object('ok',false,'error','NO_SUB'); end if;
    if v_owed > v_bal then return jsonb_build_object('ok',false,'error','NO_CREDITS','balance',v_bal,'cost',v_owed); end if;
    pfx := 'private-inventory/' || p_user::text || '/smart-correct/';
    foreach s in array v_new loop
      v_run := gen_random_uuid();
      -- the engine writes the same format it reads
      select coalesce(substring(lower(s3_key) from '\.(png|webp)$'), 'jpg') into v_ext from media_assets where id = s;
      insert into smart_correct_runs(id, user_id, listing_id, source_asset_id, request_key, result_key, processing_key, thumb_key, download_key)
      values (v_run, p_user, p_listing, s, p_request_key, pfx || v_run || '/result.' || v_ext, pfx || v_run || '/proc.jpg', pfx || v_run || '/thumb.jpg', pfx || v_run || '/download.jpg');
    end loop;
  end if;

  return jsonb_build_object('ok',true,'runs', coalesce((
    select jsonb_agg(jsonb_build_object('runId',r.id,'sourceAssetId',r.source_asset_id,'state',r.state,
             'dispatch', r.source_asset_id = any(coalesce(v_new,'{}')) and r.state = 'running',
             'sourceKey',a.s3_key,'sourceBytes',a.byte_size,'filename',a.orig_filename,
             'resultKey',r.result_key,'processingKey',r.processing_key,'thumbKey',r.thumb_key,'downloadKey',r.download_key))
    from smart_correct_runs r join media_assets a on a.id = r.source_asset_id
    where r.user_id = p_user and r.listing_id = p_listing and r.source_asset_id = any(v_ids)
      and (r.state = 'running' or r.request_key = p_request_key)), '[]'::jsonb));
end $$;

create or replace function sc_run_get(p_run uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select jsonb_build_object('ok',true,'userId',r.user_id,'listingId',r.listing_id,'state',r.state,
      'resultKey',r.result_key,'processingKey',r.processing_key,'thumbKey',r.thumb_key,'downloadKey',r.download_key,'sourceSha',a.content_sha256)
    from smart_correct_runs r join media_assets a on a.id = r.source_asset_id where r.id = p_run), jsonb_build_object('ok',false,'error','NOT_FOUND'));
$$;

-- ---------------------------------------------------------------- record the outcome: counted exactly once, only for a saved result
create or replace function sc_run_complete(p_run uuid, p_ok boolean, p_error text, p_sha text, p_bytes bigint, p_width integer, p_height integer,
    p_report jsonb, p_has_processing boolean, p_has_thumb boolean, p_has_download boolean, p_can_spend boolean, p_opening_balance integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r smart_correct_runs%rowtype; v_user uuid; v_src_sha text; v_prev timestamptz; inc record; v_short int; v_want int := 0; v_bal int; v_report jsonb;
begin
  select user_id into v_user from smart_correct_runs where id = p_run;
  if v_user is null then return jsonb_build_object('ok',false,'error','NOT_FOUND'); end if;
  perform pg_advisory_xact_lock(hashtext('hero:' || v_user::text));
  select * into r from smart_correct_runs where id = p_run for update;
  if r.state <> 'running' then       -- duplicate or replayed report: nothing changes, nothing is charged
    return jsonb_build_object('ok', r.state <> 'failed', 'duplicate', true, 'state', r.state, 'error', case when r.state = 'failed' then 'RUN_CLOSED' end);
  end if;
  if r.expires_at < now() then
    update smart_correct_runs set state='failed', error='TIMEOUT', completed_at=now() where id = r.id;
    return jsonb_build_object('ok',false,'duplicate',false,'state','failed','error','RUN_CLOSED');
  end if;
  if not coalesce(p_ok,false) then
    update smart_correct_runs set state='failed', error=left(coalesce(p_error,'FAILED'),300), completed_at=now() where id = r.id;
    return jsonb_build_object('ok',true,'duplicate',false,'state','failed','charged',0);
  end if;
  if p_sha is null or p_sha !~ '^[0-9a-f]{64}$' or coalesce(p_bytes,0) <= 0 then return jsonb_build_object('ok',false,'error','BAD_RESULT'); end if;
  select content_sha256 into v_src_sha from media_assets where id = r.source_asset_id;
  v_report := case when jsonb_typeof(p_report) = 'object' and pg_column_size(p_report) <= 16384 then p_report else '{}'::jsonb end;

  select updated_at into v_prev from smart_correct_usage where user_id = v_user for update;
  select * into inc from increment_smart_correct_usage(v_user, 1);
  v_short := greatest(inc.credits_owed, 0);
  if v_short > 0 then
    -- An older browser-reported batch may have counted and not yet recorded its charge. While the counter was touched in the last two
    -- minutes only the Image earned by THIS correction is collected; after that any carried shortfall is collected, as before.
    v_want := case when v_prev is null or v_prev < now() - interval '2 minutes' then v_short
                   else least(v_short, case when inc.total_corrections % 5 = 0 then 1 else 0 end) end;
  end if;
  if v_want > 0 then
    select balance_after into v_bal from credit_ledger where user_id = v_user order by created_at desc, id desc limit 1;
    v_bal := coalesce(v_bal, p_opening_balance, 0);
    if coalesce(p_can_spend,false) and v_bal >= v_want then
      -- stamped with the time of writing (not of transaction start) so "latest row = balance" holds when requests queued on the lock
      insert into credit_ledger(user_id, team_id, type, amount, balance_after, reason, description, created_at)
      values (v_user, null, 'usage', -v_want, v_bal - v_want, 'smart_correct_batch', 'sc:run:' || r.id, clock_timestamp());
      perform commit_smart_correct_charge(v_user, v_want);
    else
      v_want := 0;   -- same as before: the correction counts, the Image stays owed and the next request is checked against it
    end if;
  end if;

  update smart_correct_runs set state='ready', completed_at=now(), result_sha256=p_sha, result_bytes=p_bytes, width=p_width, height=p_height,
    has_processing=coalesce(p_has_processing,false), has_thumb=coalesce(p_has_thumb,false), has_download=coalesce(p_has_download,false), engine_report=v_report, images_charged=v_want,
    unchanged = (p_sha = v_src_sha) or coalesce(v_report->'modulesApplied' ? 'needs_manual_review', false)
  where id = r.id;
  return jsonb_build_object('ok',true,'duplicate',false,'state','ready','charged',v_want,'total',inc.total_corrections);
end $$;

-- ---------------------------------------------------------------- subscriber decision: only a run id, never a file
create or replace function sc_run_decide(p_user uuid, p_run uuid, p_decision text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r smart_correct_runs%rowtype; s media_assets%rowtype; la listing_assets%rowtype; v_gate text; v_asset uuid;
begin
  select * into r from smart_correct_runs where id = p_run for update;
  if not found or r.user_id <> p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  v_gate := ux_listing_gate(p_user, r.listing_id);
  if v_gate is not null then return jsonb_build_object('ok',false,'error',v_gate); end if;
  if p_decision = 'keep_original' then
    if r.state = 'kept_original' then return jsonb_build_object('ok',true,'state',r.state); end if;
    if r.state <> 'ready' then return jsonb_build_object('ok',false,'error','NOT_REVIEWABLE'); end if;
    update smart_correct_runs set state='kept_original', decided_at=now() where id = r.id;
    return jsonb_build_object('ok',true,'state','kept_original');
  end if;
  if p_decision <> 'approve' then return jsonb_build_object('ok',false,'error','BAD_DECISION'); end if;
  if r.state = 'approved' then return jsonb_build_object('ok',true,'state','approved','assetId',r.result_asset_id); end if;
  if r.state not in ('ready','kept_original') then return jsonb_build_object('ok',false,'error','NOT_REVIEWABLE'); end if;
  select * into s from media_assets where id = r.source_asset_id;
  select * into la from listing_assets where listing_id = r.listing_id and asset_id = r.source_asset_id;
  if s.id is null or la.id is null or la.role = 'reference' then return jsonb_build_object('ok',false,'error','SOURCE_NOT_IN_LISTING'); end if;

  -- identical bytes already stored for this owner (an unchanged result, or the same correction approved before) are reused
  select id into v_asset from media_assets where owner_user_id = p_user and content_sha256 = r.result_sha256 and asset_kind in ('source_original','camera_ready');
  if v_asset is not null then
    update media_assets set asset_kind = 'camera_ready', approved_at = coalesce(approved_at, now()) where id = v_asset;
  else
    insert into media_assets(listing_slug, room, image_type, s3_key, thumbnail_key, processing_key, owner_user_id, owner_basis, asset_kind,
        parent_asset_id, root_asset_id, treatment, provider, provider_ref, status, access, content_sha256, byte_size, width, height,
        orig_filename, lineage_status, approved_at)
    values ('', coalesce(la.room_label,''), 'original', r.result_key,
        case when r.has_thumb then r.thumb_key end, case when r.has_processing then r.processing_key end, p_user, 'upload', 'camera_ready',
        s.id, coalesce(s.root_asset_id, s.id), 'none', 'smart_correct', r.id::text, 'approved', 'private', r.result_sha256, r.result_bytes,
        r.width, r.height, s.orig_filename, 'exact', now())
    returning id into v_asset;
  end if;
  insert into listing_assets(listing_id, asset_id, room_label, room_group, role, space_type)
  values (r.listing_id, v_asset, la.room_label, la.room_group, 'source', la.space_type)
  on conflict (listing_id, asset_id) do nothing;
  update smart_correct_runs set state='approved', decided_at=now(), result_asset_id=v_asset where id = r.id;
  return jsonb_build_object('ok',true,'state','approved','assetId',v_asset);
end $$;

-- ---------------------------------------------------------------- labels
create or replace function listing_asset_relabel(p_user uuid, p_listing uuid, p_association uuid, p_label text, p_space text, p_group text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_gate text; la listing_assets%rowtype; a media_assets%rowtype;
begin
  v_gate := ux_listing_gate(p_user, p_listing);
  if v_gate is not null then return jsonb_build_object('ok',false,'error',v_gate); end if;
  if p_space is not null and p_space not in ('Interior','Exterior','Floor Plan') then return jsonb_build_object('ok',false,'error','BAD_SPACE'); end if;
  select * into la from listing_assets where id = p_association and listing_id = p_listing;
  if not found then return jsonb_build_object('ok',false,'error','NOT_FOUND'); end if;
  select * into a from media_assets where id = la.asset_id;
  if a.owner_user_id is distinct from p_user or a.asset_kind not in ('source_original','camera_ready') then
    return jsonb_build_object('ok',false,'error','NOT_A_SOURCE'); end if;
  if p_space = 'Floor Plan' and exists (select 1 from smart_correct_runs where source_asset_id = a.id and state = 'running') then
    return jsonb_build_object('ok',false,'error','BUSY'); end if;
  update listing_assets set room_label = nullif(left(btrim(coalesce(p_label,'')),80),''), space_type = p_space,
      room_group = nullif(left(btrim(coalesce(p_group,'')),200),''),
      role = case when p_space = 'Floor Plan' then 'reference' else 'source' end
   where id = la.id;
  return jsonb_build_object('ok',true);
end $$;

create or replace function listing_asset_attach_original(p_user uuid, p_asset uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare pfx text := 'private-inventory/' || p_user::text || '/';
begin
  if p_key is null or left(p_key, length(pfx)) <> pfx or p_key like '%..%' or p_key like '%/_incoming/%' then
    return jsonb_build_object('ok',false,'error','BAD_KEY'); end if;
  update media_assets set upload_original_key = coalesce(upload_original_key, p_key)
   where id = p_asset and owner_user_id = p_user and access = 'private' and asset_kind in ('source_original','camera_ready');
  if not found then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  return jsonb_build_object('ok',true);
end $$;

-- ---------------------------------------------------------------- staging / presets made from a picked library photo
-- Fills only an EMPTY source on a row created in the last day, for a photo in the same listing. Old images are never attributed.
create or replace function staged_register_source(p_user uuid, p_staged uuid, p_asset uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s staged_images%rowtype; v_gate text;
begin
  select * into s from staged_images where id = p_staged;
  if not found or s.user_id is distinct from p_user then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;
  v_gate := ux_listing_gate(p_user, s.listing_id);
  if v_gate is not null then return jsonb_build_object('ok',false,'error',v_gate); end if;
  if s.source_asset_id is not null then
    return case when s.source_asset_id = p_asset then jsonb_build_object('ok',true) else jsonb_build_object('ok',false,'error','SOURCE_CONFLICT') end; end if;
  if s.created_at < now() - interval '1 day' or s.lineage_status is not null then return jsonb_build_object('ok',false,'error','NOT_APPLICABLE'); end if;
  if not exists (select 1 from listing_assets la join media_assets a on a.id = la.asset_id
                  where la.listing_id = s.listing_id and la.asset_id = p_asset and la.role = 'source'
                    and a.owner_user_id = p_user and a.asset_kind in ('source_original','camera_ready')) then
    return jsonb_build_object('ok',false,'error','SOURCE_NOT_IN_LISTING'); end if;
  update staged_images set source_asset_id = p_asset, lineage_status = 'exact' where id = s.id;
  return jsonb_build_object('ok',true);
end $$;

-- ---------------------------------------------------------------- reads for the Listing Workspace
create or replace function ux_listing_library(p_user uuid, p_listing uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_gate text; q record;
begin
  v_gate := ux_listing_gate(p_user, p_listing);
  if v_gate is not null then return jsonb_build_object('ok',false,'error',v_gate); end if;
  perform sc_expire(p_user);
  select * into q from quote_smart_correct_charge(p_user, 0);
  return jsonb_build_object('ok',true,
    'counter', jsonb_build_object('total',q.total_before,'charged',q.credits_charged_before),
    'assets', coalesce((select jsonb_agg(jsonb_build_object('asset_id',a.id,'association_id',la.id,'room',la.room_label,'room_group',la.room_group,
        'space',la.space_type,'role',la.role,'kind',a.asset_kind,'treatment',a.treatment,'provider',a.provider,'s3_key',a.s3_key,
        'thumbnail_key',a.thumbnail_key,'processing_key',a.processing_key,'upload_original_key',a.upload_original_key,
        'width',a.width,'height',a.height,'filename',a.orig_filename,'root_asset_id',a.root_asset_id,'parent_asset_id',a.parent_asset_id,
        'created_at',la.created_at) order by la.position nulls last, la.created_at, a.id)
      from listing_assets la join media_assets a on a.id = la.asset_id
      where la.listing_id = p_listing and not la.hidden and a.owner_user_id = p_user and a.status = 'approved'
        and a.asset_kind in ('source_original','camera_ready')), '[]'::jsonb),
    'versions', coalesce((select jsonb_agg(jsonb_build_object('source_asset_id',v.source_asset_id,'staged_url',v.cloudinary_staged_url) order by v.created_at, v.id)
      from staged_images v where v.listing_id = p_listing and v.user_id = p_user and v.lineage_status = 'exact' and v.source_asset_id is not null), '[]'::jsonb),
    'runs', coalesce((select jsonb_agg(jsonb_build_object('run_id',r.id,'source_asset_id',r.source_asset_id,'state',r.state,'unchanged',r.unchanged,
        'result_key',case when r.state in ('ready','approved','kept_original') then r.result_key end,
        'thumbnail_key',case when r.state in ('ready','approved','kept_original') and r.has_thumb then r.thumb_key end,
        'processing_key',case when r.state in ('ready','approved','kept_original') and r.has_processing then r.processing_key end,
        'download_key',case when r.state in ('ready','approved','kept_original') and r.has_download then r.download_key end,
        'result_asset_id',r.result_asset_id,'modules',r.engine_report->'modulesApplied','error',r.error,'images_charged',r.images_charged,
        'created_at',r.created_at) order by r.created_at, r.id)
      from smart_correct_runs r where r.user_id = p_user and r.listing_id = p_listing), '[]'::jsonb));
end $$;

-- approved Camera Ready photos across all of the owner's activated listings (cross-listing Gallery and picker)
create or replace function ux_gallery(p_user uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('ok',true,'assets', coalesce((select jsonb_agg(x.j order by x.created_at desc) from (
    select la.created_at, jsonb_build_object('asset_id',a.id,'listing_id',l.id,'address',l.address,'room',la.room_label,'space',la.space_type,
      'kind',a.asset_kind,'provider',a.provider,'s3_key',a.s3_key,'thumbnail_key',a.thumbnail_key,'processing_key',a.processing_key,
      'filename',a.orig_filename,'created_at',la.created_at) j
    from listings l join listing_assets la on la.listing_id = l.id join media_assets a on a.id = la.asset_id
    where l.user_id = p_user and not la.hidden and la.role = 'source' and a.owner_user_id = p_user and a.status = 'approved'
      and a.asset_kind = 'camera_ready' and listing_registry_active(l.id) and not listing_is_frozen(l.id)
    order by la.created_at desc limit 500) x), '[]'::jsonb));
$$;

-- service role only: these run inside Netlify functions that have already authenticated the caller
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('ux_listing_gate','sc_expire','sc_quote','sc_runs_create','sc_run_get','sc_run_complete',
              'sc_run_decide','listing_asset_relabel','listing_asset_attach_original','staged_register_source','ux_listing_library','ux_gallery') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

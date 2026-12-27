-- Hero Shot metadata (Dec 27, 2026). FOR REVIEW: not applied to production.
-- Additive only: four nullable columns, one unique index, one small log table, two functions. Nothing existing is rewritten.
-- Already stored and reused: staged_images.parent_room_label (room), room_type (feature), is_hero_shot (asset type),
-- id (unique asset identity), source_asset_id (root-original lineage).

alter table staged_images
  add column if not exists hero_style           text,  -- finalized generation setting; null = unknown (never assumed Standard)
  add column if not exists hero_composition_ref text,  -- shared by every depth-of-field version of one composition
  add column if not exists hero_parent_asset_id uuid references media_assets(id) on delete set null,  -- the exact saved photo cropped
  add column if not exists hero_claim           text;  -- the purchased final or render this row's style came from; one row each

create unique index if not exists staged_images_hero_claim_uq on staged_images (user_id, hero_claim) where hero_claim is not null;

do $$ begin
  alter table staged_images add constraint staged_images_hero_style_chk
    check (hero_style is null or hero_style in ('standard','editorial_dof','fixture_macro'));
exception when duplicate_object then null; end $$;

-- What the server actually sent to the renderer for an administrator Hero Shot (subscriber renders are already in hero_order_jobs).
create table if not exists hero_render_log (
  job_id          text primary key,
  user_id         uuid not null,
  style           text not null check (style in ('standard','editorial_dof','fixture_macro')),
  composition_ref text not null,
  project_id      text,   -- the property, Hero Shot name and room declared when the render was requested
  feature         text,
  room            text,
  created_at      timestamptz not null default now()
);
alter table hero_render_log enable row level security;
revoke all on hero_render_log from public, anon, authenticated;
grant all on hero_render_log to service_role;

create or replace function hero_render_record(p_user uuid, p_job text, p_style text, p_ref text, p_project text, p_feature text, p_room text) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into hero_render_log (job_id, user_id, style, composition_ref, project_id, feature, room)
  values (p_job, p_user, p_style, p_ref, p_project, p_feature, p_room)
  on conflict (job_id) do nothing;
$$;

-- Records verified metadata on one of the caller's own Hero Shot rows. It only ever fills empty values.
-- A style is accepted only when account, property, Hero Shot name and room all agree with the row, and each final or render fills one row.
--   p_draft      a purchased final ('<composition>:<style>'): delivered to this user, for a composition of theirs recorded on this property.
--   p_render_job an administrator render: this user's, requested for this property, name and room.
--   p_parent     the saved source photo that was cropped: must be this user's source photo and attached to the same listing.
-- p_dry = true reports what would be written and writes nothing (used to review historical recovery).
create or replace function hero_meta_register(p_user uuid, p_staged uuid, p_draft text default null, p_render_job text default null,
                                              p_parent uuid default null, p_dry boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s staged_images%rowtype; a media_assets%rowtype; v_style text; v_ref text; v_parent uuid; v_crop text; v_claim text;
  v_project text; v_meta jsonb; r hero_render_log%rowtype;
begin
  select * into s from staged_images where id = p_staged for update;
  if not found or s.user_id <> p_user or not coalesce(s.is_hero_shot,false) then return jsonb_build_object('ok',false,'error','NOT_OWNER'); end if;

  select project_id into v_project from listings where id = s.listing_id;
  if p_draft ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(standard|editorial_dof|fixture_macro)$' then
    v_crop := split_part(p_draft, ':', 1);
    select c.meta into v_meta from hero_order_crops c where c.id = v_crop::uuid and c.user_id = p_user;
    if v_meta is not null
       and exists (select 1 from hero_finals f where f.user_id = p_user and f.draft_id = p_draft and f.state = 'delivered')
       and v_meta->'compliance'->>'projectId' = v_project
       and v_meta->>'name' = left(translate(s.room_type, '<>', '  '), 80)
       and coalesce(v_meta->'compliance'->>'roomName' = s.parent_room_label, true) then
      v_style := split_part(p_draft, ':', 2); v_ref := v_crop; v_claim := 'final:' || p_draft;
    end if;
  elsif p_render_job is not null then
    select * into r from hero_render_log l where l.job_id = p_render_job and l.user_id = p_user;
    if found and r.project_id = v_project and r.feature = s.room_type and r.room = s.parent_room_label then
      v_style := r.style; v_ref := r.composition_ref; v_claim := 'render:' || r.job_id;
    end if;
  end if;
  -- One final or render describes one saved image.
  if v_claim is not null and exists (select 1 from staged_images o where o.user_id = p_user and o.hero_claim = v_claim and o.id <> s.id) then
    v_style := null; v_ref := null; v_claim := null;
  end if;
  -- A row that already carries a claim is never re-pointed.
  if s.hero_claim is not null and s.hero_claim is distinct from v_claim then v_style := null; v_ref := null; v_claim := null; end if;

  if p_parent is not null then
    select * into a from media_assets where id = p_parent;
    if found and a.owner_user_id = p_user and a.asset_kind in ('source_original','camera_ready')
       and exists (select 1 from listing_assets la where la.listing_id = s.listing_id and la.asset_id = a.id) then
      v_parent := a.id;
    end if;
  end if;

  if v_style is null and v_parent is null then return jsonb_build_object('ok',false,'error','NOTHING_VERIFIED'); end if;
  if not p_dry then
    update staged_images set
      hero_style           = coalesce(hero_style, v_style),
      hero_composition_ref = coalesce(hero_composition_ref, v_ref),
      hero_parent_asset_id = coalesce(hero_parent_asset_id, v_parent),
      hero_claim           = coalesce(hero_claim, v_claim)
    where id = s.id;
  end if;
  return jsonb_build_object('ok',true,'dry',p_dry,'style',coalesce(s.hero_style,v_style),
    'compositionRef',coalesce(s.hero_composition_ref,v_ref),'parentAssetId',coalesce(s.hero_parent_asset_id,v_parent));
end $$;

do $$ declare f text; begin
  foreach f in array array['hero_render_record(uuid,text,text,text,text,text,text)', 'hero_meta_register(uuid,uuid,text,text,uuid,boolean)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
exception when undefined_object then null; end $$;

-- ROLLBACK (the columns, table and functions are unused by older code and can stay):
--   drop function hero_meta_register(uuid,uuid,text,text,uuid,boolean), hero_render_record(uuid,text,text,text,text,text,text);
--   drop table hero_render_log;
--   alter table staged_images drop column hero_style, drop column hero_composition_ref, drop column hero_parent_asset_id, drop column hero_claim;

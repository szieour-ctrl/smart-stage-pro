-- UX-001 Phase 3: unfinished staging / preset / Hero Shot drafts, kept for seven days. Additive and re-runnable.
-- Only the server (service role) reads or writes. Draft files live under private-inventory/<owner>/_session/<listing>/ and are the only
-- files expiry ever deletes: finals, approved photos and compliance records are stored elsewhere and are not referenced here.
create table if not exists public.ux_session_drafts (
  user_id uuid not null,
  listing_id uuid not null,
  state jsonb,
  files text[] not null default '{}',
  version bigint not null default 0,
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  primary key (user_id, listing_id)
);
create index if not exists ux_session_drafts_expires on public.ux_session_drafts (expires_at);
alter table public.ux_session_drafts enable row level security;
revoke all on public.ux_session_drafts from anon, authenticated;

-- Remember files about to be uploaded, so nothing uploaded can be left without an expiry.
create or replace function public.ux_draft_touch(p_user uuid, p_listing uuid, p_files text[])
returns void language sql set search_path to 'public', 'pg_temp' as $$
  insert into ux_session_drafts as d (user_id, listing_id, files) values (p_user, p_listing, p_files)
  on conflict (user_id, listing_id) do update
     set files = (select coalesce(array_agg(distinct f), '{}') from unnest(d.files || excluded.files) f),
         expires_at = greatest(d.expires_at, now() + interval '7 days');
$$;

-- Saves only over the version the caller loaded, so a second tab or device cannot silently overwrite newer work.
create or replace function public.ux_draft_save(p_user uuid, p_listing uuid, p_state jsonb, p_files text[], p_version bigint)
returns jsonb language plpgsql set search_path to 'public', 'pg_temp' as $$
declare v_old ux_session_drafts%rowtype; v_dropped text[];
begin
  insert into ux_session_drafts (user_id, listing_id) values (p_user, p_listing) on conflict do nothing;
  select * into v_old from ux_session_drafts where user_id = p_user and listing_id = p_listing for update;
  if v_old.version <> p_version then return jsonb_build_object('ok', false, 'error', 'stale', 'version', v_old.version); end if;
  select coalesce(array_agg(f), '{}') into v_dropped from unnest(v_old.files) f where f <> all (p_files);
  update ux_session_drafts set state = p_state, files = p_files, version = v_old.version + 1, updated_at = now(), expires_at = now() + interval '7 days'
   where user_id = p_user and listing_id = p_listing;
  return jsonb_build_object('ok', true, 'version', v_old.version + 1, 'expiresAt', now() + interval '7 days', 'dropped', to_jsonb(v_dropped));
end $$;

-- Removes one draft, or up to p_limit expired ones, and returns their file lists for deletion.
create or replace function public.ux_draft_discard(p_user uuid, p_listing uuid)
returns jsonb language sql set search_path to 'public', 'pg_temp' as $$
  with gone as (delete from ux_session_drafts where user_id = p_user and listing_id = p_listing returning user_id, listing_id, files)
  select coalesce(jsonb_agg(to_jsonb(gone)), '[]'::jsonb) from gone;
$$;
create or replace function public.ux_draft_claim_expired(p_limit int default 20)
returns jsonb language sql set search_path to 'public', 'pg_temp' as $$
  with due as (select user_id, listing_id from ux_session_drafts where expires_at < now() order by expires_at limit p_limit for update skip locked),
       gone as (delete from ux_session_drafts d using due where d.user_id = due.user_id and d.listing_id = due.listing_id returning d.user_id, d.listing_id, d.files)
  select coalesce(jsonb_agg(to_jsonb(gone)), '[]'::jsonb) from gone;
$$;

revoke all on function public.ux_draft_touch(uuid, uuid, text[]) from public, anon, authenticated;
revoke all on function public.ux_draft_save(uuid, uuid, jsonb, text[], bigint) from public, anon, authenticated;
revoke all on function public.ux_draft_discard(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ux_draft_claim_expired(int) from public, anon, authenticated;
grant execute on function public.ux_draft_touch(uuid, uuid, text[]) to service_role;
grant execute on function public.ux_draft_save(uuid, uuid, jsonb, text[], bigint) to service_role;
grant execute on function public.ux_draft_discard(uuid, uuid) to service_role;
grant execute on function public.ux_draft_claim_expired(int) to service_role;

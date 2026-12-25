-- Video and Listing Reel pricing (Dec 23, 2026). NOT YET APPLIED: apply before deploying the code. Additive only,
-- so the code now in production keeps working after it is applied.
--   Within the monthly allotment a Video or Reel is 1 Image, beyond it 2. Allotments are shared by a team or brokerage.
--   A failed first render gives the month's Video back. A Video is charged once, even if downloaded twice at once.

alter table public.video_jobs
  add column if not exists quota_pool_user_id uuid,   -- whose monthly count this Video was taken from
  add column if not exists quota_period date,
  add column if not exists quota_released_at timestamptz,
  add column if not exists charge_claimed_at timestamptz;
alter table public.reel_jobs
  add column if not exists charge_pending_since timestamptz;

-- One more on the month's count, returning the new number, so two creates can never get the same place.
create or replace function public.video_claim_slot(p_user_id uuid, p_period date)
returns integer language sql security definer set search_path = public as $$
  insert into public.video_quota_usage as u (user_id, period_start, videos_downloaded)
  values (p_user_id, p_period, 1)
  on conflict (user_id, period_start)
  do update set videos_downloaded = u.videos_downloaded + 1, updated_at = now()
  returning u.videos_downloaded;
$$;

-- Give the Video back, once, only if it never produced a file and was never charged.
create or replace function public.video_release_slot(p_job_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare j record;
begin
  update public.video_jobs set quota_released_at = now()
   where id = p_job_id and quota_released_at is null and quota_period is not null and credits_charged_at is null
     and output_16x9_url is null and output_9x16_url is null
  returning quota_pool_user_id, quota_period into j;
  if not found then return false; end if;
  update public.video_quota_usage set videos_downloaded = greatest(videos_downloaded - 1, 0), updated_at = now()
   where user_id = j.quota_pool_user_id and period_start = j.quota_period;
  return true;
end $$;

-- Reel download decision with prices. The _v2 names leave the functions production calls today untouched.
create or replace function public.reel_consume_download_v2(p_job_id text, p_user_id uuid, p_pool_user_id uuid, p_period date,
  p_limit integer, p_included_price integer, p_extra_price integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j public.reel_jobs; used integer; prev integer := 0; via text; imgs integer;
begin
  select * into j from public.reel_jobs where id = p_job_id for update;
  if not found then return jsonb_build_object('error', 'job_not_found'); end if;
  if j.user_id <> p_user_id then return jsonb_build_object('error', 'forbidden'); end if;
  if j.status <> 'complete' then return jsonb_build_object('error', 'not_ready'); end if;
  if j.downloaded_at is not null then
    -- A charge still being taken must not hand out the file.
    if j.charge_pending_since > now() - interval '10 minutes' then return jsonb_build_object('error', 'charge_in_progress'); end if;
    return jsonb_build_object('already', true, 'branded_key', j.branded_key, 'unbranded_key', j.unbranded_key);
  end if;
  insert into public.video_quota_usage(user_id, period_start) values (p_pool_user_id, p_period)
    on conflict (user_id, period_start) do nothing;
  select reels_downloaded into used from public.video_quota_usage
   where user_id = p_pool_user_id and period_start = p_period for update;
  insert into public.reel_render_counter(user_id) values (p_user_id) on conflict (user_id) do nothing;
  select undownloaded into prev from public.reel_render_counter where user_id = p_user_id for update;
  if used < p_limit then
    update public.video_quota_usage set reels_downloaded = used + 1, updated_at = now()
     where user_id = p_pool_user_id and period_start = p_period;
    via := 'allotment'; imgs := p_included_price;
  else
    via := 'image'; imgs := p_extra_price;
  end if;
  update public.reel_jobs set downloaded_at = now(), charged_via = via, images_charged = imgs,
         charge_pending_since = case when imgs > 0 then now() end
   where id = p_job_id;
  update public.reel_render_counter set undownloaded = 0, updated_at = now() where user_id = p_user_id;
  return jsonb_build_object('via', via, 'images', imgs, 'prev_undownloaded', prev, 'used_before', used,
                            'branded_key', j.branded_key, 'unbranded_key', j.unbranded_key);
end $$;

-- Undo a download whose Image debit failed, whether it had used an included Reel or not.
create or replace function public.reel_revert_download_v2(p_job_id text, p_user_id uuid, p_prev integer, p_pool_user_id uuid, p_period date)
returns void language plpgsql security definer set search_path = public as $$
declare j public.reel_jobs;
begin
  select * into j from public.reel_jobs where id = p_job_id and user_id = p_user_id for update;
  if not found or j.charge_pending_since is null then return; end if;
  if j.charged_via = 'allotment' then
    update public.video_quota_usage set reels_downloaded = greatest(reels_downloaded - 1, 0), updated_at = now()
     where user_id = p_pool_user_id and period_start = p_period;
  end if;
  update public.reel_jobs set downloaded_at = null, charged_via = null, images_charged = 0, charge_pending_since = null where id = p_job_id;
  update public.reel_render_counter set undownloaded = greatest(undownloaded, p_prev), updated_at = now() where user_id = p_user_id;
end $$;

revoke all on function public.video_claim_slot(uuid, date) from public, anon, authenticated;
revoke all on function public.video_release_slot(uuid) from public, anon, authenticated;
revoke all on function public.reel_consume_download_v2(text, uuid, uuid, date, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.reel_revert_download_v2(text, uuid, integer, uuid, date) from public, anon, authenticated;
grant execute on function public.video_claim_slot(uuid, date) to service_role;
grant execute on function public.video_release_slot(uuid) to service_role;
grant execute on function public.reel_consume_download_v2(text, uuid, uuid, date, integer, integer, integer) to service_role;
grant execute on function public.reel_revert_download_v2(text, uuid, integer, uuid, date) to service_role;

-- What each AI Motion frame was charged (5 full-length, 3 short speed-ramp clip), so a fallback returns exactly that.
-- Older rows stay null and are returned at 5, the only price they could have been charged.
alter table public.video_job_frames add column if not exists kling_images integer;

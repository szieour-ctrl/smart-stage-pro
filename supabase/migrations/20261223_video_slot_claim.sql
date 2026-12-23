-- Video pricing (Dec 23, 2026): the price of a Video depends on its place in the month (1 Image within the plan's
-- allotment, 2 beyond it), so two Videos started at once must never be given the same place. This adds one row to the
-- month's count and returns the new number in a single statement. NOT YET APPLIED: apply before deploying the code.
-- Rollback: drop function public.video_claim_slot(uuid, date);
create or replace function public.video_claim_slot(p_user_id uuid, p_period date)
returns integer
language sql
security definer
set search_path = public
as $$
  insert into public.video_quota_usage as u (user_id, period_start, videos_downloaded)
  values (p_user_id, p_period, 1)
  on conflict (user_id, period_start)
  do update set videos_downloaded = u.videos_downloaded + 1, updated_at = now()
  returning u.videos_downloaded;
$$;
revoke all on function public.video_claim_slot(uuid, date) from public, anon, authenticated;
grant execute on function public.video_claim_slot(uuid, date) to service_role;

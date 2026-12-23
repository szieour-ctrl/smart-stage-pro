-- Minimal copy of the production tables this migration touches (columns and checks as read from production, Dec 23 2026). LOCAL TESTS ONLY.
create extension if not exists pgcrypto;
create table users(id uuid primary key default gen_random_uuid(), team_id uuid, role text default 'individual_agent', subscription_status text default 'active');
create table listings(id uuid primary key default gen_random_uuid(), address text, user_id uuid not null, slug text, status text default 'active');
create table staged_images(id uuid primary key default gen_random_uuid(), listing_id uuid not null, user_id uuid not null, mode text not null default 'vacant_stage',
  is_hero_shot boolean default false, badge_type text, room_type text, cloudinary_original_url text, cloudinary_staged_url text, created_at timestamptz default now());
create table media_assets(id uuid primary key default gen_random_uuid(), listing_slug text not null, room text, image_type text not null check (image_type in ('original','final','marketing')),
  s3_key text not null unique, thumbnail_key text, created_at timestamptz not null default now());
create table credit_ledger(id uuid primary key default gen_random_uuid(), user_id uuid not null, team_id uuid, type text not null check (type in ('purchase','monthly_allotment','usage','refund','adjustment','bonus','trial')),
  amount int not null, balance_after int not null, staged_image_id uuid, stripe_payment_id text, description text, created_at timestamptz default now(), reason text);
create table smart_correct_usage(user_id uuid primary key, total_corrections int not null default 0, credits_charged int not null default 0, updated_at timestamptz default now());
grant usage on schema public to anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION public.commit_smart_correct_charge(p_user_id uuid, p_amount integer) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
  update public.smart_correct_usage set credits_charged = credits_charged + p_amount, updated_at = now() where user_id = p_user_id; $f$;
CREATE OR REPLACE FUNCTION public.increment_smart_correct_usage(p_user_id uuid, p_count integer) RETURNS TABLE(total_corrections integer, credits_charged integer, credits_owed integer)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
declare v_total integer; v_charged integer;
begin
  insert into public.smart_correct_usage (user_id, total_corrections, credits_charged) values (p_user_id, p_count, 0)
  on conflict (user_id) do update set total_corrections = public.smart_correct_usage.total_corrections + excluded.total_corrections, updated_at = now()
  returning public.smart_correct_usage.total_corrections, public.smart_correct_usage.credits_charged into v_total, v_charged;
  return query select v_total, v_charged, (floor(v_total::numeric / 5)::integer - v_charged);
end; $f$;
CREATE OR REPLACE FUNCTION public.quote_smart_correct_charge(p_user_id uuid, p_count integer) RETURNS TABLE(total_before integer, credits_charged_before integer, credits_owed integer)
 LANGUAGE sql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
  select coalesce(u.total_corrections,0), coalesce(u.credits_charged,0), (floor((coalesce(u.total_corrections,0)+p_count)/5.0)::integer - coalesce(u.credits_charged,0))
  from (select 1) d left join public.smart_correct_usage u on u.user_id = p_user_id; $f$;

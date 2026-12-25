-- Agent Marketing Reel charges (Dec 24-25, 2026). Additive. One row per project and item, so nothing is charged twice.
-- Server-only: row level security is on with no policy, and browser roles have no grants.
-- A charge and its ledger entry are written in one transaction, and so is a return, so neither can be left half done.
create table if not exists public.agent_marketing_charges (
  project_id uuid not null references public.agent_marketing_projects(id) on delete cascade,
  item text not null check (item in ('reel','second_format','narration','narration_ssp','avatar')),
  user_id uuid not null references public.users(id),
  job_id text,                       -- the render that must succeed; null for the second format (charged when formats are confirmed)
  images integer not null check (images > 0),
  state text not null default 'charged' check (state in ('charged','returned','delivered')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, item)
);
create index if not exists agent_marketing_charges_job_idx on public.agent_marketing_charges (job_id);
create index if not exists agent_marketing_charges_open_idx on public.agent_marketing_charges (updated_at) where state = 'charged';
alter table public.agent_marketing_charges enable row level security;
revoke all on public.agent_marketing_charges from anon, authenticated;

-- One ledger entry. p_opening is the balance of an account that has no ledger row yet (same rule as debit-credit).
create or replace function public.am_ledger_add(p_user uuid, p_amount int, p_type text, p_reason text, p_opening int)
returns int language plpgsql set search_path = public, pg_temp as $$
declare v_bal int;
begin
  select balance_after into v_bal from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1;
  v_bal := coalesce(v_bal, p_opening, 0) + p_amount;
  insert into credit_ledger (user_id, type, amount, balance_after, reason, created_at)
  values (p_user, p_type, p_amount, v_bal, p_reason, clock_timestamp());
  return v_bal;
end $$;

-- Charge the items this project has not paid for. p_items: [{"item":"reel","images":3}]. All or nothing.
create or replace function public.am_charge(p_user uuid, p_project uuid, p_job text, p_items jsonb, p_opening int)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare x record; r agent_marketing_charges; v_total int := 0; v_bal int;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  for x in select item, images from jsonb_to_recordset(p_items) as t(item text, images int) loop
    select * into r from agent_marketing_charges where project_id = p_project and item = x.item;
    if not found or r.state = 'returned' then v_total := v_total + x.images; end if;
  end loop;
  select balance_after into v_bal from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1;
  v_bal := coalesce(v_bal, p_opening, 0);
  if v_bal < v_total then
    return jsonb_build_object('ok', false, 'code', 'NO_CREDITS', 'required', v_total, 'balance', v_bal);
  end if;
  for x in select item, images from jsonb_to_recordset(p_items) as t(item text, images int) loop
    insert into agent_marketing_charges as c (project_id, item, user_id, job_id, images)
    values (p_project, x.item, p_user, case when x.item = 'second_format' then null else p_job end, x.images)
    on conflict (project_id, item) do update
      set state = 'charged', job_id = excluded.job_id, images = excluded.images, user_id = excluded.user_id, updated_at = now()
      where c.state = 'returned';
    -- Paid earlier and not yet settled: a finished render keeps it, otherwise the payment moves to this render.
    if x.item <> 'second_format' and p_job is not null then
      update agent_marketing_charges c set state = 'delivered', updated_at = now()
        where c.project_id = p_project and c.item = x.item and c.state = 'charged' and c.job_id <> p_job
          and exists (select 1 from agent_marketing_jobs j where j.id::text = c.job_id and j.status = 'done');
      update agent_marketing_charges set job_id = p_job, updated_at = now()
        where project_id = p_project and item = x.item and state = 'charged' and job_id <> p_job;
    end if;
  end loop;
  if v_total > 0 then v_bal := am_ledger_add(p_user, -v_total, 'usage', 'agent_marketing_reel', p_opening); end if;
  return jsonb_build_object('ok', true, 'images', v_total, 'balance', v_bal);
end $$;

-- Retry of a failed render: take back what was returned for it, and mark the job queued in the same step so it is not
-- returned again before the retry starts.
create or replace function public.am_recharge(p_user uuid, p_job text, p_opening int)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare v_total int; v_bal int;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select coalesce(sum(images), 0) into v_total from agent_marketing_charges where job_id = p_job and user_id = p_user and state = 'returned';
  select balance_after into v_bal from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1;
  v_bal := coalesce(v_bal, p_opening, 0);
  if v_bal < v_total then
    return jsonb_build_object('ok', false, 'code', 'NO_CREDITS', 'required', v_total, 'balance', v_bal);
  end if;
  update agent_marketing_jobs set status = 'queued', error = null, step = 'Queued', updated_at = now()
    where id::text = p_job and user_id = p_user and status = 'error';
  if v_total > 0 then
    update agent_marketing_charges set state = 'charged', updated_at = now() where job_id = p_job and user_id = p_user and state = 'returned';
    v_bal := am_ledger_add(p_user, -v_total, 'usage', 'agent_marketing_reel', p_opening);
  end if;
  return jsonb_build_object('ok', true, 'images', v_total, 'balance', v_bal);
end $$;

-- Return the Images for a render that failed (or never got as far as a job). Never for a running or finished one.
-- Safe to call any number of times. Returns the number of Images returned.
create or replace function public.am_refund(p_user uuid, p_job text)
returns int language plpgsql set search_path = public, pg_temp as $$
declare v_total int; v_status text;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select status into v_status from agent_marketing_jobs where id::text = p_job;
  if found and v_status <> 'error' then return 0; end if;
  with gone as (
    update agent_marketing_charges set state = 'returned', updated_at = now()
     where job_id = p_job and user_id = p_user and state = 'charged' returning images)
  select coalesce(sum(images), 0) into v_total from gone;
  if v_total > 0 then perform am_ledger_add(p_user, v_total, 'refund', 'agent_marketing_reel_refund', 0); end if;
  return v_total;
end $$;

revoke all on function public.am_ledger_add(uuid, int, text, text, int) from public, anon, authenticated;
revoke all on function public.am_charge(uuid, uuid, text, jsonb, int) from public, anon, authenticated;
revoke all on function public.am_recharge(uuid, text, int) from public, anon, authenticated;
revoke all on function public.am_refund(uuid, text) from public, anon, authenticated;
grant execute on function public.am_ledger_add(uuid, int, text, text, int), public.am_charge(uuid, uuid, text, jsonb, int), public.am_recharge(uuid, text, int), public.am_refund(uuid, text) to service_role;
grant select, insert, update on public.agent_marketing_charges to service_role;

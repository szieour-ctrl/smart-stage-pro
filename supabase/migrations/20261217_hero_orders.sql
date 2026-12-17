-- Hero Shots: server-owned orders (Dec 17, 2026 UX release). FOR REVIEW — not applied to production.
-- One credit is reserved per selected composition ("crop"). Each crop is authorised for three style jobs (Standard, Editorial
-- Depth of Field, Macro Depth of Field) plus one bounded recovery. Each crop is settled on its own: charged when at least
-- p_min_drafts drafts were delivered, otherwise the credit is released. A crop settles exactly once (row lock + state machine),
-- so a restored credit and a completed charge are mutually exclusive, and a late result is never billed.
-- Every function takes a per-user advisory lock before it reads or writes the ledger balance, so simultaneous requests serialise.

create table if not exists hero_orders (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  request_key  text not null,
  kind         text not null default 'draft' check (kind in ('draft','iteration')),
  created_at   timestamptz not null default now(),
  unique (user_id, request_key)
);

create table if not exists hero_order_crops (
  id             uuid primary key default gen_random_uuid(),
  order_id       uuid not null references hero_orders(id),
  user_id        uuid not null,
  crop_key       text not null,
  crop_version   text not null,
  state          text not null default 'reserved' check (state in ('reserved','charged','released')),
  delivered      int  not null default 0,
  created_at     timestamptz not null default now(),
  settled_at     timestamptz,
  unique (order_id, crop_key)
);

create table if not exists hero_order_jobs (
  id          uuid primary key default gen_random_uuid(),
  crop_id     uuid not null references hero_order_crops(id),
  user_id     uuid not null,
  style       text not null check (style in ('standard','editorial_dof','fixture_macro')),
  attempt     int  not null check (attempt in (1,2)),
  job_id      text,
  status      text not null default 'started' check (status in ('started','done','failed','late')),
  cause       text,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  unique (crop_id, style, attempt)
);
create index if not exists hero_order_jobs_job_id on hero_order_jobs(job_id);

create table if not exists hero_finals (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  draft_id    text not null,
  state       text not null default 'paid' check (state in ('paid','delivered','refunded')),
  charges     int  not null default 0,
  refunds     int  not null default 0,
  updated_at  timestamptz not null default now(),
  unique (user_id, draft_id)
);

-- Ledger rows made here carry a unique description, so a repeat can never insert twice.
create unique index if not exists credit_ledger_hero_description_uq
  on credit_ledger (user_id, description) where description like 'hero:%';

create or replace function hero_ledger_add(p_user uuid, p_amount int, p_type text, p_reason text, p_desc text)
returns int language plpgsql as $$
declare v_bal int; v_team uuid;
begin
  select balance_after into v_bal from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1;
  v_bal := coalesce(v_bal, 0) + p_amount;
  select team_id into v_team from users where id = p_user;
  insert into credit_ledger (user_id, team_id, type, amount, balance_after, reason, description)
  values (p_user, v_team, p_type, p_amount, v_bal, p_reason, p_desc);
  return v_bal;
end $$;

create or replace function hero_balance(p_user uuid) returns int language sql stable as $$
  select coalesce((select balance_after from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1), 0)
$$;

-- Reserve one credit per crop. p_crops: [{"cropKey":"...","cropVersion":"..."}] (1–4, unique keys).
create or replace function hero_reserve_order(p_user uuid, p_key text, p_kind text, p_crops jsonb)
returns jsonb language plpgsql as $$
declare
  v_n int; v_distinct int; v_bal int; v_order uuid; c jsonb; v_crop uuid; v_out jsonb := '[]'::jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select id into v_order from hero_orders where user_id = p_user and request_key = p_key;
  if found then   -- the same request again: answered, never charged twice
    select coalesce(jsonb_agg(jsonb_build_object('cropKey', crop_key, 'cropId', id, 'state', state)), '[]') into v_out from hero_order_crops where order_id = v_order;
    return jsonb_build_object('ok', true, 'duplicate', true, 'orderId', v_order, 'crops', v_out, 'balance', hero_balance(p_user));
  end if;
  v_n := coalesce(jsonb_array_length(p_crops), 0);
  select count(distinct x->>'cropKey') into v_distinct from jsonb_array_elements(p_crops) x;
  if v_n < 1 or v_n > 4 or v_distinct <> v_n then
    return jsonb_build_object('ok', false, 'code', 'HERO_BATCH_LIMIT', 'error', 'Select between 1 and 4 different Hero Shots.');
  end if;
  if exists (select 1 from jsonb_array_elements(p_crops) x where coalesce(x->>'cropKey','') = '' or coalesce(x->>'cropVersion','') = '') then
    return jsonb_build_object('ok', false, 'code', 'HERO_STALE', 'error', 'Refresh the page and select your Hero Shots again.');
  end if;
  v_bal := hero_balance(p_user);
  if v_bal < v_n then
    return jsonb_build_object('ok', false, 'code', 'NO_CREDITS', 'balance', v_bal, 'cost', v_n);
  end if;
  insert into hero_orders (user_id, request_key, kind) values (p_user, p_key, case when p_kind = 'iteration' then 'iteration' else 'draft' end) returning id into v_order;
  for c in select * from jsonb_array_elements(p_crops) loop
    insert into hero_order_crops (order_id, user_id, crop_key, crop_version) values (v_order, p_user, c->>'cropKey', c->>'cropVersion') returning id into v_crop;
    v_bal := hero_ledger_add(p_user, -1, 'usage', 'hero_crop_reserve', 'hero:crop:' || v_crop);
    v_out := v_out || jsonb_build_object('cropKey', c->>'cropKey', 'cropId', v_crop, 'state', 'reserved');
  end loop;
  return jsonb_build_object('ok', true, 'duplicate', false, 'orderId', v_order, 'crops', v_out, 'balance', v_bal);
end $$;

-- Authorise one render: attempt 1 for each of the three styles, attempt 2 only for a style whose attempt 1 failed (one recovery per
-- style, at most one recovery in total per crop). In-flight jobs count. Nothing is inferred from other activity.
create or replace function hero_authorize_job(p_user uuid, p_crop uuid, p_style text, p_attempt int)
returns jsonb language plpgsql as $$
declare v_state text; v_prev text; v_rec int;
begin
  select state into v_state from hero_order_crops where id = p_crop and user_id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'HERO_NOT_PAID', 'error', 'Generate Hero Shots from the selector to pay for this composition first.'); end if;
  if v_state <> 'reserved' then return jsonb_build_object('ok', false, 'code', 'HERO_CROP_CLOSED', 'error', 'This composition is already settled.'); end if;
  if p_attempt = 2 then
    select status into v_prev from hero_order_jobs where crop_id = p_crop and style = p_style and attempt = 1;
    select count(*) into v_rec from hero_order_jobs where crop_id = p_crop and attempt = 2;
    if v_prev is distinct from 'failed' or v_rec >= 1 then
      return jsonb_build_object('ok', false, 'code', 'HERO_BATCH_LIMIT', 'error', 'No further attempts are authorised for this style.');
    end if;
  end if;
  begin
    insert into hero_order_jobs (crop_id, user_id, style, attempt) values (p_crop, p_user, p_style, p_attempt);
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'HERO_BATCH_LIMIT', 'error', 'This style was already requested for this composition.');
  end;
  return jsonb_build_object('ok', true);
end $$;

create or replace function hero_job_attach(p_user uuid, p_crop uuid, p_style text, p_attempt int, p_job text)
returns void language sql as $$
  update hero_order_jobs set job_id = p_job where crop_id = p_crop and style = p_style and attempt = p_attempt and user_id = p_user;
$$;

-- Called by the render function when a job ends. A job that ends after its crop was settled is marked 'late' and changes nothing.
create or replace function hero_job_mark(p_job text, p_status text, p_cause text)
returns text language plpgsql as $$
declare j hero_order_jobs; v_state text;
begin
  select * into j from hero_order_jobs where job_id = p_job for update;
  if not found then return 'unknown'; end if;
  select state into v_state from hero_order_crops where id = j.crop_id;
  if v_state <> 'reserved' or j.status <> 'started' then
    if j.status = 'started' then update hero_order_jobs set status = 'late', finished_at = now(), cause = p_cause where id = j.id; end if;
    return 'late';
  end if;
  update hero_order_jobs set status = case when p_status = 'done' then 'done' else 'failed' end, cause = p_cause, finished_at = now() where id = j.id;
  return 'ok';
end $$;

-- Settle one crop. Jobs still running are waited for until p_deadline_seconds after they started; past that they count as failed (cause 'timeout').
create or replace function hero_settle_crop(p_user uuid, p_crop uuid, p_min_drafts int, p_deadline_seconds int)
returns jsonb language plpgsql as $$
declare v_state text; v_done int; v_running int; v_bal int; v_styles jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select state into v_state from hero_order_crops where id = p_crop and user_id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'HERO_NOT_PAID'); end if;
  if v_state <> 'reserved' then
    select delivered into v_done from hero_order_crops where id = p_crop;
    return jsonb_build_object('ok', true, 'state', v_state, 'delivered', v_done, 'balance', hero_balance(p_user));
  end if;
  update hero_order_jobs set status = 'failed', cause = 'timeout', finished_at = now()
   where crop_id = p_crop and status = 'started' and started_at < now() - make_interval(secs => p_deadline_seconds);
  select count(distinct style) filter (where status = 'done'), count(*) filter (where status = 'started') into v_done, v_running from hero_order_jobs where crop_id = p_crop;
  if v_running > 0 then return jsonb_build_object('ok', true, 'state', 'pending', 'delivered', v_done); end if;
  select coalesce(jsonb_agg(distinct style) filter (where status = 'done'), '[]') into v_styles from hero_order_jobs where crop_id = p_crop;
  if v_done >= p_min_drafts then
    update hero_order_crops set state = 'charged', delivered = v_done, settled_at = now() where id = p_crop;
    return jsonb_build_object('ok', true, 'state', 'charged', 'delivered', v_done, 'styles', v_styles, 'balance', hero_balance(p_user));
  end if;
  v_bal := hero_ledger_add(p_user, 1, 'refund', 'hero_crop_release', 'hero:release:' || p_crop);
  update hero_order_crops set state = 'released', delivered = v_done, settled_at = now() where id = p_crop;
  return jsonb_build_object('ok', true, 'state', 'released', 'delivered', v_done, 'styles', v_styles, 'balance', v_bal);
end $$;

-- A finished photograph: one credit per draft. A repeat request, or a retry after a failed upscale that was refunded, ends with one net charge.
create or replace function hero_final_begin(p_user uuid, p_draft text)
returns jsonb language plpgsql as $$
declare f hero_finals; v_bal int;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select * into f from hero_finals where user_id = p_user and draft_id = p_draft for update;
  if found and f.state in ('paid','delivered') then
    return jsonb_build_object('ok', true, 'charged', false, 'state', f.state, 'balance', hero_balance(p_user));
  end if;
  if hero_balance(p_user) < 1 then return jsonb_build_object('ok', false, 'code', 'NO_CREDITS', 'balance', hero_balance(p_user), 'cost', 1); end if;
  if not found then
    insert into hero_finals (user_id, draft_id, state, charges) values (p_user, p_draft, 'paid', 1) returning * into f;
  else
    update hero_finals set state = 'paid', charges = charges + 1, updated_at = now() where id = f.id returning * into f;
  end if;
  v_bal := hero_ledger_add(p_user, -1, 'usage', 'hero_shot_final', 'hero:final:' || f.id || ':' || f.charges);
  return jsonb_build_object('ok', true, 'charged', true, 'state', 'paid', 'balance', v_bal);
end $$;

create or replace function hero_final_fail(p_user uuid, p_draft text)
returns jsonb language plpgsql as $$
declare f hero_finals; v_bal int;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select * into f from hero_finals where user_id = p_user and draft_id = p_draft for update;
  if not found or f.state <> 'paid' then return jsonb_build_object('ok', true, 'refunded', false, 'balance', hero_balance(p_user)); end if;
  v_bal := hero_ledger_add(p_user, 1, 'refund', 'hero_final_refund', 'hero:finalrefund:' || f.id || ':' || f.charges);
  update hero_finals set state = 'refunded', refunds = refunds + 1, updated_at = now() where id = f.id;
  return jsonb_build_object('ok', true, 'refunded', true, 'balance', v_bal);
end $$;

create or replace function hero_final_done(p_user uuid, p_draft text)
returns jsonb language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  update hero_finals set state = 'delivered', updated_at = now() where user_id = p_user and draft_id = p_draft and state = 'paid';
  return jsonb_build_object('ok', true);
end $$;

-- Duplicate audit (run before creating the unique index; expect zero rows):
--   select user_id, description, count(*) from credit_ledger where description like 'hero:%' group by 1,2 having count(*) > 1;
-- Rollback:
--   drop function if exists hero_final_done, hero_final_fail, hero_final_begin, hero_settle_crop, hero_job_mark, hero_job_attach,
--     hero_authorize_job, hero_reserve_order, hero_balance, hero_ledger_add;
--   drop index if exists credit_ledger_hero_description_uq;
--   drop table if exists hero_finals, hero_order_jobs, hero_order_crops, hero_orders;

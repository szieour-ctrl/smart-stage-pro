-- Hero Shots: server-owned orders (Dec 17, 2026 UX release, revision 2). FOR REVIEW — not applied to production.
-- SECURITY MODEL: every table and function here is for the trusted backend only (service_role: the Netlify functions). RLS is enabled with
-- no policies, table privileges are revoked from PUBLIC/anon/authenticated, and function EXECUTE is revoked from PUBLIC/anon/authenticated,
-- so a browser holding only the anon or a user JWT cannot reach any of it through PostgREST. The user id is always taken from the verified
-- token by the Netlify function, never from the request body. Delivery of a draft and of a final is recorded by the functions that
-- performed the work (hero-openai-background, upscale-image), never by the browser.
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
  meta           jsonb not null default '{}'::jsonb,           -- name, crop box, room label: enough to show the composition after a refresh
  source_key     text,                                         -- private object holding the identical source bytes all three styles were rendered from
  expires_at     timestamptz not null default (now() + interval '7 days'),   -- drafts are kept at least this long
  purged_at      timestamptz,
  created_at     timestamptz not null default now(),
  settled_at     timestamptz,
  unique (order_id, crop_key)
);
create index if not exists hero_order_crops_user_created on hero_order_crops(user_id, created_at desc);
create index if not exists hero_order_crops_reserved on hero_order_crops(created_at) where state = 'reserved';

create table if not exists hero_order_jobs (
  id          uuid primary key default gen_random_uuid(),
  crop_id     uuid not null references hero_order_crops(id),
  user_id     uuid not null,
  style       text not null check (style in ('standard','editorial_dof','fixture_macro')),
  attempt     int  not null check (attempt in (1,2)),
  job_id      text,
  draft_key   text,                                            -- private object holding the delivered draft; set only by the render function
  validation  jsonb,                                           -- the draft's existing quality-check result and warnings, kept with the draft so a recovered draft needs no new check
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
  final_key       text,                                        -- the purchased photograph, kept for as long as the account exists
  final_clean_key text,                                        -- the upscaled photograph without the disclosure badge; saved by the upscale function BEFORE delivery is reported
  compliance_state text not null default 'pending' check (compliance_state in ('pending','attached','failed')),  -- AB 723 compliance-page attachment, tracked so it cannot be silently skipped
  compliance_error text,
  updated_at  timestamptz not null default now(),
  unique (user_id, draft_id)
);
create index if not exists hero_finals_paid on hero_finals(updated_at) where state = 'paid';

-- Backend only. RLS on with no policy denies every non-bypass role; privileges are revoked as a second, independent lock.
alter table hero_orders      enable row level security;
alter table hero_order_crops enable row level security;
alter table hero_order_jobs  enable row level security;
alter table hero_finals      enable row level security;
revoke all on hero_orders, hero_order_crops, hero_order_jobs, hero_finals from public, anon, authenticated;
grant all on hero_orders, hero_order_crops, hero_order_jobs, hero_finals to service_role;

-- Ledger rows made here carry a unique description, so a repeat can never insert twice.
create unique index if not exists credit_ledger_hero_description_uq
  on credit_ledger (user_id, description) where description like 'hero:%';

create or replace function hero_ledger_add(p_user uuid, p_amount int, p_type text, p_reason text, p_desc text)
returns int language plpgsql set search_path = public, pg_temp as $$
declare v_bal int; v_team uuid;
begin
  select balance_after into v_bal from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1;
  v_bal := coalesce(v_bal, 0) + p_amount;
  select team_id into v_team from users where id = p_user;
  insert into credit_ledger (user_id, team_id, type, amount, balance_after, reason, description)
  values (p_user, v_team, p_type, p_amount, v_bal, p_reason, p_desc);
  return v_bal;
end $$;

create or replace function hero_balance(p_user uuid) returns int language sql stable set search_path = public, pg_temp as $$
  select coalesce((select balance_after from credit_ledger where user_id = p_user order by created_at desc, id desc limit 1), 0)
$$;

-- Reserve one credit per crop. p_crops: [{"cropKey":"...","cropVersion":"...","meta":{...}}] (1–4, unique keys).
create or replace function hero_reserve_order(p_user uuid, p_key text, p_kind text, p_crops jsonb)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  v_n int; v_distinct int; v_bal int; v_order uuid; c jsonb; v_crop uuid; v_out jsonb := '[]'::jsonb; v_meta jsonb; v_exp timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select id into v_order from hero_orders where user_id = p_user and request_key = p_key;
  if found then   -- the same request again: answered, never charged twice
    select coalesce(jsonb_agg(jsonb_build_object('cropKey', crop_key, 'cropId', id, 'state', state, 'expiresAt', expires_at)), '[]') into v_out from hero_order_crops where order_id = v_order;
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
    v_meta := case when jsonb_typeof(c->'meta') = 'object' and pg_column_size(c->'meta') <= 8192 then c->'meta' else '{}'::jsonb end;
    insert into hero_order_crops (order_id, user_id, crop_key, crop_version, meta) values (v_order, p_user, c->>'cropKey', c->>'cropVersion', v_meta) returning id, expires_at into v_crop, v_exp;
    v_bal := hero_ledger_add(p_user, -1, 'usage', 'hero_crop_reserve', 'hero:crop:' || v_crop);
    v_out := v_out || jsonb_build_object('cropKey', c->>'cropKey', 'cropId', v_crop, 'state', 'reserved', 'expiresAt', v_exp);
  end loop;
  return jsonb_build_object('ok', true, 'duplicate', false, 'orderId', v_order, 'crops', v_out, 'balance', v_bal);
end $$;

-- Authorise one render: attempt 1 for each of the three styles; attempt 2 only for a style whose attempt 1 failed (one recovery per
-- failed style). In-flight jobs count. Nothing is inferred from other activity.
create or replace function hero_authorize_job(p_user uuid, p_crop uuid, p_style text, p_attempt int)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare v_state text; v_prev text; v_exp timestamptz;
begin
  select state, expires_at into v_state, v_exp from hero_order_crops where id = p_crop and user_id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'HERO_NOT_PAID', 'error', 'Generate Hero Shots from the selector to pay for this composition first.'); end if;
  if v_state <> 'reserved' then return jsonb_build_object('ok', false, 'code', 'HERO_CROP_CLOSED', 'error', 'This composition is already settled.'); end if;
  if p_attempt = 2 then
    select status into v_prev from hero_order_jobs where crop_id = p_crop and style = p_style and attempt = 1;
    if v_prev is distinct from 'failed' then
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
returns void language sql set search_path = public, pg_temp as $$
  update hero_order_jobs set job_id = p_job where crop_id = p_crop and style = p_style and attempt = p_attempt and user_id = p_user;
$$;

-- Which user, crop and style a render job belongs to. The render function uses it to file the draft under the right private key.
create or replace function hero_job_info(p_job text) returns jsonb language sql stable set search_path = public, pg_temp as $$
  select coalesce((select jsonb_build_object('userId', user_id, 'cropId', crop_id, 'style', style, 'attempt', attempt) from hero_order_jobs where job_id = p_job), 'null'::jsonb)
$$;

-- The source bytes are filed once per crop by the render function.
create or replace function hero_crop_source(p_crop uuid, p_key text) returns void language sql set search_path = public, pg_temp as $$
  update hero_order_crops set source_key = p_key where id = p_crop and source_key is null;
$$;

-- Called by the render function when a job ends. 'done' is only recorded together with the private key the draft was saved under.
-- A job that ends after its crop was settled is marked 'late' and changes nothing.
create or replace function hero_job_mark(p_job text, p_status text, p_cause text, p_key text default null)
returns text language plpgsql set search_path = public, pg_temp as $$
declare j hero_order_jobs; v_state text;
begin
  select * into j from hero_order_jobs where job_id = p_job for update;
  if not found then return 'unknown'; end if;
  select state into v_state from hero_order_crops where id = j.crop_id;
  if v_state <> 'reserved' or j.status <> 'started' then
    if j.status = 'started' then update hero_order_jobs set status = 'late', finished_at = now(), cause = p_cause where id = j.id; end if;
    return 'late';
  end if;
  if p_status = 'done' and coalesce(p_key, '') = '' then p_status := 'failed'; p_cause := coalesce(p_cause, 'save_failed'); end if;  -- delivered means saved
  update hero_order_jobs set status = case when p_status = 'done' then 'done' else 'failed' end, cause = p_cause, draft_key = case when p_status = 'done' then p_key end, finished_at = now() where id = j.id;
  return 'ok';
end $$;

-- Settle one crop. Jobs still running are waited for until p_deadline_seconds after they started; past that they count as failed (cause 'timeout').
-- Charged when at least p_min_drafts DISTINCT styles were delivered, otherwise the credit is restored. Drafts that were delivered stay available either way.
create or replace function hero_settle_crop(p_user uuid, p_crop uuid, p_min_drafts int, p_deadline_seconds int)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare v_state text; v_done int; v_running int; v_bal int; v_styles jsonb; v_exp timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select state, expires_at into v_state, v_exp from hero_order_crops where id = p_crop and user_id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'HERO_NOT_PAID'); end if;
  select coalesce(jsonb_agg(distinct style) filter (where status = 'done'), '[]') into v_styles from hero_order_jobs where crop_id = p_crop;
  if v_state <> 'reserved' then
    select delivered into v_done from hero_order_crops where id = p_crop;
    return jsonb_build_object('ok', true, 'state', v_state, 'delivered', v_done, 'styles', v_styles, 'expiresAt', v_exp, 'balance', hero_balance(p_user));
  end if;
  update hero_order_jobs set status = 'failed', cause = 'timeout', finished_at = now()
   where crop_id = p_crop and status = 'started' and started_at < now() - make_interval(secs => p_deadline_seconds);
  select count(distinct style) filter (where status = 'done'), count(*) filter (where status = 'started') into v_done, v_running from hero_order_jobs where crop_id = p_crop;
  if v_running > 0 then return jsonb_build_object('ok', true, 'state', 'pending', 'delivered', v_done); end if;
  select coalesce(jsonb_agg(distinct style) filter (where status = 'done'), '[]') into v_styles from hero_order_jobs where crop_id = p_crop;
  if v_done >= p_min_drafts then
    update hero_order_crops set state = 'charged', delivered = v_done, settled_at = now() where id = p_crop;
    return jsonb_build_object('ok', true, 'state', 'charged', 'delivered', v_done, 'styles', v_styles, 'expiresAt', v_exp, 'balance', hero_balance(p_user));
  end if;
  v_bal := hero_ledger_add(p_user, 1, 'refund', 'hero_crop_release', 'hero:release:' || p_crop);
  update hero_order_crops set state = 'released', delivered = v_done, settled_at = now() where id = p_crop;
  return jsonb_build_object('ok', true, 'state', 'released', 'delivered', v_done, 'styles', v_styles, 'expiresAt', v_exp, 'balance', v_bal);
end $$;

-- A finished photograph: one credit per draft. The draft id is "<cropId>:<style>" and must name a draft that this user's server-side
-- job record shows as delivered. A repeat request, or a retry after a failed upscale that was refunded, ends with one net charge.
create or replace function hero_final_begin(p_user uuid, p_draft text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare f hero_finals; v_bal int; v_crop uuid; v_style text; v_ok boolean; v_had boolean;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  if p_draft !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(standard|editorial_dof|fixture_macro)$' then
    return jsonb_build_object('ok', false, 'code', 'HERO_DRAFT_UNAVAILABLE', 'error', 'This draft is not available.');
  end if;
  select * into f from hero_finals where user_id = p_user and draft_id = p_draft for update;
  v_had := found;   -- later SELECTs reset FOUND
  if v_had and f.state in ('paid','delivered') then
    return jsonb_build_object('ok', true, 'charged', false, 'state', f.state, 'balance', hero_balance(p_user));
  end if;
  v_crop := split_part(p_draft, ':', 1)::uuid; v_style := split_part(p_draft, ':', 2);
  select exists (select 1 from hero_order_jobs j join hero_order_crops c on c.id = j.crop_id
                  where j.crop_id = v_crop and c.user_id = p_user and j.style = v_style and j.status = 'done' and j.draft_key is not null
                    and c.purged_at is null and c.expires_at > now()) into v_ok;
  if not v_ok then return jsonb_build_object('ok', false, 'code', 'HERO_DRAFT_UNAVAILABLE', 'error', 'This draft is not available. It may have expired.'); end if;
  if hero_balance(p_user) < 1 then return jsonb_build_object('ok', false, 'code', 'NO_CREDITS', 'balance', hero_balance(p_user), 'cost', 1); end if;
  if not v_had then
    insert into hero_finals (user_id, draft_id, state, charges) values (p_user, p_draft, 'paid', 1) returning * into f;
  else
    update hero_finals set state = 'paid', charges = charges + 1, updated_at = now() where id = f.id returning * into f;
  end if;
  v_bal := hero_ledger_add(p_user, -1, 'usage', 'hero_shot_final', 'hero:final:' || f.id || ':' || f.charges);
  return jsonb_build_object('ok', true, 'charged', true, 'state', 'paid', 'balance', v_bal);
end $$;

-- The upscale function asks before it runs: a final may be produced only for a purchase that stands (paid, or delivered earlier: free repeat).
create or replace function hero_final_authorize(p_user uuid, p_draft text)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select coalesce((select jsonb_build_object('ok', f.state in ('paid','delivered'), 'state', f.state,
            'draftKey', (select j.draft_key from hero_order_jobs j where j.crop_id::text = split_part(p_draft, ':', 1) and j.style = split_part(p_draft, ':', 2) and j.status = 'done' and j.draft_key is not null limit 1),
            'finalKey', f.final_key, 'finalCleanKey', f.final_clean_key)
          from hero_finals f where f.user_id = p_user and f.draft_id = p_draft),
          jsonb_build_object('ok', false, 'state', 'none'))
$$;

-- The upscale function reports what actually happened, from the server, before it answers the browser. Success on a purchase that was
-- already refunded is NOT accepted (the function then withholds the image), so a restored credit and a completed charge never coexist.
create or replace function hero_final_report(p_user uuid, p_draft text, p_ok boolean, p_clean_key text default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare f hero_finals; v_bal int; v_ok boolean := p_ok;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select * into f from hero_finals where user_id = p_user and draft_id = p_draft for update;
  if not found then return jsonb_build_object('ok', true, 'accepted', false, 'refunded', false, 'balance', hero_balance(p_user)); end if;
  if v_ok and coalesce(p_clean_key, '') = '' then v_ok := false; end if;   -- delivered means SAVED: a success with nothing stored is a failure and is refunded
  if v_ok then
    if f.state = 'paid' then update hero_finals set state = 'delivered', final_clean_key = p_clean_key, updated_at = now() where id = f.id; end if;
    return jsonb_build_object('ok', true, 'accepted', f.state in ('paid','delivered'), 'refunded', false, 'balance', hero_balance(p_user));
  end if;
  if f.state <> 'paid' then return jsonb_build_object('ok', true, 'accepted', false, 'refunded', false, 'balance', hero_balance(p_user)); end if;
  v_bal := hero_ledger_add(p_user, 1, 'refund', 'hero_final_refund', 'hero:finalrefund:' || f.id || ':' || f.charges);
  update hero_finals set state = 'refunded', refunds = refunds + 1, updated_at = now() where id = f.id;
  return jsonb_build_object('ok', true, 'accepted', false, 'refunded', true, 'balance', v_bal);
end $$;

-- Where the purchased photograph is kept (set after the browser uploads it to the private location the backend signed).
create or replace function hero_final_store(p_user uuid, p_draft text, p_final text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
begin
  update hero_finals set final_key = p_final, updated_at = now()
   where user_id = p_user and draft_id = p_draft and state = 'delivered';
  return jsonb_build_object('ok', found);
end $$;

-- What a returning subscriber can reopen: compositions whose drafts have not expired (7 days) plus any composition with a purchased final.
create or replace function hero_recover(p_user uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(row order by created desc), '[]'::jsonb) from (
    select c.created_at as created, jsonb_build_object(
      'cropId', c.id, 'orderId', c.order_id, 'kind', o.kind, 'state', c.state, 'delivered', c.delivered, 'meta', c.meta,
      'sourceKey', case when c.purged_at is null then c.source_key end, 'createdAt', c.created_at, 'expiresAt', c.expires_at,
      'jobs', coalesce((select jsonb_agg(jsonb_build_object('style', j.style, 'attempt', j.attempt, 'status', j.status, 'cause', j.cause,
                          'draftKey', case when c.purged_at is null then j.draft_key end, 'validation', j.validation, 'startedAt', j.started_at) order by j.style, j.attempt)
                        from hero_order_jobs j where j.crop_id = c.id), '[]'::jsonb),
      'finals', coalesce((select jsonb_agg(jsonb_build_object('draftId', f.draft_id, 'state', f.state, 'finalKey', f.final_key, 'finalCleanKey', f.final_clean_key, 'complianceState', f.compliance_state, 'complianceError', f.compliance_error))
                        from hero_finals f where f.user_id = c.user_id and f.draft_id like c.id::text || ':%' and f.state in ('paid','delivered')), '[]'::jsonb)
    ) as row
    from hero_order_crops c join hero_orders o on o.id = c.order_id
    where c.user_id = p_user
      and ((c.expires_at > now() and c.purged_at is null)
           or exists (select 1 from hero_finals f where f.user_id = c.user_id and f.draft_id like c.id::text || ':%' and f.state = 'delivered'))
    order by c.created_at desc limit 40
  ) t
$$;

-- Quality-check result kept with the draft (advisory only; never affects billing). Shape is enforced here, not trusted from the browser.
create or replace function hero_job_validation(p_user uuid, p_crop uuid, p_style text, p_val jsonb)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare v jsonb; n int;
begin
  if p_val is null or jsonb_typeof(p_val) <> 'object' or coalesce(p_val->>'state','') not in ('passed','flagged','unchecked') then return jsonb_build_object('ok', false); end if;
  v := jsonb_build_object('state', p_val->>'state',
        'issues', coalesce((select jsonb_agg(left(x, 240)) from (select jsonb_array_elements_text(case when jsonb_typeof(p_val->'issues') = 'array' then p_val->'issues' else '[]'::jsonb end) as x limit 5) q), '[]'::jsonb));
  update hero_order_jobs j set validation = v
   where j.id = (select j2.id from hero_order_jobs j2 join hero_order_crops c on c.id = j2.crop_id
                  where j2.crop_id = p_crop and c.user_id = p_user and j2.style = p_style and j2.status = 'done' order by j2.attempt desc limit 1);
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n > 0);
end $$;

-- The originating property and source image, recorded with the composition so a final bought in a later session follows the same compliance workflow.
create or replace function hero_crop_context(p_user uuid, p_crop uuid, p_ctx jsonb)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare n int;
begin
  if p_ctx is null or jsonb_typeof(p_ctx) <> 'object' or length(p_ctx::text) > 3000 then return jsonb_build_object('ok', false); end if;
  update hero_order_crops set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('compliance', p_ctx) where id = p_crop and user_id = p_user;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n > 0);
end $$;

-- Compliance-page attachment state for a purchased final: 'attached' only when the attachment workflow reports success.
create or replace function hero_final_compliance(p_user uuid, p_draft text, p_state text, p_error text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
begin
  if p_state not in ('pending','attached','failed') then return jsonb_build_object('ok', false); end if;
  update hero_finals set compliance_state = p_state, compliance_error = left(p_error, 300), updated_at = now()
   where user_id = p_user and draft_id = p_draft and state = 'delivered';
  return jsonb_build_object('ok', found);
end $$;

-- A purchase that was reported delivered but has nothing stored is refunded (cannot happen through the upscale function; this covers lost storage).
create or replace function hero_finals_unstored(p_age_seconds int, p_limit int)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('userId', user_id, 'draftId', draft_id, 'cleanKey', final_clean_key, 'finalKey', final_key)), '[]'::jsonb)
  from (select * from hero_finals where state = 'delivered' and final_key is null and updated_at < now() - make_interval(secs => p_age_seconds) order by updated_at limit p_limit) t
$$;
create or replace function hero_final_unavailable(p_user uuid, p_draft text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare f hero_finals; v_bal int;
begin
  perform pg_advisory_xact_lock(hashtext('hero:' || p_user::text));
  select * into f from hero_finals where user_id = p_user and draft_id = p_draft and state = 'delivered' for update;
  if not found then return jsonb_build_object('ok', true, 'refunded', false); end if;
  v_bal := hero_ledger_add(p_user, 1, 'refund', 'hero_final_refund', 'hero:finalrefund:' || f.id || ':' || f.charges);
  update hero_finals set state = 'refunded', refunds = refunds + 1, final_key = null, final_clean_key = null, updated_at = now() where id = f.id;
  return jsonb_build_object('ok', true, 'refunded', true, 'balance', v_bal);
end $$;

-- AUTOMATIC RECONCILIATION (no subscriber action needed). Run every few minutes by a scheduled function.
--  1. A reserved crop whose jobs have all ended, timed out, or that was never started within p_abandon seconds is settled by the same
--     rule as an interactive settle: charged at p_min distinct drafts, otherwise its credit is restored.
--  2. A final still 'paid' after p_final_deadline seconds with no success reported by the upscale function is refunded.
create or replace function hero_reconcile(p_min int, p_job_deadline int, p_abandon int, p_final_deadline int)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare r record; s jsonb; v_charged int := 0; v_released int := 0; v_pending int := 0; v_refunded int := 0; f jsonb;
begin
  for r in select id, user_id from hero_order_crops
            where state = 'reserved' and created_at < now() - make_interval(secs => p_abandon) order by user_id, created_at loop
    s := hero_settle_crop(r.user_id, r.id, p_min, p_job_deadline);
    if s->>'state' = 'charged' then v_charged := v_charged + 1;
    elsif s->>'state' = 'released' then v_released := v_released + 1;
    else v_pending := v_pending + 1; end if;
  end loop;
  for r in select user_id, draft_id from hero_finals where state = 'paid' and updated_at < now() - make_interval(secs => p_final_deadline) order by user_id loop
    f := hero_final_report(r.user_id, r.draft_id, false);
    if (f->>'refunded')::boolean then v_refunded := v_refunded + 1; end if;
  end loop;
  return jsonb_build_object('charged', v_charged, 'released', v_released, 'pending', v_pending, 'finalsRefunded', v_refunded);
end $$;

-- Retention: drafts are removed one day after they expire (never before the seven days promised). Purchased finals are not touched.
create or replace function hero_expired_drafts(p_limit int)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('cropId', c.id,
           'keys', (select coalesce(jsonb_agg(k), '[]'::jsonb) from (select j.draft_key as k from hero_order_jobs j where j.crop_id = c.id and j.draft_key is not null
                    union all select c.source_key where c.source_key is not null) q))), '[]'::jsonb)
  from (select * from hero_order_crops where purged_at is null and state <> 'reserved' and expires_at < now() - interval '1 day' order by expires_at limit p_limit) c
$$;
create or replace function hero_mark_purged(p_crops uuid[])
returns int language plpgsql set search_path = public, pg_temp as $$
declare n int;
begin
  update hero_order_jobs set draft_key = null where crop_id = any(p_crops);
  update hero_order_crops set purged_at = now(), source_key = null where id = any(p_crops) and purged_at is null;
  get diagnostics n = row_count; return n;
end $$;

-- EXECUTE is revoked from everyone but the trusted backend role.
do $$
declare fn record;
begin
  for fn in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('hero_ledger_add','hero_balance','hero_reserve_order','hero_authorize_job','hero_job_attach','hero_job_info',
               'hero_crop_source','hero_job_mark','hero_settle_crop','hero_final_begin','hero_final_authorize','hero_final_report','hero_final_store','hero_recover',
               'hero_reconcile','hero_expired_drafts','hero_mark_purged','hero_job_validation','hero_crop_context','hero_final_compliance','hero_finals_unstored','hero_final_unavailable') loop
    execute format('revoke all on function %s from public, anon, authenticated', fn.sig);
    execute format('grant execute on function %s to service_role', fn.sig);
  end loop;
end $$;

-- Duplicate audit (run before creating the unique index; expect zero rows):
--   select user_id, description, count(*) from credit_ledger where description like 'hero:%' group by 1,2 having count(*) > 1;
-- Optional belt for the retention promise (S3 lifecycle on the private prefix, 10 days): hero-drafts/
-- Rollback (nothing here changes credit_ledger rows already written; refund any open reservation first with hero_reconcile(2,360,0,0)):
--   drop function if exists hero_mark_purged, hero_expired_drafts, hero_reconcile, hero_recover, hero_final_store, hero_final_report,
--     hero_final_authorize, hero_final_begin, hero_job_validation, hero_crop_context, hero_final_compliance, hero_finals_unstored, hero_final_unavailable, hero_settle_crop, hero_job_mark, hero_crop_source, hero_job_info, hero_job_attach,
--     hero_authorize_job, hero_reserve_order, hero_balance, hero_ledger_add;
--   drop index if exists credit_ledger_hero_description_uq;
--   drop table if exists hero_finals, hero_order_jobs, hero_order_crops, hero_orders;

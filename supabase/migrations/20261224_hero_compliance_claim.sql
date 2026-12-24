-- Hero Shot recovery fix: one compliance attachment per purchased final. Additive and re-runnable.
--   hero_final_compliance_claim  atomically lets ONE request attach a delivered final; everyone else is told it is attached or busy.
--   hero_final_compliance        an attached final is never moved back to pending/failed; a finished report releases the claim.
alter table hero_finals add column if not exists compliance_claimed_at timestamptz;

create or replace function public.hero_final_compliance_claim(p_user uuid, p_draft text, p_ttl_seconds int default 300)
returns jsonb language plpgsql set search_path to 'public', 'pg_temp' as $$
declare v_state text;
begin
  update hero_finals set compliance_claimed_at = now()
   where user_id = p_user and draft_id = p_draft and state = 'delivered' and compliance_state <> 'attached'
     and (compliance_claimed_at is null or compliance_claimed_at < now() - make_interval(secs => p_ttl_seconds));
  if found then return jsonb_build_object('ok', true, 'result', 'claimed'); end if;
  select compliance_state into v_state from hero_finals where user_id = p_user and draft_id = p_draft and state = 'delivered';
  if not found then return jsonb_build_object('ok', true, 'result', 'untracked'); end if;
  return jsonb_build_object('ok', true, 'result', case when v_state = 'attached' then 'attached' else 'busy' end);
end $$;

create or replace function public.hero_final_compliance(p_user uuid, p_draft text, p_state text, p_error text)
returns jsonb language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if p_state not in ('pending','attached','failed') then return jsonb_build_object('ok', false); end if;
  update hero_finals set compliance_state = p_state, compliance_error = left(p_error, 300), updated_at = now(), compliance_claimed_at = null
   where user_id = p_user and draft_id = p_draft and state = 'delivered' and (p_state = 'attached' or compliance_state <> 'attached');
  return jsonb_build_object('ok', found);
end $$;

revoke all on function public.hero_final_compliance_claim(uuid, text, int) from public, anon, authenticated;
grant execute on function public.hero_final_compliance_claim(uuid, text, int) to service_role;
revoke all on function public.hero_final_compliance(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.hero_final_compliance(uuid, text, text, text) to service_role;

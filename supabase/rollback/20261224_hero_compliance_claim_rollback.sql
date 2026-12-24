-- Restores hero_final_compliance as it was before 20261224. The added column is unused by the old code and can stay.
drop function if exists public.hero_final_compliance_claim(uuid, text, int);
create or replace function public.hero_final_compliance(p_user uuid, p_draft text, p_state text, p_error text)
returns jsonb language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if p_state not in ('pending','attached','failed') then return jsonb_build_object('ok', false); end if;
  update hero_finals set compliance_state = p_state, compliance_error = left(p_error, 300), updated_at = now()
   where user_id = p_user and draft_id = p_draft and state = 'delivered';
  return jsonb_build_object('ok', found);
end $$;

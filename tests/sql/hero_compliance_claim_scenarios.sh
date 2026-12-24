#!/usr/bin/env bash
# Compliance claim scenarios against a REAL Postgres (never production). Usage: PGHOST=... PGPORT=... PGUSER=... bash tests/sql/hero_compliance_claim_scenarios.sh
set -u
DB=hero_claim_$$; HERE="$(dirname "$0")/../.."
psql -q -d postgres -c "create database $DB" >/dev/null
for r in anon authenticated service_role; do psql -q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='$r') then create role $r nologin; end if; end \$\$" >/dev/null; done
Q="psql -q -t -A -d $DB -v ON_ERROR_STOP=1"
$Q >/dev/null <<'S'
create table hero_finals(user_id uuid, draft_id text, state text, compliance_state text not null default 'pending' check (compliance_state in ('pending','attached','failed')), compliance_error text, updated_at timestamptz default now(), unique(user_id,draft_id));
S
for i in 1 2; do $Q -f "$HERE/supabase/migrations/20261224_hero_compliance_claim.sql" >/dev/null || { echo "FAIL migration"; exit 1; }; done
FAILS=0
ok(){ if [ "$2" = "$3" ]; then echo "PASS $1 (= $3)"; else echo "FAIL $1: expected $2 got $3"; FAILS=$((FAILS+1)); fi; }
U=$(cat /proc/sys/kernel/random/uuid); O=$(cat /proc/sys/kernel/random/uuid)
$Q -c "insert into hero_finals values ('$U','a','delivered'),('$U','b','delivered'),('$U','p','paid')" >/dev/null
claim(){ $Q -c "select hero_final_compliance_claim('${3:-$U}','$1',${2:-300})->>'result'"; }
say(){ $Q -c "select hero_final_compliance('$U','$1','$2',null)" >/dev/null; }
st(){ $Q -c "select compliance_state from hero_finals where draft_id='$1'"; }
OUT=$(for i in $(seq 1 12); do claim a & done; wait)
ok "12 simultaneous claims: one wins" 1 "$(echo "$OUT" | grep -c claimed)"; ok "the rest are told it is busy" 11 "$(echo "$OUT" | grep -c busy)"
say a attached; ok "attached final" attached "$(claim a)"; ok "attached final, long after" attached "$(claim a 0)"
say a failed; ok "a late failure report cannot reopen it" attached "$(st a)"; say a pending; ok "nor a pending report" attached "$(st a)"
ok "new claim" claimed "$(claim b)"; say b failed; ok "a failed attachment can be claimed again" claimed "$(claim b)"
ok "an abandoned claim expires" claimed "$(claim b 0)"
ok "a final not recorded as delivered is left to the server's entry check" untracked "$(claim p)"
ok "another user gets no claim on it" untracked "$(claim b 0 $O)"
for r in anon authenticated; do ok "$r cannot call claim" f "$($Q -c "select has_function_privilege('$r','hero_final_compliance_claim(uuid,text,int)','execute')")"; done
$Q -f "$HERE/supabase/rollback/20261224_hero_compliance_claim_rollback.sql" >/dev/null && ok "rollback applies" 0 0
psql -q -d postgres -c "drop database $DB" >/dev/null
echo "$FAILS failures"; [ $FAILS -eq 0 ]

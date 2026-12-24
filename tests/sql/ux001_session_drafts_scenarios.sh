#!/usr/bin/env bash
# Draft storage scenarios against a REAL Postgres (never production). Usage: PGHOST=... PGPORT=... PGUSER=... bash tests/sql/ux001_session_drafts_scenarios.sh
set -u
DB=ux_drafts_$$; HERE="$(dirname "$0")/../.."
psql -q -d postgres -c "create database $DB" >/dev/null
for r in anon authenticated service_role; do psql -q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='$r') then create role $r nologin; end if; end \$\$" >/dev/null; done
Q="psql -q -t -A -d $DB -v ON_ERROR_STOP=1"
for i in 1 2; do $Q -f "$HERE/supabase/migrations/20261225_ux001_session_drafts.sql" >/dev/null || { echo "FAIL migration"; exit 1; }; done
FAILS=0
ok(){ if [ "$2" = "$3" ]; then echo "PASS $1 (= $3)"; else echo "FAIL $1: expected $2 got $3"; FAILS=$((FAILS+1)); fi; }
U=$(cat /proc/sys/kernel/random/uuid); O=$(cat /proc/sys/kernel/random/uuid); L=$(cat /proc/sys/kernel/random/uuid)
save(){ $Q -c "select ux_draft_save('${4:-$U}','$L','{\"n\":1}'::jsonb,'$2'::text[],$1)->>'${3:-ok}'"; }
$Q -c "select ux_draft_touch('$U','$L','{a,b}')" >/dev/null
ok "first save over version 0" true "$(save 0 '{a,b}')"
ok "a second tab holding version 0 is refused" stale "$(save 0 '{a}' error)"
ok "dropped files are reported" '["b"]' "$(save 1 '{a}' dropped)"
ok "expiry is seven days after the last save" t "$($Q -c "select expires_at between now()+interval '6 days 23 hours' and now()+interval '7 days' from ux_session_drafts")"
ok "another account cannot touch it (own row only)" 1 "$($Q -c "select ux_draft_save('$O','$L','{}'::jsonb,'{}',0)->>'version'")"
ok "owner draft unchanged" 2 "$($Q -c "select version from ux_session_drafts where user_id='$U'")"
OUT=$(for i in $(seq 1 8); do save 2 '{a}' & done; wait)
ok "8 simultaneous saves of one version: one wins" 1 "$(echo "$OUT" | grep -c true)"
ok "nothing expired yet" '[]' "$($Q -c "select ux_draft_claim_expired()")"
$Q -c "update ux_session_drafts set expires_at=now()-interval '1 second' where user_id='$U'" >/dev/null
ok "expired draft is claimed with its files" a "$($Q -c "select ux_draft_claim_expired()->0->'files'->>0")"
ok "only the expired one is removed" "$O" "$($Q -c "select user_id from ux_session_drafts")"
ok "discard returns the files" 0 "$($Q -c "select jsonb_array_length(ux_draft_discard('$O','$L')->0->'files')")"
for r in anon authenticated; do
  ok "$r cannot save" f "$($Q -c "select has_function_privilege('$r','ux_draft_save(uuid,uuid,jsonb,text[],bigint)','execute')")"
  ok "$r cannot read the table" f "$($Q -c "select has_table_privilege('$r','ux_session_drafts','select')")"
done
$Q -f "$HERE/supabase/rollback/20261225_ux001_session_drafts_rollback.sql" >/dev/null && ok "rollback keeps the table" t "$($Q -c "select to_regclass('ux_session_drafts') is not null")"
psql -q -d postgres -c "drop database $DB" >/dev/null
echo "$FAILS failures"; [ $FAILS -eq 0 ]

#!/usr/bin/env bash
# UX-001 Phase 2 migration + charging scenarios against a REAL local Postgres (never production).
# Usage: PGHOST=/tmp/pg PGPORT=54329 PGUSER=postgres bash tests/sql/ux001_phase2_scenarios.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"; M="$HERE/../../supabase/migrations"; DB=ux001_scn_$$
psql -q -d postgres -c "create database $DB" >/dev/null
for r in anon authenticated service_role; do psql -q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='$r') then create role $r nologin; end if; end \$\$" >/dev/null; done
psql -q -d postgres -c 'alter role service_role bypassrls' >/dev/null
Q="psql -q -t -A -d $DB -v ON_ERROR_STOP=1"
$Q -f "$HERE/ux001_phase2_schema_stub.sql" >/dev/null || exit 1
for f in 20261221_gap001_listing_asset_registry.sql 20261222_gap001b_disclosure_original.sql; do $Q -f "$M/$f" >/dev/null 2>/tmp/ux.err || { echo "FAIL $f"; cat /tmp/ux.err; exit 1; }; done
FAILS=0; N=0
ok(){ N=$((N+1)); if [ "$2" = "$3" ]; then echo "PASS $1 (= $3)"; else echo "FAIL $1: expected $2 got $3"; FAILS=$((FAILS+1)); fi; }
q(){ $Q -c "$1" 2>&1; }
j(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)"; }
UA=$(cat /proc/sys/kernel/random/uuid); UB=$(cat /proc/sys/kernel/random/uuid)
LA=$(cat /proc/sys/kernel/random/uuid); LB=$(cat /proc/sys/kernel/random/uuid); LF=e80bd134-e7a0-4b86-8022-2180dfba2d6b; LI=$(cat /proc/sys/kernel/random/uuid)
q "insert into users(id) values ('$UA'),('$UB')" >/dev/null
q "insert into listings(id,address,user_id,slug) values ('$LA','2525 Demo St','$UA','a'),('$LB','2525 Demo St','$UB','b'),('$LF','1515 Demo St','$UA','f'),('$LI','9 Inactive','$UA','i')" >/dev/null
q "insert into staged_images(listing_id,user_id,created_at) values ('$LA','$UA',now()-interval '40 days')" >/dev/null
before(){ q "select (select count(*) from listings)||'/'||(select count(*) from staged_images)||'/'||(select count(*) from media_assets)||'/'||(select count(*) from credit_ledger)||'/'||(select count(*) from registry_activation)||'/'||(select count(*) from registry_frozen)"; }
B=$(before)
$Q -f "$M/20261223_ux001_phase2_smart_correct.sql" >/dev/null 2>/tmp/ux.err || { echo "FAIL migration"; cat /tmp/ux.err; exit 1; }
$Q -f "$M/20261223_ux001_phase2_smart_correct.sql" >/dev/null 2>/tmp/ux.err || { echo "FAIL migration not re-runnable"; cat /tmp/ux.err; exit 1; }
echo "# migration"; ok "existing row counts unchanged" "$B" "$(before)"
ok "no existing staged row gained a source" 0 "$(q "select count(*) from staged_images where source_asset_id is not null")"
ok "RLS on new table" t "$(q "select relrowsecurity from pg_class where relname='smart_correct_runs'")"
ok "browser roles cannot run any new function" 0 "$(q "select count(*) from pg_proc p where pronamespace='public'::regnamespace and proname in ('ux_listing_gate','sc_expire','sc_quote','sc_runs_create','sc_run_get','sc_run_complete','sc_run_decide','listing_asset_relabel','listing_asset_attach_original','staged_register_source','ux_listing_library','ux_gallery') and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))")"
ok "browser roles cannot read the runs table" "f f" "$(q "select has_table_privilege('anon','smart_correct_runs','select')||' '||has_table_privilege('authenticated','smart_correct_runs','select')" | sed 's/false/f/g;s/true/t/g')"
q "select listing_registry_activate('$LA'); select listing_registry_activate('$LB')" >/dev/null

photo(){ # user listing n [kind] -> asset id
  local sha=$(printf '%s-%s-%s' "$1" "$2" "$3" | sha256sum | cut -c1-64)
  q "select listing_asset_save('$1','$2','private-inventory/$1/$sha.jpg','$sha','${4:-source_original}','Kitchen','p$3.jpg',4000,3000,1000)->>'asset_id'"; }
declare -a P; for i in $(seq 1 14); do P[$i]=$(photo $UA $LA $i); done; PB=$(photo $UB $LB 1)
arr(){ local IFS=,; echo "{$*}"; }
create(){ q "select sc_runs_create('${U:-$UA}','${L:-$LA}','$(arr "$@")'::uuid[],'${KEY:-key-$RANDOM$RANDOM}',${CAN:-true},${OPEN:-0})"; }
runid(){ echo "$1" | j "d['runs'][${2:-0}]['runId']"; }
newsha(){ cat /proc/sys/kernel/random/uuid | sha256sum | cut -c1-64; }
complete(){ # run [sha] [ok] [report]
  q "select sc_run_complete('$1',${3:-true},null,'${2:-$(newsha)}',500,4000,3000,'${4:-{\}}'::jsonb,true,true,false,${CAN:-true},0)"; }
bal(){ q "select balance_after from credit_ledger where user_id='$UA' order by created_at desc,id desc limit 1"; }
tot(){ q "select total_corrections||' '||credits_charged from smart_correct_usage where user_id='$UA'"; }
rows(){ q "select count(*) from credit_ledger where user_id='$UA' and type='usage'"; }
q "insert into credit_ledger(user_id,type,amount,balance_after) values ('$UA','bonus',3,3),('$UB','bonus',3,3)" >/dev/null

echo "# ownership, isolation and eligibility"
ok "another account's listing" NOT_OWNER "$(U=$UB create ${P[1]} | j "d['error']")"
ok "another account's photo in my listing" NOT_ELIGIBLE "$(create $PB | j "d['error']")"
ok "frozen listing" FROZEN "$(L=$LF create ${P[1]} | j "d['error']")"
ok "inactive listing" REGISTRY_NOT_ACTIVE "$(L=$LI create ${P[1]} | j "d['error']")"
ok "one bad photo refuses the whole batch" NOT_ELIGIBLE "$(create ${P[1]} $PB | j "d['error']")"; ok "nothing created" 0 "$(q "select count(*) from smart_correct_runs")"

echo "# entitlement checked before a run is accepted"
ok "14 more photos would owe 4 with balance 3" NO_CREDITS "$(q "insert into smart_correct_usage(user_id,total_corrections,credits_charged) values ('$UA',11,1)" >/dev/null; create ${P[@]} | j "d['error']")"
q "delete from smart_correct_usage" >/dev/null
ok "no access and an Image would be due" NO_SUB "$(CAN=false create ${P[1]} ${P[2]} ${P[3]} ${P[4]} ${P[5]} | j "d['error']")"
ok "nothing created" 0 "$(q "select count(*) from smart_correct_runs")"

echo "# counted exactly once"
R=$(KEY=batch-aaaaaaaa create ${P[1]}); ID=$(runid "$R"); ok "dispatched once" True "$(echo "$R" | j "d['runs'][0]['dispatch']")"
R2=$(KEY=batch-aaaaaaaa create ${P[1]}); ok "same request again: same run" $ID "$(runid "$R2")"; ok "not dispatched again" False "$(echo "$R2" | j "d['runs'][0]['dispatch']")"
for i in 1 2 3 4 5 6; do create ${P[2]} >/dev/null & done; wait; ok "six simultaneous clicks make one run" 1 "$(q "select count(*) from smart_correct_runs where source_asset_id='${P[2]}'")"
SHA1=$(newsha); for i in 1 2 3 4 5 6 7 8; do complete $ID $SHA1 >/dev/null & done; wait
ok "eight simultaneous reports count once" "1 0" "$(tot)"
ok "replayed report changes nothing" True "$(complete $ID $SHA1 | j "d['duplicate']")"; ok "still once" "1 0" "$(tot)"
ok "a later failure report cannot undo it" ready "$(complete $ID $SHA1 false >/dev/null; q "select state from smart_correct_runs where id='$ID'")"
ID2=$(q "select id from smart_correct_runs where source_asset_id='${P[2]}'"); complete $ID2 "" false >/dev/null
ok "failed run not counted" "1 0" "$(tot)"
ok "a success report after failure is refused" RUN_CLOSED "$(complete $ID2 | j "d['error']")"

echo "# five corrections = one Image"
for i in 3 4 5; do complete $(runid "$(create ${P[$i]})") >/dev/null; done; ok "4 counted, nothing charged" "4 0" "$(tot)"; ok "balance" 3 "$(bal)"
FIVE=$(runid "$(create ${P[6]})"); for i in 1 2 3 4 5 6; do complete $FIVE >/dev/null & done; wait
ok "fifth charges one Image" "5 1" "$(tot)"; ok "balance" 2 "$(bal)"; ok "one ledger row" 1 "$(rows)"; ok "reason" smart_correct_batch "$(q "select reason from credit_ledger where type='usage'")"
R=$(create ${P[7]} ${P[8]} ${P[9]} ${P[10]} ${P[11]}); for k in 0 1 2 3 4; do complete $(runid "$R" $k) >/dev/null & done; wait
ok "five finishing at once charge exactly one more" "10 2" "$(tot)"; ok "balance" 1 "$(bal)"
UNCH=$(runid "$(create ${P[12]})"); SS=$(q "select content_sha256 from media_assets where id='${P[12]}'"); complete $UNCH $SS true '{"modulesApplied":["needs_manual_review"]}' >/dev/null
ok "unchanged result is counted as before" "11 2" "$(tot)"; ok "marked unchanged" t "$(q "select unchanged from smart_correct_runs where id='$UNCH'")"

echo "# balance spent elsewhere between start and finish"
q "insert into credit_ledger(user_id,type,amount,balance_after) values ('$UA','usage',-1,0)" >/dev/null
q "update smart_correct_usage set total_corrections=13, updated_at=now()-interval '1 hour'" >/dev/null
q "insert into credit_ledger(user_id,type,amount,balance_after) values ('$UA','bonus',1,1)" >/dev/null
LAST=$(runid "$(create ${P[13]} ${P[14]})"); q "insert into credit_ledger(user_id,type,amount,balance_after) values ('$UA','usage',-1,0)" >/dev/null
q "update smart_correct_usage set total_corrections=14" >/dev/null
ok "result still saved" ready "$(complete $LAST | j "d['state']")"; ok "no overdraft; Image stays owed" "15 2" "$(tot)"; ok "balance not negative" 0 "$(bal)"
q "update smart_correct_usage set updated_at=now()-interval '1 hour'; insert into credit_ledger(user_id,type,amount,balance_after) values ('$UA','bonus',5,5)" >/dev/null
complete $(q "select id from smart_correct_runs where source_asset_id in ('${P[13]}','${P[14]}') and state='running'") >/dev/null
ok "carried Image collected on a later quiet correction, once" "16 3" "$(tot)"; ok "balance" 4 "$(bal)"

echo "# older browser batch in flight: never charged twice"
q "update smart_correct_usage set total_corrections=19, credits_charged=2, updated_at=now()" >/dev/null   # legacy counted, its debit not recorded yet
X=$(runid "$(create ${P[2]})"); complete $X >/dev/null
ok "new correction charges only the Image it earned (the 20th)" "20 3" "$(tot)"

echo "# review and approval"
ok "another account cannot decide" NOT_OWNER "$(q "select sc_run_decide('$UB','$ID','approve')->>'error'")"
ok "draft is not in the photo library" 14 "$(q "select jsonb_array_length(listing_assets_for('$UA','$LA')->'assets')")"
ok "keep original" kept_original "$(q "select sc_run_decide('$UA','$ID','keep_original')->>'state'")"
ok "can approve later" approved "$(q "select sc_run_decide('$UA','$ID','approve')->>'state'")"
A1=$(q "select result_asset_id from smart_correct_runs where id='$ID'")
ok "approve again: same version" $A1 "$(q "select sc_run_decide('$UA','$ID','approve')->>'assetId'")"
ok "version is Camera Ready, private, exact lineage, parent = upload" "camera_ready|private|exact|${P[1]}|smart_correct|none" "$(q "select asset_kind,access,lineage_status,parent_asset_id,provider,treatment from media_assets where id='$A1'")"
ok "upload kept unchanged" "source_original" "$(q "select asset_kind from media_assets where id='${P[1]}'")"
ok "approval charges nothing" "20 3" "$(tot)"
ok "approving an unchanged result reuses the upload" "${P[12]}" "$(q "select sc_run_decide('$UA','$UNCH','approve')->>'assetId'")"
ok "failed run cannot be approved" NOT_REVIEWABLE "$(q "select sc_run_decide('$UA','$ID2','approve')->>'error'")"
ok "hero may use the approved version" True "$(q "insert into staged_images(listing_id,user_id,is_hero_shot) values ('$LA','$UA',true) returning id" > /tmp/h; q "select hero_register_source('$UA','$(cat /tmp/h)','$A1')" | j "d['ok']")"

echo "# labels, floor plans, staging lineage, reads"
ASSOC=$(q "select id from listing_assets where listing_id='$LA' and asset_id='${P[3]}'")
ok "another account cannot relabel" NOT_OWNER "$(q "select listing_asset_relabel('$UB','$LA','$ASSOC','x','Interior')->>'error'")"
ok "floor plan" True "$(q "select listing_asset_relabel('$UA','$LA','$ASSOC','Main level','Floor Plan')" | j "d['ok']")"
ok "floor plan can never be corrected" NOT_ELIGIBLE "$(create ${P[3]} | j "d['error']")"
S=$(q "insert into staged_images(listing_id,user_id) values ('$LA','$UA') returning id")
ok "floor plan cannot be a staging source" SOURCE_NOT_IN_LISTING "$(q "select staged_register_source('$UA','$S','${P[3]}')->>'error'")"
ok "another account's photo cannot be a source" SOURCE_NOT_IN_LISTING "$(q "select staged_register_source('$UA','$S','$PB')->>'error'")"
ok "picked photo recorded" True "$(q "select staged_register_source('$UA','$S','$A1')" | j "d['ok']")"
ok "cannot be re-pointed" SOURCE_CONFLICT "$(q "select staged_register_source('$UA','$S','${P[4]}')->>'error'")"
OLD=$(q "select id from staged_images where created_at < now()-interval '30 days'")
ok "old images are never attributed" NOT_APPLICABLE "$(q "select staged_register_source('$UA','$OLD','$A1')->>'error'")"
ok "library of another account" NOT_OWNER "$(q "select ux_listing_library('$UB','$LA')->>'error'")"
ok "gallery shows only my photos" 0 "$(q "select count(*) from jsonb_array_elements(ux_gallery('$UB')->'assets') x where x->>'listing_id'='$LA'")"
ok "key outside my folder refused" BAD_KEY "$(q "select listing_asset_attach_original('$UA','${P[1]}','private-inventory/$UB/x.heic')->>'error'")"

echo "# timeouts and recovery"
T1=$(runid "$(create ${P[4]} )"); q "update smart_correct_runs set expires_at=now()-interval '1 second' where id='$T1'" >/dev/null
BEFORE=$(tot); ok "late report refused" RUN_CLOSED "$(complete $T1 | j "d['error']")"; ok "not counted" "$BEFORE" "$(tot)"
ok "photo can be run again" True "$(create ${P[4]} | j "d['runs'][0]['dispatch']")"

echo "# rollback"
$Q -f "$M/../rollback/20261223_ux001_phase2_smart_correct_rollback.sql" >/dev/null 2>/tmp/ux.err || { echo "FAIL rollback"; cat /tmp/ux.err; }
ok "functions removed" 0 "$(q "select count(*) from pg_proc where proname like 'sc\_%' or proname like 'ux\_%'")"
ok "records kept" t "$(q "select count(*)>0 from smart_correct_runs")"
$Q -f "$M/20261223_ux001_phase2_smart_correct.sql" >/dev/null 2>&1; ok "re-applies after rollback" t "$(q "select to_regprocedure('sc_quote(uuid,integer)') is not null")"
psql -q -d postgres -c "drop database $DB" >/dev/null
echo "$((N-FAILS))/$N passed"; [ $FAILS = 0 ]

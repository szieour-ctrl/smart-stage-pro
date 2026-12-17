#!/usr/bin/env bash
# Runs the Hero order scenarios against a REAL Postgres (never production). Usage: PGHOST=/tmp/pg PGPORT=54329 PGUSER=pguser bash tests/sql/hero_orders_scenarios.sh
set -u
DB=hero_scn_$$
psql -q -d postgres -c "create database $DB" >/dev/null
Q="psql -q -t -A -d $DB -v ON_ERROR_STOP=1"
$Q >/dev/null <<'S'
create extension if not exists pgcrypto;
create table users(id uuid primary key, team_id uuid);
create table credit_ledger(id bigserial primary key, user_id uuid, team_id uuid, type text, amount int, balance_after int, staged_image_id text, stripe_payment_id text, description text, created_at timestamptz default now(), reason text);
S
$Q -f "$(dirname "$0")/../../supabase/migrations/20261217_hero_orders.sql" >/dev/null || { echo "FAIL migration"; exit 1; }
FAILS=0
ok(){ if [ "$2" = "$3" ]; then echo "PASS $1 (= $3)"; else echo "FAIL $1: expected $2 got $3"; FAILS=$((FAILS+1)); fi; }
newuser(){ U=$(cat /proc/sys/kernel/random/uuid); $Q -c "insert into users values ('$U',null); insert into credit_ledger(user_id,type,amount,balance_after,reason) values ('$U','grant',$1,$1,'grant')" >/dev/null; }
bal(){ $Q -c "select hero_balance('$U')"; }
res(){ $Q -c "select hero_reserve_order('$U','$1','draft','$2')"; }
crops(){ python3 - "$@" <<'P'
import sys,json
print(json.dumps([{"cropKey":"c%s"%i,"cropVersion":"v1"} for i in range(int(sys.argv[1]))]))
P
}
cid(){ echo "$1" | python3 -c "import sys,json;print(json.load(sys.stdin)['crops'][$2]['cropId'])"; }
job(){ # crop style attempt outcome(done|failed|none)
  $Q -c "select hero_authorize_job('$U','$1','$2',$3)->>'ok'" >/dev/null
  if [ "$4" != none ]; then $Q -c "update hero_order_jobs set job_id='j-$1-$2-$3' where crop_id='$1' and style='$2' and attempt=$3" >/dev/null; $Q -c "select hero_job_mark('j-$1-$2-$3','$4',null)" >/dev/null; fi; }
settle(){ $Q -c "select hero_settle_crop('$U','$1',${2:-1},360)->>'state'"; }
ledger_rows(){ $Q -c "select count(*) from credit_ledger where user_id='$U' and reason like 'hero_%'"; }

echo "# 1 insufficient funds"; newuser 1
R=$($Q -c "select hero_reserve_order('$U','k','draft','$(crops 2)')")
ok "two crops with 1 credit is refused" NO_CREDITS "$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['code'])")"; ok "balance untouched" 1 "$(bal)"; ok "no ledger rows" 0 "$(ledger_rows)"

echo "# 2 fifth selection and duplicate crops"; newuser 20
R=$($Q -c "select hero_reserve_order('$U','k5','draft','$(crops 5)')"); ok "five crops refused by the server" HERO_BATCH_LIMIT "$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['code'])")"
R=$($Q -c "select hero_reserve_order('$U','kd','draft','[{\"cropKey\":\"a\",\"cropVersion\":\"v\"},{\"cropKey\":\"a\",\"cropVersion\":\"v\"}]')"); ok "duplicate crops refused" HERO_BATCH_LIMIT "$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['code'])")"
R=$($Q -c "select hero_reserve_order('$U','kv','draft','[{\"cropKey\":\"a\",\"cropVersion\":\"\"}]')"); ok "missing crop version refused (stale client)" HERO_STALE "$(echo "$R" | python3 -c "import sys,json;print(json.load(sys.stdin)['code'])")"; ok "balance untouched" 20 "$(bal)"

echo "# 3 simultaneous duplicate requests"; newuser 20
for i in 1 2 3 4 5 6; do $Q -c "select hero_reserve_order('$U','same','draft','$(crops 3)')" >/dev/null & done; wait
ok "six identical simultaneous requests charge once (3 crops)" 17 "$(bal)"; ok "one order" 1 "$($Q -c "select count(*) from hero_orders where user_id='$U'")"; ok "three reserve rows" 3 "$(ledger_rows)"
for i in 1 2 3 4 5 6; do $Q -c "select hero_reserve_order('$U','diff$i','draft','$(crops 4)')" >/dev/null & done; wait
ok "six different simultaneous orders of 4 against 17 credits never overdraw" 1 "$(bal)"; ok "four orders succeeded" 5 "$($Q -c "select count(*) from hero_orders where user_id='$U'")"

echo "# 4 four crops deliver 3, 2, 3, 0 (the brief's example)"; newuser 10
R=$(res o4 "$(crops 4)"); ok "four credits reserved" 6 "$(bal)"
deliver(){ C=$(cid "$R" $1); shift; n=$1; shift; i=0; for s in standard editorial_dof fixture_macro; do i=$((i+1)); if [ $i -le $n ]; then job $C $s 1 done; else job $C $s 1 failed; job $C $s 2 failed; fi; done; }
deliver 0 3; deliver 1 2; deliver 2 3; deliver 3 0
ok "crop 1 (3 drafts) charged" charged "$(settle "$(cid "$R" 0)")"; ok "crop 2 (2 drafts) charged" charged "$(settle "$(cid "$R" 1)")"; ok "crop 3 (3 drafts) charged" charged "$(settle "$(cid "$R" 2)")"; ok "crop 4 (0 drafts) released" released "$(settle "$(cid "$R" 3)")"
ok "three credits in total, fourth restored" 7 "$(bal)"
ok "settling again changes nothing" 7 "$(bal)$(settle "$(cid "$R" 3)" >/dev/null)"; ok "one release row" 1 "$($Q -c "select count(*) from credit_ledger where user_id='$U' and reason='hero_crop_release'")"

echo "# 5 retry rules and render count"; newuser 5
R=$(res o5 "$(crops 1)"); C=$(cid "$R" 0)
job $C standard 1 done; job $C editorial_dof 1 done; job $C fixture_macro 1 failed
ok "Macro retry is authorised once" true "$($Q -c "select hero_authorize_job('$U','$C','fixture_macro',2)->>'ok'")"
ok "a second recovery is refused" false "$($Q -c "select hero_authorize_job('$U','$C','standard',2)->>'ok'")"
ok "attempt 1 cannot be repeated" false "$($Q -c "select hero_authorize_job('$U','$C','standard',1)->>'ok'")"
ok "jobs authorised for the crop (3 + 1 recovery)" 4 "$($Q -c "select count(*) from hero_order_jobs where crop_id='$C'")"
ok "settling while a retry is in flight waits" pending "$(settle $C 1)"; ok "no charge decision yet" 4 "$(bal)"
$Q -c "update hero_order_jobs set job_id='j-r' where crop_id='$C' and attempt=2; select hero_job_mark('j-r','done',null)" >/dev/null
ok "two or three drafts: charged" charged "$(settle $C 1)"; ok "one credit used" 4 "$(bal)"

echo "# 6 late result after a release is never billed"; newuser 5
R=$(res o6 "$(crops 1)"); C=$(cid "$R" 0); job $C standard 1 none; job $C editorial_dof 1 failed; job $C fixture_macro 1 failed
$Q -c "update hero_order_jobs set job_id='slow', started_at=now()-interval '10 minutes' where crop_id='$C' and style='standard'" >/dev/null
ok "past the deadline the silent job counts as failed and the credit returns" released "$(settle $C 1)"; ok "balance restored" 5 "$(bal)"
ok "the late result is marked late" late "$($Q -c "select hero_job_mark('slow','done',null)")"
ok "late result does not recharge" 5 "$(bal)"; ok "and a settle after it still releases once" 1 "$($Q -c "select count(*) from credit_ledger where user_id='$U' and reason='hero_crop_release'")"
ok "no new job may start on a settled crop" HERO_CROP_CLOSED "$($Q -c "select hero_authorize_job('$U','$C','standard',2)->>'code'")"

echo "# 7 charged first, a straggler then arrives: no refund"; newuser 5
R=$(res o7 "$(crops 1)"); C=$(cid "$R" 0); job $C standard 1 done; job $C editorial_dof 1 done; job $C fixture_macro 1 none
$Q -c "update hero_order_jobs set job_id='st' where crop_id='$C' and style='fixture_macro'" >/dev/null
ok "still running: pending" pending "$(settle $C 1)"; $Q -c "select hero_job_mark('st','failed','x')" >/dev/null
ok "charged after the last job ends" charged "$(settle $C 1)"; ok "charge stands" 4 "$(bal)"

echo "# 8 one draft delivered and the one-draft threshold"; newuser 5
R=$(res o8 "$(crops 2)"); for k in 0 1; do C=$(cid "$R" $k); job $C standard 1 done; job $C editorial_dof 1 failed; job $C editorial_dof 2 failed; job $C fixture_macro 1 failed; done
ok "threshold 1 charges a crop with one draft" charged "$(settle "$(cid "$R" 0)" 1)"; ok "threshold 2 releases a crop with one draft" released "$(settle "$(cid "$R" 1)" 2)"; ok "net one credit" 4 "$(bal)"

echo "# 9 finals: failed upscale, retry, repeat, download"; newuser 5
ok "first purchase charges" true "$($Q -c "select hero_final_begin('$U','d1')->>'charged'")"; ok "one credit" 4 "$(bal)"
ok "double click does not charge" false "$($Q -c "select hero_final_begin('$U','d1')->>'charged'")"; ok "still 4" 4 "$(bal)"
ok "failed upscale restores the credit" true "$($Q -c "select hero_final_fail('$U','d1')->>'refunded'")"; ok "balance restored" 5 "$(bal)"
ok "a second failure report refunds nothing more" false "$($Q -c "select hero_final_fail('$U','d1')->>'refunded'")"
ok "retry charges once" true "$($Q -c "select hero_final_begin('$U','d1')->>'charged'")"; $Q -c "select hero_final_done('$U','d1')" >/dev/null
ok "success: one net charge" 4 "$(bal)"
ok "after delivery a late failure cannot refund" false "$($Q -c "select hero_final_fail('$U','d1')->>'refunded'")"
ok "repeat request after delivery is free" false "$($Q -c "select hero_final_begin('$U','d1')->>'charged'")"
for i in 1 2 3 4 5 6; do $Q -c "select hero_final_begin('$U','d2')" >/dev/null & done; wait; ok "six simultaneous final requests for one draft: one charge" 3 "$(bal)"
ok "another draft is purchasable separately" true "$($Q -c "select hero_final_begin('$U','d3')->>'charged'")"; ok "balance" 2 "$(bal)"

echo "# 10 ledger audit"; newuser 6
R=$(res o10 "$(crops 3)"); for k in 0 1 2; do C=$(cid "$R" $k); job $C standard 1 done; settle $C 1 >/dev/null; done
ok "no duplicate descriptions anywhere" 0 "$($Q -c "select count(*) from (select user_id, description from credit_ledger where description like 'hero:%' group by 1,2 having count(*)>1) x")"
ok "ledger sum equals balance" "$(bal)" "$($Q -c "select sum(amount) from credit_ledger where user_id='$U'")"
psql -q -d postgres -c "drop database $DB" >/dev/null
echo; [ $FAILS -eq 0 ] && echo "ALL SCENARIOS PASSED" || echo "$FAILS FAILED"; exit $FAILS

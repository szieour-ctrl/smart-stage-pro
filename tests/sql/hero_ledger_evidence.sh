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
newuser 10
R=$(res ev "$(crops 4)"); C0=$(cid "$R" 0); C1=$(cid "$R" 1); C2=$(cid "$R" 2); C3=$(cid "$R" 3)
for s in standard editorial_dof fixture_macro; do job $C0 $s 1 done; job $C2 $s 1 done; done
job $C1 standard 1 done; job $C1 editorial_dof 1 done; job $C1 fixture_macro 1 failed; job $C1 fixture_macro 2 failed
for s in standard editorial_dof fixture_macro; do job $C3 $s 1 failed; job $C3 $s 2 failed; done
for c in $C0 $C1 $C2 $C3; do echo "settle $c -> $(settle $c 1)"; done
echo "--- final: upscale fails, then succeeds (one net charge)"
$Q -c "select hero_final_begin('$U','d1')" >/dev/null; $Q -c "select hero_final_fail('$U','d1')" >/dev/null; $Q -c "select hero_final_begin('$U','d1')" >/dev/null; $Q -c "select hero_final_done('$U','d1')" >/dev/null
echo "--- repeat download/purchase of the same final is free"; $Q -c "select hero_final_begin('$U','d1')" >/dev/null
echo "balance: $(bal)"
psql -q -d $DB -c "select id, type, amount, balance_after, description from credit_ledger where user_id='$U' order by id"
psql -q -d postgres -c "drop database $DB" >/dev/null

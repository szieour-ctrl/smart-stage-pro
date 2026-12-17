#!/usr/bin/env bash
# Billing evidence for the two-style rule, against a REAL local Postgres (never production).
#   PGHOST=/tmp/pg PGPORT=54329 PGUSER=pguser bash tests/sql/hero_ledger_evidence.sh
set -u
DB=hero_evd_$$
psql -q -d postgres -c "create database $DB" >/dev/null
Q="psql -q -t -A -d $DB -v ON_ERROR_STOP=1"
$Q >/dev/null <<'S'
create extension if not exists pgcrypto;
create table users(id uuid primary key, team_id uuid);
create table credit_ledger(id bigserial primary key, user_id uuid, team_id uuid, type text, amount int, balance_after int, staged_image_id text, stripe_payment_id text, description text, created_at timestamptz default now(), reason text);
S
$Q -f "$(dirname "$0")/../../supabase/migrations/20261217_hero_orders.sql" >/dev/null || { echo "FAIL migration"; exit 1; }
U=$(cat /proc/sys/kernel/random/uuid); $Q -c "insert into users values ('$U',null); insert into credit_ledger(user_id,type,amount,balance_after,reason) values ('$U','grant',10,10,'grant')" >/dev/null
js(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)"; }
job(){ $Q -c "select hero_authorize_job('$U','$1','$2',$3)->>'ok'" >/dev/null; $Q -c "update hero_order_jobs set job_id='j-$1-$2-$3' where crop_id='$1' and style='$2' and attempt=$3" >/dev/null
  if [ "$4" = done ]; then $Q -c "select hero_job_mark('j-$1-$2-$3','done',null,'hero-drafts/$U/$1/$2.jpg')" >/dev/null; else $Q -c "select hero_job_mark('j-$1-$2-$3','failed','service_unavailable')" >/dev/null; fi; }
CR='[{"cropKey":"c0","cropVersion":"v1"},{"cropKey":"c1","cropVersion":"v1"},{"cropKey":"c2","cropVersion":"v1"},{"cropKey":"c3","cropVersion":"v1"}]'
R=$($Q -c "select hero_reserve_order('$U','evidence-order-1','draft','$CR')"); id(){ echo "$R" | js "d['crops'][$1]['cropId']"; }
C3=$(id 0); C2=$(id 1); C1=$(id 2); C0=$(id 3)
echo "=== 1. Four compositions reserved: 4 credits held"; echo "balance after reserve: $($Q -c "select hero_balance('$U')")"
job $C3 standard 1 done; job $C3 editorial_dof 1 done; job $C3 fixture_macro 1 done
job $C2 standard 1 done; job $C2 editorial_dof 1 done; job $C2 fixture_macro 1 failed; job $C2 fixture_macro 2 failed
job $C1 standard 1 done; job $C1 editorial_dof 1 failed; job $C1 editorial_dof 2 failed; job $C1 fixture_macro 1 failed; job $C1 fixture_macro 2 failed
for s in standard editorial_dof fixture_macro; do job $C0 $s 1 failed; job $C0 $s 2 failed; done
echo; echo "=== 2. Settlement (minimum charge threshold = 2 distinct delivered styles)"
printf "%-26s %-10s %-10s %s\n" "case" "delivered" "state" "credit"
for pair in "3 drafts:$C3" "2 drafts:$C2" "1 draft:$C1" "0 drafts:$C0"; do
  n=${pair%%:*}; c=${pair##*:}; S=$($Q -c "select hero_settle_crop('$U','$c',2,360)")
  printf "%-26s %-10s %-10s %s\n" "$n" "$(echo "$S" | js "d['delivered']")" "$(echo "$S" | js "d['state']")" "$([ "$(echo "$S" | js "d['state']")" = charged ] && echo 'charged 1' || echo 'restored (net 0)')"; done
echo "balance after settle: $($Q -c "select hero_balance('$U')")  (10 - 2 charged = 8)"
echo; echo "=== 3. The single draft from the 1-draft crop stays purchasable (its credit was restored)"
$Q -c "select hero_final_begin('$U','$C1:standard')->>'charged'" | sed 's/^/final charged: /'
echo; echo "=== 4. A failed upscale restores its credit; the retry is one net charge; a repeat is free"
$Q -c "select hero_final_begin('$U','$C3:standard')->>'charged'" | sed 's/^/begin: charged=/'
$Q -c "select hero_final_report('$U','$C3:standard',false)->>'refunded'" | sed 's/^/upscale failed, server reports: refunded=/'
$Q -c "select hero_final_begin('$U','$C3:standard')->>'charged'" | sed 's/^/retry: charged=/'
$Q -c "select hero_final_report('$U','$C3:standard',true,'hero-finals/$U/$C3-standard-clean.jpg')->>'accepted'" | sed 's/^/upscale succeeded (clean photo saved first), server reports: accepted=/'
$Q -c "select hero_final_begin('$U','$C3:standard')->>'charged'" | sed 's/^/repeat purchase or download: charged=/'
echo; echo "=== 4b. Final delivery: nothing stays charged and inaccessible"
echo "-- (i) the browser closes right after delivery: the saved clean photo is recoverable, no second charge"
echo "$($Q -c "select hero_recover('$U')" | js "[f['finalCleanKey'] for c in (d['crops'] if isinstance(d,dict) else d) for f in c['finals'] if f['draftId']=='$C3:standard'][0] or 'none'")" | sed 's/^/recovery offers the saved clean photo: /'
$Q -c "select hero_final_begin('$U','$C3:standard')->>'charged'" | sed 's/^/reopen and finish: charged=/'
echo "-- (ii) storage fails before delivery is reported: the server treats it as a failed delivery and refunds"
$Q -c "select hero_final_begin('$U','$C2:standard')->>'charged'" | sed 's/^/begin: charged=/'
$Q -c "select hero_final_report('$U','$C2:standard',true)->>'refunded'" | sed 's/^/report success with no saved photo: refunded=/'
echo "-- (iii) a delivered final whose saved photo has vanished is found by the sweep and refunded"
$Q -c "select hero_final_begin('$U','$C2:editorial_dof')->>'charged'" | sed 's/^/begin: charged=/'
$Q -c "select hero_final_report('$U','$C2:editorial_dof',true,'hero-finals/$U/gone-clean.jpg')->>'accepted'" | sed 's/^/delivered: accepted=/'
$Q -c "update hero_finals set updated_at = now() - interval '2 hours' where draft_id='$C2:editorial_dof'" >/dev/null 2>&1
$Q -c "select jsonb_array_length(hero_finals_unstored(3600,50))" | sed 's/^/unstored finals older than the grace period: /'
$Q -c "select hero_final_unavailable('$U','$C2:editorial_dof')->>'refunded'" | sed 's/^/storage object missing -> refunded=/'
echo; echo "=== 5. Abandoned reservations settle with nobody signed in (scheduled reconciliation)"
R2=$($Q -c "select hero_reserve_order('$U','evidence-order-2','draft','[{\"cropKey\":\"a\",\"cropVersion\":\"v\"},{\"cropKey\":\"b\",\"cropVersion\":\"v\"},{\"cropKey\":\"c\",\"cropVersion\":\"v\"}]')")
A=$(echo "$R2" | js "d['crops'][0]['cropId']"); B=$(echo "$R2" | js "d['crops'][1]['cropId']")
job $A standard 1 done; job $A editorial_dof 1 done     # two styles delivered, browser closed before settling
job $B standard 1 done                                  # one style delivered, browser closed
echo "balance with three abandoned credits held: $($Q -c "select hero_balance('$U')")"
$Q -c "update hero_order_crops set created_at = now() - interval '30 minutes' where state='reserved'" >/dev/null
$Q -c "update hero_order_jobs set status='failed', cause='timeout' where status='started'" >/dev/null
echo "hero_reconcile -> $($Q -c "select hero_reconcile(2,360,1200,600)")"
echo "balance after reconcile: $($Q -c "select hero_balance('$U')")"
echo; echo "=== 6. Ledger (every credit movement)"
psql -q -d $DB -c "select id, reason, amount, balance_after from credit_ledger where user_id='$U' order by id"
echo "ledger check: sum of all rows = $($Q -c "select coalesce(sum(amount),0) from credit_ledger where user_id='$U'")  ==  balance $($Q -c "select hero_balance('$U')")"
psql -q -d postgres -c "drop database $DB" >/dev/null

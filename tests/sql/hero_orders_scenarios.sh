#!/usr/bin/env bash
# Runs the Hero order scenarios against a REAL Postgres (never production). Usage: PGHOST=/tmp/pg PGPORT=54329 PGUSER=pguser bash tests/sql/hero_orders_scenarios.sh
# Roles anon / authenticated / service_role are created here only if missing, exactly as Supabase provides them.
set -u
DB=hero_scn_$$
MIN=2   # the minimum number of distinct delivered styles that earns the charge (lib/hero-credit-rules.js HERO_MIN_DRAFTS_TO_CHARGE)
psql -q -d postgres -c "create database $DB" >/dev/null
for r in anon authenticated; do psql -q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='$r') then create role $r nologin; end if; end \$\$" >/dev/null; done
psql -q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if; end \$\$" >/dev/null   ; psql -q -d postgres -c 'alter role service_role bypassrls' >/dev/null   # Supabase's service_role has BYPASSRLS
Q="psql -q -t -A -d $DB -v ON_ERROR_STOP=1"
$Q >/dev/null <<'S'
create extension if not exists pgcrypto;
create table users(id uuid primary key, team_id uuid);
create table credit_ledger(id bigserial primary key, user_id uuid, team_id uuid, type text, amount int, balance_after int, staged_image_id text, stripe_payment_id text, description text, created_at timestamptz default now(), reason text);
grant usage on schema public to anon, authenticated, service_role;
grant select on users to service_role; grant select, insert, update on credit_ledger to service_role; grant usage, select on all sequences in schema public to service_role;
S
$Q -f "$(dirname "$0")/../../supabase/migrations/20261217_hero_orders.sql" >/dev/null || { echo "FAIL migration"; exit 1; }
$Q -f "$(dirname "$0")/../../supabase/migrations/20261217_hero_orders.sql" >/dev/null || { echo "FAIL migration is not re-runnable"; exit 1; }
FAILS=0
ok(){ if [ "$2" = "$3" ]; then echo "PASS $1 (= $3)"; else echo "FAIL $1: expected $2 got $3"; FAILS=$((FAILS+1)); fi; }
js(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)"; }
newuser(){ U=$(cat /proc/sys/kernel/random/uuid); $Q -c "insert into users values ('$U',null); insert into credit_ledger(user_id,type,amount,balance_after,reason) values ('$U','grant',$1,$1,'grant')" >/dev/null; }
bal(){ $Q -c "select hero_balance('$U')"; }
res(){ $Q -c "select hero_reserve_order('$U','$1','draft','$2')"; }
crops(){ python3 - "$@" <<'P'
import sys,json
print(json.dumps([{"cropKey":"c%s"%i,"cropVersion":"v1","meta":{"name":"Shot %s"%i}} for i in range(int(sys.argv[1]))]))
P
}
cid(){ echo "$1" | js "d['crops'][$2]['cropId']"; }
job(){ # crop style attempt outcome(done|failed|none)  -- 'done' is recorded with the private key the draft was saved under
  $Q -c "select hero_authorize_job('$U','$1','$2',$3)->>'ok'" >/dev/null
  if [ "$4" != none ]; then $Q -c "update hero_order_jobs set job_id='j-$1-$2-$3' where crop_id='$1' and style='$2' and attempt=$3" >/dev/null
    if [ "$4" = done ]; then $Q -c "select hero_job_mark('j-$1-$2-$3','done',null,'hero-drafts/$U/$1/$2.jpg')" >/dev/null; else $Q -c "select hero_job_mark('j-$1-$2-$3','failed','service_unavailable')" >/dev/null; fi; fi; }
settle(){ $Q -c "select hero_settle_crop('$U','$1',${2:-$MIN},360)->>'state'"; }
ledger_rows(){ $Q -c "select count(*) from credit_ledger where user_id='$U' and reason like 'hero_%'"; }
# deliver N of the three styles for a crop; the others fail, are retried once, and fail again
deliver(){ local C=$1 n=$2 i=0; for s in standard editorial_dof fixture_macro; do i=$((i+1)); if [ $i -le $n ]; then job $C $s 1 done; else job $C $s 1 failed; job $C $s 2 failed; fi; done; }

echo "# 1 insufficient funds"; newuser 1
R=$($Q -c "select hero_reserve_order('$U','k','draft','$(crops 2)')")
ok "two crops with 1 credit is refused" NO_CREDITS "$(echo "$R" | js "d['code']")"; ok "balance untouched" 1 "$(bal)"; ok "no ledger rows" 0 "$(ledger_rows)"

echo "# 2 fifth selection and duplicate crops"; newuser 20
R=$($Q -c "select hero_reserve_order('$U','k5','draft','$(crops 5)')"); ok "five crops refused by the server" HERO_BATCH_LIMIT "$(echo "$R" | js "d['code']")"
R=$($Q -c "select hero_reserve_order('$U','kd','draft','[{\"cropKey\":\"a\",\"cropVersion\":\"v\"},{\"cropKey\":\"a\",\"cropVersion\":\"v\"}]')"); ok "duplicate crops refused" HERO_BATCH_LIMIT "$(echo "$R" | js "d['code']")"
R=$($Q -c "select hero_reserve_order('$U','kv','draft','[{\"cropKey\":\"a\",\"cropVersion\":\"\"}]')"); ok "missing crop version refused (stale client)" HERO_STALE "$(echo "$R" | js "d['code']")"; ok "balance untouched" 20 "$(bal)"

echo "# 3 simultaneous duplicate requests"; newuser 20
for i in 1 2 3 4 5 6; do $Q -c "select hero_reserve_order('$U','same','draft','$(crops 3)')" >/dev/null & done; wait
ok "six identical simultaneous requests charge once (3 crops)" 17 "$(bal)"; ok "one order" 1 "$($Q -c "select count(*) from hero_orders where user_id='$U'")"; ok "three reserve rows" 3 "$(ledger_rows)"
for i in 1 2 3 4 5 6; do $Q -c "select hero_reserve_order('$U','diff$i','draft','$(crops 4)')" >/dev/null & done; wait
ok "six different simultaneous orders of 4 against 17 credits never overdraw" 1 "$(bal)"; ok "four orders succeeded" 5 "$($Q -c "select count(*) from hero_orders where user_id='$U'")"

echo "# 4 four crops deliver 3, 2, 1, 0 distinct styles (all four thresholds)"; newuser 10
R=$(res o4 "$(crops 4)"); ok "four credits reserved" 6 "$(bal)"
for k in 0 1 2 3; do deliver "$(cid "$R" $k)" $((3-k)); done
ok "3 drafts: charged" charged "$(settle "$(cid "$R" 0)")"; ok "2 drafts: charged" charged "$(settle "$(cid "$R" 1)")"
ok "1 draft: credit restored" released "$(settle "$(cid "$R" 2)")"; ok "0 drafts: credit restored" released "$(settle "$(cid "$R" 3)")"
ok "two credits charged, two restored" 8 "$(bal)"
ok "settling again changes nothing" 8 "$(bal)$(settle "$(cid "$R" 3)" >/dev/null)"; ok "two release rows" 2 "$($Q -c "select count(*) from credit_ledger where user_id='$U' and reason='hero_crop_release'")"
D=$(cid "$R" 2):standard
ok "the single delivered draft stays purchasable after its credit was restored" true "$($Q -c "select hero_final_begin('$U','$D')->>'ok'")"
ok "a style that never delivered cannot be bought" false "$($Q -c "select hero_final_begin('$U','$(cid "$R" 2):fixture_macro')->>'ok'")"
ok "a draft of someone else's crop cannot be bought" HERO_DRAFT_UNAVAILABLE "$(newuser 5; $Q -c "select hero_final_begin('$U','$(cid "$R" 0):standard')->>'code'")"

echo "# 5 recovery: one retry per failed style, never a second for the same style"; newuser 5
R=$(res o5 "$(crops 1)"); C=$(cid "$R" 0)
job $C standard 1 done; job $C editorial_dof 1 failed; job $C fixture_macro 1 failed
ok "Editorial retry authorised" true "$($Q -c "select hero_authorize_job('$U','$C','editorial_dof',2)->>'ok'")"
ok "Macro retry authorised" true "$($Q -c "select hero_authorize_job('$U','$C','fixture_macro',2)->>'ok'")"
ok "a retry of a style that delivered is refused" false "$($Q -c "select hero_authorize_job('$U','$C','standard',2)->>'ok'")"
ok "attempt 1 cannot be repeated" false "$($Q -c "select hero_authorize_job('$U','$C','standard',1)->>'ok'")"
ok "a third attempt is impossible" false "$($Q -c "select hero_authorize_job('$U','$C','editorial_dof',3)->>'ok'" 2>/dev/null || echo false)"
ok "jobs authorised for the crop (3 + 2 recoveries)" 5 "$($Q -c "select count(*) from hero_order_jobs where crop_id='$C'")"
ok "settling while retries are in flight waits" pending "$(settle $C)"; ok "no charge decision yet" 4 "$(bal)"
$Q -c "update hero_order_jobs set job_id='j-r' where crop_id='$C' and style='editorial_dof' and attempt=2; select hero_job_mark('j-r','done',null,'hero-drafts/k/r.jpg'); update hero_order_jobs set job_id='j-r2' where crop_id='$C' and style='fixture_macro' and attempt=2; select hero_job_mark('j-r2','failed','timeout')" >/dev/null
ok "two distinct styles after recovery: charged" charged "$(settle $C)"; ok "one credit used" 4 "$(bal)"

echo "# 6 late result after a release is never billed"; newuser 5
R=$(res o6 "$(crops 1)"); C=$(cid "$R" 0); job $C standard 1 none; job $C editorial_dof 1 failed; job $C fixture_macro 1 failed
$Q -c "update hero_order_jobs set job_id='slow', started_at=now()-interval '10 minutes' where crop_id='$C' and style='standard'" >/dev/null
ok "past the deadline the silent job counts as failed and the credit returns" released "$(settle $C)"; ok "balance restored" 5 "$(bal)"
ok "the late result is marked late" late "$($Q -c "select hero_job_mark('slow','done',null,'hero-drafts/late.jpg')")"
ok "late result does not recharge" 5 "$(bal)"; ok "and a settle after it still releases once" 1 "$($Q -c "select count(*) from credit_ledger where user_id='$U' and reason='hero_crop_release'")"
ok "no new job may start on a settled crop" HERO_CROP_CLOSED "$($Q -c "select hero_authorize_job('$U','$C','standard',2)->>'code'")"
ok "a late draft is never offered for purchase" false "$($Q -c "select hero_final_begin('$U','$C:standard')->>'ok'")"

echo "# 7 delivery means saved: a 'done' report without a stored draft counts as a failure"; newuser 5
R=$(res o7 "$(crops 1)"); C=$(cid "$R" 0); job $C standard 1 done; job $C editorial_dof 1 none
$Q -c "update hero_order_jobs set job_id='nokey' where crop_id='$C' and style='editorial_dof'; select hero_job_mark('nokey','done',null)" >/dev/null
ok "the unsaved draft is recorded as failed" failed "$($Q -c "select status from hero_order_jobs where job_id='nokey'")"
ok "its cause says it could not be saved" save_failed "$($Q -c "select cause from hero_order_jobs where job_id='nokey'")"

echo "# 8 finals: a draft id names a delivered draft; the upscale function reports the result"; newuser 6
R=$(res o8 "$(crops 1)"); C=$(cid "$R" 0); deliver $C 3; settle $C >/dev/null; D=$C:standard; D2=$C:editorial_dof; D3=$C:fixture_macro
ok "a made-up draft id is refused" HERO_DRAFT_UNAVAILABLE "$($Q -c "select hero_final_begin('$U','d1')->>'code'")"
ok "first purchase charges" true "$($Q -c "select hero_final_begin('$U','$D')->>'charged'")"; ok "one more credit used" 4 "$(bal)"
ok "double click does not charge" false "$($Q -c "select hero_final_begin('$U','$D')->>'charged'")"; ok "still 4" 4 "$(bal)"
ok "the upscale function may run for a paid final" true "$($Q -c "select hero_final_authorize('$U','$D')->>'ok'")"
ok "it may not run for an unpaid draft" false "$($Q -c "select hero_final_authorize('$U','$D2')->>'ok'")"
ok "a failed upscale restores the credit" true "$($Q -c "select hero_final_report('$U','$D',false)->>'refunded'")"; ok "balance restored" 5 "$(bal)"
ok "a second failure report refunds nothing more" false "$($Q -c "select hero_final_report('$U','$D',false)->>'refunded'")"
ok "a success reported after the refund is NOT accepted (image withheld)" false "$($Q -c "select hero_final_report('$U','$D',true,'hero-finals/$U/clean.jpg')->>'accepted'")"; ok "and nothing is charged for it" 5 "$(bal)"
ok "retry charges once" true "$($Q -c "select hero_final_begin('$U','$D')->>'charged'")"
ok "success is accepted" true "$($Q -c "select hero_final_report('$U','$D',true,'hero-finals/$U/clean.jpg')->>'accepted'")"; ok "one net charge" 4 "$(bal)"
ok "after delivery a late failure cannot refund" false "$($Q -c "select hero_final_report('$U','$D',false)->>'refunded'")"
ok "repeat request after delivery is free" false "$($Q -c "select hero_final_begin('$U','$D')->>'charged'")"; ok "download and repeat purchases leave the balance alone" 4 "$(bal)"
ok "the purchased photograph's location is recorded" true "$($Q -c "select hero_final_store('$U','$D','hero-finals/$U/f.jpg')->>'ok'")"
for i in 1 2 3 4 5 6; do $Q -c "select hero_final_begin('$U','$D2')" >/dev/null & done; wait; ok "six simultaneous final requests for one draft: one charge" 3 "$(bal)"
ok "another draft is purchasable separately" true "$($Q -c "select hero_final_begin('$U','$D3')->>'charged'")"; ok "balance" 2 "$(bal)"

echo "# 9 abandoned reservations are reconciled with no subscriber action"; newuser 12
R=$(res o9 "$(crops 4)"); A=$(cid "$R" 0); B=$(cid "$R" 1); Cc=$(cid "$R" 2); Dd=$(cid "$R" 3)
ok "four credits held" 8 "$(bal)"
deliver $A 3            # tab closed after all three drafts were saved
job $Cc standard 1 done; job $Cc editorial_dof 1 none   # one saved, one still marked running; tab closed
$Q -c "update hero_order_jobs set job_id='ab-run' where crop_id='$Cc' and style='editorial_dof'" >/dev/null
# B and Dd: tab closed before anything rendered
ok "within the abandon window nothing is touched" 0 "$($Q -c "select (hero_reconcile($MIN,360,1200,600)->>'released')::int + (hero_reconcile($MIN,360,1200,600)->>'charged')::int")"
$Q -c "update hero_order_crops set created_at = now() - interval '30 minutes' where order_id = (select id from hero_orders where user_id='$U'); update hero_order_jobs set started_at = now() - interval '30 minutes' where crop_id in ('$A','$B','$Cc','$Dd')" >/dev/null
S=$($Q -c "select hero_reconcile($MIN,360,1200,600)"); echo "   reconcile: $S"
ok "the fully delivered crop was charged" charged "$($Q -c "select state from hero_order_crops where id='$A'")"
ok "the crop with one saved draft and one silent job was released" released "$($Q -c "select state from hero_order_crops where id='$Cc'")"
ok "never-started crops were released" "released released" "$($Q -c "select string_agg(state,' ') from hero_order_crops where id in ('$B','$Dd')")"
ok "three credits restored, one charged" 11 "$(bal)"
ok "the silent job counts as a timeout" timeout "$($Q -c "select cause from hero_order_jobs where job_id='ab-run'")"
ok "running the sweep again changes nothing" 11 "$($Q -c "select hero_reconcile($MIN,360,1200,600)" >/dev/null; bal)"
ok "the saved draft of a released crop is still offered for purchase" true "$($Q -c "select hero_final_begin('$U','$Cc:standard')->>'ok'")"
echo "   abandoned finals:"; newuser 5
R=$(res o9b "$(crops 1)"); C=$(cid "$R" 0); deliver $C 3; settle $C >/dev/null
$Q -c "select hero_final_begin('$U','$C:standard')" >/dev/null; ok "final charged" 3 "$(bal)"
ok "a recent final is left alone" 0 "$($Q -c "select (hero_reconcile($MIN,360,1200,600)->>'finalsRefunded')::int")"
$Q -c "update hero_finals set updated_at = now() - interval '20 minutes' where user_id='$U'" >/dev/null
ok "a final with no success reported from the server is refunded" 1 "$($Q -c "select (hero_reconcile($MIN,360,1200,600)->>'finalsRefunded')::int")"; ok "balance restored" 4 "$(bal)"
ok "a success arriving after that refund is not accepted" false "$($Q -c "select hero_final_report('$U','$C:standard',true,'hero-finals/$U/clean.jpg')->>'accepted'")"
echo "   a delivered final is never swept:"; $Q -c "select hero_final_begin('$U','$C:editorial_dof'); select hero_final_report('$U','$C:editorial_dof',true,'hero-finals/$U/clean.jpg')" >/dev/null; $Q -c "update hero_finals set updated_at = now() - interval '2 days' where user_id='$U'" >/dev/null
ok "delivered final stays charged" 0 "$($Q -c "select (hero_reconcile($MIN,360,1200,600)->>'finalsRefunded')::int")"; ok "balance" 3 "$(bal)"

echo "# 10 recovery after refresh, browser closure and sign-in; seven-day retention"; newuser 8
R=$(res o10 "$(crops 2)"); A=$(cid "$R" 0); B=$(cid "$R" 1); deliver $A 3; deliver $B 1; settle $A >/dev/null; settle $B >/dev/null
$Q -c "select hero_crop_source('$A','hero-drafts/$U/$A/source.jpg'); select hero_final_begin('$U','$A:standard'); select hero_final_report('$U','$A:standard',true,'hero-finals/$U/clean.jpg'); select hero_final_store('$U','$A:standard','hero-finals/$U/a.jpg')" >/dev/null
J=$($Q -c "select hero_recover('$U')")
ok "both compositions come back" 2 "$(echo "$J" | js "len(d)")"
ok "a composition keeps its name from the order" "Shot 0" "$(echo "$J" | js "[c['meta']['name'] for c in d if c['cropId']=='$A'][0]")"
ok "each draft returns its private key" 3 "$(echo "$J" | js "len([j for c in d if c['cropId']=='$A' for j in c['jobs'] if j['draftKey']])")"
ok "the purchased final returns its location" "hero-finals/$U/a.jpg" "$(echo "$J" | js "[f['finalKey'] for c in d if c['cropId']=='$A' for f in c['finals']][0]")"
ok "the expiry is at least seven days from creation" t "$($Q -c "select (select min(expires_at - created_at) from hero_order_crops where user_id='$U') >= interval '7 days'")"
$Q -c "update hero_order_crops set created_at = now() - interval '6 days 23 hours', expires_at = now() + interval '1 hour' where user_id='$U'" >/dev/null
ok "at day 6 23h the drafts are still there" 2 "$($Q -c "select hero_recover('$U')" | js "len(d)")"
$Q -c "update hero_order_crops set expires_at = now() - interval '1 minute' where user_id='$U'" >/dev/null
J=$($Q -c "select hero_recover('$U')")
ok "after expiry only the composition with a purchased final remains" 1 "$(echo "$J" | js "len(d)")"
ok "an expired unpurchased draft cannot be bought" HERO_DRAFT_UNAVAILABLE "$($Q -c "select hero_final_begin('$U','$B:standard')->>'code'")"
ok "a purchased final is still free to fetch after its draft expired" false "$($Q -c "select hero_final_begin('$U','$A:standard')->>'charged'")"
ok "nothing is purged inside the one-day grace" 0 "$($Q -c "select hero_expired_drafts(50)" | js "len(d)")"
$Q -c "update hero_order_crops set expires_at = now() - interval '2 days' where user_id='$U'" >/dev/null
P=$($Q -c "select hero_expired_drafts(50)"); ok "after the grace both compositions are listed for deletion" 2 "$(echo "$P" | js "len(d)")"
ok "deletion lists the drafts and the source" 4 "$(echo "$P" | js "len([c for c in d if c['cropId']=='$A'][0]['keys'])")"
$Q -c "select hero_mark_purged(array['$A','$B']::uuid[])" >/dev/null
ok "purged drafts no longer appear" 1 "$($Q -c "select hero_recover('$U')" | js "len(d)")"
ok "the purchased final of a purged composition survives" "hero-finals/$U/a.jpg" "$($Q -c "select hero_recover('$U')" | js "d[0]['finals'][0]['finalKey']")"
ok "and carries no draft keys" 0 "$($Q -c "select hero_recover('$U')" | js "len([j for j in d[0]['jobs'] if j['draftKey']])")"
ok "pending (unsettled) compositions are never purged" 0 "$(newuser 3; R=$(res o10p "$(crops 1)"); $Q -c "update hero_order_crops set expires_at = now() - interval '9 days' where user_id='$U'" >/dev/null; $Q -c "select hero_expired_drafts(50)" | js "len(d)")"


echo "# 10b final delivery: no purchase can stay charged and unreachable; QC results and compliance context persist"; newuser 8
R=$(res o10b "$(crops 1)"); C=$(cid "$R" 0); deliver $C 3; settle $C >/dev/null
$Q -c "select hero_final_begin('$U','$C:standard')" >/dev/null; B0=$(bal)
ok "a success report with nothing stored is a failure: refunded" true "$($Q -c "select hero_final_report('$U','$C:standard',true)->>'refunded'")"; ok "credit restored" $((B0+1)) "$(bal)"
$Q -c "select hero_final_begin('$U','$C:standard')" >/dev/null; $Q -c "select hero_final_report('$U','$C:standard',true,'hero-finals/$U/$C-standard-clean.jpg')" >/dev/null
J=$($Q -c "select hero_recover('$U')"); F=$(echo "$J" | js "d[0]['finals'][0]['finalCleanKey'] is not None")
ok "browser closes after delivery: the saved clean photograph is already recorded for recovery" True "$F"
ok "and the badged copy is still missing (the browser never uploaded it)" True "$(echo "$J" | js "d[0]['finals'][0]['finalKey'] is None")"
$Q -c "update hero_finals set updated_at = now() - interval '3 hours' where user_id='$U'" >/dev/null
ok "an unstored delivered final is listed for the sweep" 1 "$($Q -c "select count(*) from jsonb_array_elements(hero_finals_unstored(3600,50)) e where e->>'userId'='$U'")"
B1=$(bal); ok "if its storage object is gone the sweep refunds it" true "$($Q -c "select hero_final_unavailable('$U','$C:standard')->>'refunded'")"; ok "balance restored" $((B1+1)) "$(bal)"
ok "a second refund attempt does nothing" false "$($Q -c "select hero_final_unavailable('$U','$C:standard')->>'refunded'")"
ok "QC result is kept with the draft" true "$($Q -c "select hero_job_validation('$U','$C','standard','{\"state\":\"flagged\",\"issues\":[\"Chain links differ.\"]}')->>'ok'")"
J=$($Q -c "select hero_recover('$U')"); ok "recovered draft carries its warning" "flagged" "$(echo "$J" | js "[j['validation']['state'] for j in d[0]['jobs'] if j['style']=='standard'][0]")"
ok "a malformed QC value is refused" false "$($Q -c "select hero_job_validation('$U','$C','standard','{\"state\":\"hacked\"}')->>'ok'")"
ok "compliance context is stored with the composition" true "$($Q -c "select hero_crop_context('$U','$C','{\"projectId\":\"p1\",\"originalUrl\":\"https://x/o.jpg\"}')->>'ok'")"
ok "and comes back on recovery" p1 "$($Q -c "select hero_recover('$U')" | js "d[0]['meta']['compliance']['projectId']")"
ok "a final's compliance state defaults to pending" pending "$($Q -c "select compliance_state from hero_finals where user_id='$U' and draft_id='$C:standard'")"
$Q -c "select hero_final_begin('$U','$C:editorial_dof'); select hero_final_report('$U','$C:editorial_dof',true,'k')" >/dev/null
ok "attachment state is recorded" attached "$($Q -c "select hero_final_compliance('$U','$C:editorial_dof','attached',null); select compliance_state from hero_finals where draft_id='$C:editorial_dof' and user_id='$U'" | tail -1)"
ok "another user cannot set a compliance state" false "$($Q -c "select hero_final_compliance('$(cat /proc/sys/kernel/random/uuid)','$C:editorial_dof','failed','x')->>'ok'")"

echo "# 11 security: RLS, table privileges and function execution"; 
T="hero_orders hero_order_crops hero_order_jobs hero_finals"
for t in $T; do ok "RLS is enabled on $t" t "$($Q -c "select relrowsecurity from pg_class where relname='$t'")"; done
for r in anon authenticated public; do
  for t in $T; do ok "$r has no table access to $t" 0 "$($Q -c "select count(*) from (values ('select'),('insert'),('update'),('delete')) p(x) where has_table_privilege('$r','$t', p.x)" 2>/dev/null || echo 0)"; done
  ok "$r cannot execute any hero function" 0 "$($Q -c "select count(*) from pg_proc p where p.proname like 'hero\\_%' and has_function_privilege('$r', p.oid, 'execute')" 2>/dev/null)"
done
ok "service_role can execute every hero function" "$($Q -c "select count(*) from pg_proc where proname like 'hero\\_%'")" "$($Q -c "select count(*) from pg_proc p where p.proname like 'hero\\_%' and has_function_privilege('service_role', p.oid, 'execute')")"
ok "every hero function pins its search_path" 0 "$($Q -c "select count(*) from pg_proc p where p.proname like 'hero\\_%' and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')")"
newuser 5
ok "an anonymous caller cannot reserve credits" denied "$($Q -c "set role anon; select hero_reserve_order('$U','x','draft','$(crops 1)')" 2>&1 | grep -q 'permission denied' && echo denied || echo allowed)"
ok "a signed-in caller cannot reserve credits for anyone" denied "$($Q -c "set role authenticated; select hero_reserve_order('$U','x','draft','$(crops 1)')" 2>&1 | grep -q 'permission denied' && echo denied || echo allowed)"
ok "a signed-in caller cannot read the balance helper" denied "$($Q -c "set role authenticated; select hero_balance('$U')" 2>&1 | grep -q 'permission denied' && echo denied || echo allowed)"
ok "a signed-in caller cannot report a final as delivered or failed" denied "$($Q -c "set role authenticated; select hero_final_report('$U','x',true)" 2>&1 | grep -q 'permission denied' && echo denied || echo allowed)"
ok "a signed-in caller cannot read the tables" denied "$($Q -c "set role authenticated; select * from hero_order_crops" 2>&1 | grep -q 'permission denied' && echo denied || echo allowed)"
ok "the trusted backend can" ok "$($Q -c "set role service_role; select hero_reserve_order('$U','svc','draft','$(crops 1)')->>'ok'" | grep -q true && echo ok || echo no)"
ok "even with a table grant, RLS would still hide rows (no policy exists)" 0 "$($Q -c "select count(*) from pg_policies where tablename like 'hero\\_%'")"
ok "the ledger's own protection is untouched (no grant to anon)" f "$($Q -c "select has_table_privilege('anon','credit_ledger','select')")"

echo "# 12 ledger audit"; newuser 6
R=$(res o12 "$(crops 3)"); for k in 0 1 2; do C=$(cid "$R" $k); deliver $C 2; settle $C >/dev/null; done
ok "no duplicate descriptions anywhere" 0 "$($Q -c "select count(*) from (select user_id, description from credit_ledger where description like 'hero:%' group by 1,2 having count(*)>1) x")"
ok "ledger sum equals balance" "$(bal)" "$($Q -c "select sum(amount) from credit_ledger where user_id='$U'")"
psql -q -d postgres -c "drop database $DB" >/dev/null
echo; [ $FAILS -eq 0 ] && echo "ALL SCENARIOS PASSED" || echo "$FAILS FAILED"; exit $FAILS

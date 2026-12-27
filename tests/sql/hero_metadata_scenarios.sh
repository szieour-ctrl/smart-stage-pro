#!/usr/bin/env bash
# Hero Shot metadata migration against a REAL local Postgres (never production).
# Usage: PGHOST=/tmp/pg PGPORT=54329 PGUSER=postgres bash tests/sql/hero_metadata_scenarios.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"; M="$HERE/../../supabase/migrations"; DB=hero_meta_$$
psql -q -d postgres -c "create database $DB" >/dev/null
for r in anon authenticated service_role; do psql -q -d postgres -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='$r') then create role $r nologin; end if; end \$\$" >/dev/null; done
Q="psql -q -t -A -d $DB -v ON_ERROR_STOP=1"
$Q -f "$HERE/ux001_phase2_schema_stub.sql" >/dev/null || exit 1
for f in 20261217_hero_orders.sql 20261221_gap001_listing_asset_registry.sql; do $Q -f "$M/$f" >/dev/null 2>/tmp/hm.err || { echo "FAIL $f"; cat /tmp/hm.err; exit 1; }; done
$Q -c "alter table staged_images add column if not exists parent_room_label text; alter table listings add column if not exists project_id text" >/dev/null
FAILS=0; N=0
ok(){ N=$((N+1)); if [ "$2" = "$3" ]; then echo "PASS $1 (= $3)"; else echo "FAIL $1: expected $2 got $3"; FAILS=$((FAILS+1)); fi; }
q(){ $Q -c "$1" 2>&1; }
id(){ cat /proc/sys/kernel/random/uuid; }
UA=$(id); UB=$(id); LA=$(id); LB=$(id); CA=$(id); CB=$(id); OA=$(id); OB=$(id); LC=$(id); CC=$(id); CD=$(id)
q "insert into users(id) values ('$UA'),('$UB'); insert into listings(id,address,user_id,slug,project_id) values ('$LA','2525 Demo St','$UA','a','proj_a'),('$LB','9 Other','$UB','b','proj_b'),('$LC','Second property','$UA','c','proj_c')" >/dev/null
row(){ q "insert into staged_images(listing_id,user_id,is_hero_shot,room_type,parent_room_label) values ('$1','$2',${3:-true},'Marble Fireplace','Open Plan (Kitchen / Dining / Living)') returning id"; }
H1=$(row $LA $UA); H2=$(row $LA $UA); H3=$(row $LA $UA); H4=$(row $LA $UA); NOTHERO=$(row $LA $UA false); HB=$(row $LB $UB)
OPEN='Open Plan (Kitchen / Dining / Living)'
q "insert into hero_orders(id,user_id,request_key) values ('$OA','$UA','key-a'),('$OB','$UB','key-b')" >/dev/null
crop(){ q "insert into hero_order_crops(id,order_id,user_id,crop_key,crop_version,meta) values ('$1','$2','$3','$1','1',jsonb_build_object('name','$5','compliance',jsonb_build_object('projectId','$4','roomName','$OPEN')))" >/dev/null; }
crop $CA $OA $UA proj_a 'Marble Fireplace'; crop $CB $OB $UB proj_b 'Marble Fireplace'; crop $CC $OA $UA proj_c 'Marble Fireplace'; crop $CD $OA $UA proj_a 'Range Hood'
q "insert into hero_finals(user_id,draft_id,state) values ('$UA','$CA:editorial_dof','delivered'),('$UA','$CA:fixture_macro','delivered'),('$UA','$CA:standard','refunded'),('$UB','$CB:standard','delivered'),('$UA','$CC:standard','delivered'),('$UA','$CD:standard','delivered')" >/dev/null
SNAP(){ q "select md5(string_agg(s::text, ',' order by s.id)) from (select id,listing_id,user_id,mode,is_hero_shot,room_type,parent_room_label,source_asset_id from staged_images) s"; }
B=$(SNAP)
$Q -f "$M/20261227_hero_metadata.sql" >/dev/null 2>/tmp/hm.err || { echo "FAIL migration"; cat /tmp/hm.err; exit 1; }
$Q -f "$M/20261227_hero_metadata.sql" >/dev/null 2>/tmp/hm.err || { echo "FAIL migration not re-runnable"; cat /tmp/hm.err; exit 1; }
ok "existing rows unchanged" "$B" "$(SNAP)"
ok "no row gained a style from the migration" 0 "$(q "select count(*) from staged_images where hero_style is not null or hero_composition_ref is not null or hero_parent_asset_id is not null")"
ok "browser roles cannot run the new functions" 0 "$(q "select count(*) from pg_proc p where pronamespace='public'::regnamespace and proname in ('hero_render_record','hero_meta_register') and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))")"
ok "browser roles cannot read the render log" "false false" "$(q "select has_table_privilege('anon','hero_render_log','select')||' '||has_table_privilege('authenticated','hero_render_log','select')")"
meta(){ q "select coalesce(hero_style,'-')||'|'||coalesce(hero_composition_ref,'-')||'|'||coalesce(hero_parent_asset_id::text,'-') from staged_images where id='$1'"; }
reg(){ q "select hero_meta_register($1)->>'${2:-ok}'"; }

ok "dry run reports the style" editorial_dof "$(reg "'$UA','$H1','$CA:editorial_dof',null,null,true" style)"
ok "dry run writes nothing" "-|-|-" "$(meta $H1)"
ok "purchased EDOF recorded" true "$(reg "'$UA','$H1','$CA:editorial_dof'")"
ok "EDOF row" "editorial_dof|$CA|-" "$(meta $H1)"
reg "'$UA','$H2','$CA:fixture_macro'" >/dev/null
ok "MDOF is a separate row with the same composition" "fixture_macro|$CA|-" "$(meta $H2)"
ok "a second final cannot re-point a recorded row" NOTHING_VERIFIED "$(reg "'$UA','$H1','$CA:fixture_macro'" error)"
ok "an existing style is never overwritten" "editorial_dof|$CA|-" "$(meta $H1)"
ok "refunded final refused" NOTHING_VERIFIED "$(reg "'$UA','$H3','$CA:standard'" error)"
ok "another account's final refused" NOTHING_VERIFIED "$(reg "'$UA','$H3','$CB:standard'" error)"
ok "another account's row refused" NOT_OWNER "$(reg "'$UA','$HB','$CA:editorial_dof'" error)"
ok "non-Hero row refused" NOT_OWNER "$(reg "'$UA','$NOTHERO','$CA:editorial_dof'" error)"
ok "malformed draft id refused" NOTHING_VERIFIED "$(reg "'$UA','$H3','d7'" error)"
ok "unverified row stays unclassified" "-|-|-" "$(meta $H3)"

ok "unrelated final from another property refused" NOTHING_VERIFIED "$(reg "'$UA','$H3','$CC:standard'" error)"
ok "unrelated final for another Hero Shot on this property refused" NOTHING_VERIFIED "$(reg "'$UA','$H3','$CD:standard'" error)"
ok "a final already recorded cannot describe a second image" NOTHING_VERIFIED "$(reg "'$UA','$H3','$CA:editorial_dof'" error)"
ok "database itself refuses a duplicate claim" 1 "$(q "update staged_images set hero_claim='final:$CA:editorial_dof' where id='$H3'" | grep -c staged_images_hero_claim_uq)"

rec(){ q "select hero_render_record('$UA','$1','$2','$3','$4','$5','$OPEN')" >/dev/null; }
rec job-0001 fixture_macro admin:abc proj_a 'Marble Fireplace'; rec job-0001 standard admin:zzz proj_a 'Marble Fireplace'
rec job-0002 standard admin:def proj_c 'Marble Fireplace'; rec job-0003 standard admin:ghi proj_a 'Range Hood'
ok "render log keeps the first record" "fixture_macro admin:abc" "$(q "select style||' '||composition_ref from hero_render_log where job_id='job-0001'")"
ok "another account cannot claim the render" NOTHING_VERIFIED "$(reg "'$UB','$HB',null,'job-0001'" error)"
ok "render from another property refused" NOTHING_VERIFIED "$(reg "'$UA','$H3',null,'job-0002'" error)"
ok "render of another Hero Shot refused" NOTHING_VERIFIED "$(reg "'$UA','$H3',null,'job-0003'" error)"
ok "administrator render recorded" true "$(reg "'$UA','$H3',null,'job-0001'")"
ok "administrator row" "fixture_macro|admin:abc|-" "$(meta $H3)"
ok "a render cannot describe a second image" NOTHING_VERIFIED "$(reg "'$UA','$H4',null,'job-0001'" error)"

photo(){ q "insert into media_assets(listing_slug,image_type,s3_key,owner_user_id,asset_kind) values ('a','original','k/$(id)','$1','$2') returning id"; }
SRC=$(photo $UA camera_ready); LOOSE=$(photo $UA camera_ready); FOREIGN=$(photo $UB camera_ready); DERIVED=$(photo $UA staged)
for a in $SRC $FOREIGN $DERIVED; do q "insert into listing_assets(listing_id,asset_id) values ('$LA','$a')" >/dev/null; done
ok "another account's photo refused as parent" NOTHING_VERIFIED "$(reg "'$UA','$H4',null,null,'$FOREIGN'" error)"
ok "photo not on this listing refused" NOTHING_VERIFIED "$(reg "'$UA','$H4',null,null,'$LOOSE'" error)"
ok "non-source asset refused as parent" NOTHING_VERIFIED "$(reg "'$UA','$H4',null,null,'$DERIVED'" error)"
ok "verified parent recorded" true "$(reg "'$UA','$H4',null,null,'$SRC'")"
ok "parent kept apart from composition and root" "-|-|$SRC|" "$(meta $H4)|$(q "select coalesce(source_asset_id::text,'') from staged_images where id='$H4'")"
psql -q -d postgres -c "drop database $DB" >/dev/null
echo "$N checks, $FAILS failed"; [ $FAILS -eq 0 ]

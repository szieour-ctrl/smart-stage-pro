// Run with UX001_TEST_PG=1 and PGHOST/PGPORT/PGUSER (a local Postgres). Skipped otherwise.
// Agent Marketing Reel charges (Sam, Dec 24, 2026): Reel 3, second format 1, narration 3 (SSP voice) or 1 (own voice),
// Avatar 5. Charged once per project; returned when the render fails, including with no page open (Dec 25).
// The real migration and its database functions run here; only the REST layer is stood in for.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { execFileSync } = require("child_process");

const ON = !!process.env.UX001_TEST_PG;
const DB = "am_charges_" + process.pid;
const U = "11111111-1111-4111-8111-111111111111", P = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const psql = (db, ...args) => execFileSync("psql", ["-q", "-t", "-A", "-d", db, "-v", "ON_ERROR_STOP=1", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const sh = (sql) => psql(DB, "-c", sql);
const lit = (v) => (v === null || v === undefined ? "null" : "'" + (typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/'/g, "''") + "'");

async function db(method, table, body, qs = "") {
  if (table.startsWith("rpc/")) {
    const out = sh(`select to_json(public.${table.slice(4)}(${Object.entries(body).map(([k, v]) => `${k} => ${lit(v)}`).join(", ")}))`);
    return { status: 200, data: JSON.parse(out) };
  }
  const q = new URLSearchParams(qs.replace(/^\?/, ""));
  const where = [...q].filter(([k]) => !["select", "order", "limit"].includes(k)).map(([k, v]) => v === "not.is.null" ? `${k} is not null` : `${k}::text ${v.startsWith("eq.") ? "=" : "<"} ${lit(v.slice(3))}`)
    .map((c) => c.replace(/^updated_at::text = (.*)$/, "updated_at = $1::timestamptz"));
  const w = where.length ? " where " + where.join(" and ") : "";
  const rows = (sql) => ({ status: 200, data: JSON.parse(sh(`with t as (${sql}) select coalesce(json_agg(t), '[]') from t`)) });
  if (method === "PATCH") return rows(`update ${table} set ${Object.entries(body).map(([k, v]) => `${k} = ${lit(v)}`).join(", ")}${w} returning *`);
  return rows(`select * from ${table}${w}`);
}

const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub("../netlify/functions/lib/marketing-profile-lib", { supabase: db });
const c = require("../netlify/functions/lib/agent-marketing-charge-lib");
const { recover, PREPARE_LIMIT, RENDER_LIMIT } = require("../netlify/functions/lib/agent-marketing-recovery-lib");

const items = (o) => c.itemsFor({ formats: ["9x16"], voice: "ssp", lipSync: false, ...o });
const both = ["9x16", "16x9"];
const balance = () => Number(sh(`select balance_after from credit_ledger where user_id='${U}' order by created_at desc, id desc limit 1`));
const job = (id, status, minutesAgo = 0) => sh(`insert into agent_marketing_jobs(id, project_id, user_id, status, updated_at) values ('${id}','${P}','${U}','${status}', now() - interval '${minutesAgo} minutes')`);
const setStatus = (id, status) => sh(`update agent_marketing_jobs set status='${status}', updated_at=now() where id='${id}'`);
const jobStatus = (id) => sh(`select status from agent_marketing_jobs where id='${id}'`);
const state = (id) => sh(`select coalesce(string_agg(distinct state, ','), '') from agent_marketing_charges where job_id='${id}'`);
function reset(images = 100, account = "active") {
  sh(`delete from agent_marketing_charges; delete from agent_marketing_jobs; delete from credit_ledger; update users set subscription_status='${account}'`);
  if (images !== null) sh(`insert into credit_ledger(user_id, type, amount, balance_after) values ('${U}','purchase',${images},${images})`);
}
const total = async (o) => (await c.quote(P, items(o))).total;
const sweep = (status = async () => null) => recover({ db, status });

test.before(() => {
  if (!ON) return;
  psql("postgres", "-c", `create database ${DB}`);
  for (const r of ["anon", "authenticated", "service_role"]) { try { psql("postgres", "-c", `create role ${r}`); } catch { /* exists */ } }
  sh(`create table users(id uuid primary key, role text, subscription_status text, created_at timestamptz default now(), package_access_expires_at timestamptz);
      create table credit_ledger(id uuid primary key default gen_random_uuid(), user_id uuid not null, team_id uuid, type text not null, amount int not null, balance_after int not null, reason text, description text, created_at timestamptz not null default now());
      create table agent_marketing_projects(id uuid primary key);
      create table agent_marketing_jobs(id text primary key, project_id uuid, user_id uuid, status text, error text, step text, updated_at timestamptz default now(), result jsonb);
      insert into users values ('${U}','individual_agent','active'); insert into agent_marketing_projects values ('${P}');`);
  const migration = path.join(__dirname, "..", "supabase", "migrations", "20261224_agent_marketing_charges.sql");
  psql(DB, "-f", migration); psql(DB, "-f", migration);   // safe to run twice
});
test.after(() => { if (ON) psql("postgres", "-c", `drop database ${DB} with (force)`); });
const pg = (name, fn) => test(name, { skip: !ON }, fn);

pg("prices: one format, both, own voice and Avatar", async () => {
  reset();
  assert.strictEqual(await total({}), 6);                                             // 3 + narration 3
  assert.strictEqual(await total({ voice: "custom" }), 4);                            // 3 + 1
  assert.strictEqual(await total({ formats: both }), 7);
  assert.strictEqual(await total({ formats: both, lipSync: true }), 12);
  assert.strictEqual(await total({ formats: both, voice: "custom", lipSync: true }), 10);
});

pg("second format charged at confirmation: not charged again, returned if it fails to render, taken again on retry", async () => {
  reset(); job("job1", "queued");
  await c.charge(U, P, null, ["second_format"]);
  assert.strictEqual(balance(), 99);
  await c.charge(U, P, "job1", items({ formats: both }));
  assert.strictEqual(balance(), 93);
  setStatus("job1", "error");
  assert.strictEqual(await c.refund(U, "job1"), 7);
  assert.strictEqual(await c.refund(U, "job1"), 0);
  assert.strictEqual(balance(), 100);
  assert.strictEqual((await c.recharge(U, "job1")).images, 7);
  assert.strictEqual(balance(), 93);
});

const made = (id, ...formats) => sh(`update agent_marketing_jobs set status='done', result=${lit({ keys: Object.fromEntries(formats.map((f) => [f, "k/" + f])) })} where id='${id}'`);
const second = () => sh(`select state from agent_marketing_charges where item='second_format'`);

pg("closed page: a failed two-format render returns the second format once; the next render takes it again", async () => {
  reset(); job("job1", "queued");
  await c.charge(U, P, null, ["second_format"]);
  await c.charge(U, P, "job1", items({ formats: both }));
  setStatus("job1", "error");
  assert.deepStrictEqual(await sweep(), { returned: 7, failed: 0 });
  assert.deepStrictEqual(await sweep(), { returned: 0, failed: 0 });
  assert.strictEqual(balance(), 100);
  job("job2", "queued");
  assert.strictEqual((await c.charge(U, P, "job2", items({ formats: both }))).images, 7);
  made("job2", ...both);
  assert.strictEqual(await c.delivered("job2"), 0);
  assert.deepStrictEqual([second(), balance()], ["delivered", 93]);
});

pg("formats rendered one at a time: the second costs 1, and is returned alone with its failed render", async () => {
  reset(); job("job1", "queued");
  await c.charge(U, P, null, ["second_format"]);
  await c.charge(U, P, "job1", items({ formats: await c.formatsFor(P, ["9x16"]) }));
  made("job1", "9x16"); await c.delivered("job1");
  assert.deepStrictEqual([second(), balance()], ["charged", 93]);   // not yet rendered, not failed
  job("job2", "queued");
  const formats = await c.formatsFor(P, ["16x9"]);
  assert.deepStrictEqual(formats.sort(), ["16x9", "9x16"]);
  assert.strictEqual((await c.charge(U, P, "job2", items({ formats }))).images, 0);
  setStatus("job2", "error");
  assert.strictEqual(await c.refund(U, "job2"), 1);
  assert.deepStrictEqual([second(), balance()], ["returned", 94]);
  job("job3", "queued");
  assert.strictEqual((await c.charge(U, P, "job3", items({ formats: await c.formatsFor(P, ["16x9"]) }))).images, 1);   // not free the second time
  made("job3", "16x9"); await c.delivered("job3");
  assert.deepStrictEqual([second(), balance()], ["delivered", 93]);
  job("job4", "error");
  await c.charge(U, P, "job4", items({ formats: both }));
  assert.strictEqual(await c.refund(U, "job4"), 0);   // both formats already delivered: nothing to return
  assert.strictEqual(balance(), 93);
});

pg("a render that finishes without the second format returns its Image", async () => {
  reset(); job("job1", "queued");
  await c.charge(U, P, "job1", items({ formats: both }));
  made("job1", "9x16");
  assert.strictEqual(await c.delivered("job1"), 1);
  assert.strictEqual(await c.delivered("job1"), 0);
  assert.deepStrictEqual([second(), balance()], ["returned", 94]);
});

pg("a failed render is returned once; retry takes it again and queues the job", async () => {
  reset(); job("job1", "queued");
  await c.charge(U, P, "job1", items({}));
  setStatus("job1", "error");
  assert.strictEqual(await c.refund(U, "job1"), 6);
  assert.strictEqual(await c.refund(U, "job1"), 0);
  assert.strictEqual(balance(), 100);
  assert.strictEqual((await c.recharge(U, "job1")).images, 6);
  assert.strictEqual((await c.recharge(U, "job1")).images, 0);
  assert.strictEqual(balance(), 94);
  assert.strictEqual(jobStatus("job1"), "queued");
  assert.strictEqual(await c.refund(U, "job1"), 0);   // a retry about to start keeps its charge
});

pg("a running or finished render is never returned", async () => {
  for (const s of ["queued", "preparing", "ready", "rendering", "done"]) {
    reset(); job("job1", s);
    await c.charge(U, P, "job1", items({}));
    assert.strictEqual(await c.refund(U, "job1"), 0, s);
    assert.strictEqual(balance(), 94, s);
  }
});

pg("a finished Reel stays paid; adding Avatar later costs only 5, returned alone if it fails", async () => {
  reset(); job("job1", "done");
  await c.charge(U, P, "job1", items({}));
  await c.delivered("job1");
  job("job2", "queued");
  assert.strictEqual((await c.charge(U, P, "job2", items({ lipSync: true }))).images, 5);
  setStatus("job2", "error");
  assert.strictEqual(await c.refund(U, "job2"), 5);
  assert.strictEqual(balance(), 94);
});

pg("an unsettled earlier render: finished stays paid, unfinished moves to the new render", async () => {
  reset(); job("job1", "done"); job("job2", "error");
  await c.charge(U, P, "job1", items({}));
  await c.charge(U, P, "job2", items({}));
  assert.strictEqual(balance(), 94);
  assert.strictEqual(await c.refund(U, "job2"), 0);

  reset(); job("job1", "error"); job("job2", "error");
  await c.charge(U, P, "job1", items({}));
  await c.charge(U, P, "job2", items({}));
  assert.strictEqual(balance(), 94);
  assert.strictEqual(await c.refund(U, "job2"), 6);
  assert.strictEqual(balance(), 100);
});

pg("not enough Images charges nothing; an ended plan cannot spend but still gets returns", async () => {
  reset(5);
  const r = await c.charge(U, P, "job1", items({}));
  assert.deepStrictEqual([r.ok, r.status, r.required, balance()], [false, 402, 6, 5]);
  assert.strictEqual(await total({}), 6);
  reset(6, "canceled");
  assert.strictEqual((await c.charge(U, P, "job1", items({}))).code, "NO_SUB");
  reset(6); job("job1", "error");
  await c.charge(U, P, "job1", items({}));
  sh("update users set subscription_status='canceled'");
  assert.strictEqual(await c.refund(U, "job1"), 6);
});

pg("closed page: a failed render is returned by the scheduled sweep, once", async () => {
  reset(); job("job1", "queued");
  await c.charge(U, P, "job1", items({}));
  setStatus("job1", "error");
  assert.deepStrictEqual(await sweep(), { returned: 6, failed: 0 });
  assert.deepStrictEqual(await sweep(), { returned: 0, failed: 0 });
  assert.strictEqual(balance(), 100);
});

pg("closed page: preparation that died, a failed render and a renderer restart are all returned", async () => {
  const cases = [["preparing", PREPARE_LIMIT / 60000 + 1, null], ["queued", PREPARE_LIMIT / 60000 + 1, null], ["ready", PREPARE_LIMIT / 60000 + 1, null],
    ["rendering", 5, { status: "error", error: "ffmpeg failed" }], ["rendering", 5, { notFound: true }], ["rendering", RENDER_LIMIT / 60000 + 1, null]];
  for (const [s, age, answer] of cases) {
    reset(); job("job1", s, age);
    await c.charge(U, P, "job1", items({}));
    assert.deepStrictEqual(await sweep(async () => answer), { returned: 6, failed: 1 }, `${s} ${JSON.stringify(answer)}`);
    assert.deepStrictEqual([jobStatus("job1"), balance()], ["error", 100]);
  }
});

pg("closed page: work still in progress, or a renderer briefly unreachable, is left alone", async () => {
  for (const [s, age, answer] of [["preparing", 5, null], ["rendering", 30, null], ["rendering", 30, { status: "running" }], ["rendering", 300, { status: "running" }]]) {
    reset(); job("job1", s, age);
    await c.charge(U, P, "job1", items({}));
    assert.deepStrictEqual(await sweep(async () => answer), { returned: 0, failed: 0 }, `${s} ${age}`);
    assert.deepStrictEqual([jobStatus("job1"), balance()], [s, 94]);
  }
});

pg("closed page: a finished render is marked delivered; a charge with no job is returned after a wait", async () => {
  reset(); job("job1", "done");
  await c.charge(U, P, "job1", items({}));
  assert.deepStrictEqual(await sweep(), { returned: 0, failed: 0 });
  assert.strictEqual(state("job1"), "delivered");
  reset();
  await c.charge(U, P, "ghost", items({}));
  assert.deepStrictEqual(await sweep(), { returned: 0, failed: 0 });
  sh("update agent_marketing_charges set updated_at = now() - interval '11 minutes'");
  assert.deepStrictEqual(await sweep(), { returned: 6, failed: 0 });
  assert.strictEqual(balance(), 100);
});

pg("browser roles cannot call the charge functions", async () => {
  assert.strictEqual(sh(`select count(*) from pg_proc where proname like 'am\\_%' and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute'))`), "0");
});

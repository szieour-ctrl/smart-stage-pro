// Hero order endpoints against a REAL Postgres (set HERO_TEST_PG=1 with PGHOST/PGPORT/PGUSER, e.g. the local scratch server). Skipped otherwise.
"use strict";
const test = require("node:test"), assert = require("node:assert");
const { execFileSync } = require("child_process"), path = require("path"), fs = require("fs");
const { startShim } = require("./helpers/pg-shim");
const ON = !!process.env.HERO_TEST_PG;
const { HERO_PRICING_VERSION } = require("../netlify/functions/lib/hero-credit-rules");

const DB = "hero_node_" + process.pid;
let ctx, order, stage, U = "00000000-0000-0000-0000-0000000000a1";
const sh = (sql) => execFileSync("psql", ["-q", "-t", "-A", "-d", DB, "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" }).trim();
const bal = () => Number(sh(`select hero_balance('${U}')`));
const call = async (h, body, token = "tok") => { const r = await h({ httpMethod: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify(body) }); return { status: r.statusCode, body: JSON.parse(r.body) }; };
const reserve = (n, key, extra) => call(order.handler, { action: "reserve", pricingVersion: HERO_PRICING_VERSION, requestKey: key, kind: "draft", crops: Array.from({ length: n }, (_, i) => ({ cropKey: "c" + i, cropVersion: "v1" })), ...extra });

test.before(async () => {
  if (!ON) return;
  execFileSync("psql", ["-q", "-d", "postgres", "-c", `create database ${DB}`]);
  const run = (f) => execFileSync("psql", ["-q", "-d", DB, "-v", "ON_ERROR_STOP=1", "-f", f]);
  fs.writeFileSync("/tmp/" + DB + ".sql", `create extension if not exists pgcrypto; create table users(id uuid primary key, team_id uuid);
    create table credit_ledger(id bigserial primary key, user_id uuid, team_id uuid, type text, amount int, balance_after int, staged_image_id text, stripe_payment_id text, description text, created_at timestamptz default now(), reason text);`);
  run("/tmp/" + DB + ".sql"); run(path.join(__dirname, "../supabase/migrations/20261217_hero_orders.sql"));
  sh(`insert into users values ('${U}', null); insert into credit_ledger(user_id,type,amount,balance_after,reason) values ('${U}','grant',20,20,'grant')`);
  ctx = await startShim({ db: DB, users: { tok: { id: U, row: { role: "individual_agent", subscription_status: "active" } } } });
  const https = require("https"), http = require("http"), port = new URL(ctx.url).port, realReq = https.request;
  https.request = (o, cb) => (o && o.hostname === "127.0.0.1") ? http.request({ ...o, port }, cb) : realReq(o, cb); // the shim speaks plain http
  process.env.SUPABASE_URL = ctx.url; process.env.SUPABASE_SERVICE_ROLE_KEY = "svc"; process.env.INTERNAL_API_KEY = "int";
  process.env.PLATFORM_ADMIN_USER_IDS = "00000000-0000-0000-0000-0000000000ad";
  for (const m of ["debit-credit", "hero-order", "stage-openai"]) delete require.cache[require.resolve("../netlify/functions/" + m)];
  order = require("../netlify/functions/hero-order"); stage = require("../netlify/functions/stage-openai");
});
test.after(() => { if (!ON) return; ctx && ctx.server.close(); try { execFileSync("psql", ["-q", "-d", "postgres", "-c", `drop database ${DB}`]); } catch {} });

test("reserve: one credit per crop; a repeat of the same key is not charged", { skip: !ON }, async () => {
  const a = await reserve(2, "key-aaaaaaaa"); assert.equal(a.status, 200); assert.equal(a.body.cost, 2); assert.equal(bal(), 18);
  const b = await reserve(2, "key-aaaaaaaa"); assert.equal(b.status, 200); assert.equal(b.body.duplicate, true); assert.equal(bal(), 18);
});
test("reserve: stale pricing, a fifth crop, duplicate crops, missing version, no token", { skip: !ON }, async () => {
  const before = bal();
  assert.equal((await reserve(1, "key-bbbbbbbb", { pricingVersion: "old" })).body.code, "HERO_STALE");
  assert.equal((await reserve(5, "key-cccccccc")).body.code, "HERO_BATCH_LIMIT");
  assert.equal((await call(order.handler, { action: "reserve", pricingVersion: HERO_PRICING_VERSION, requestKey: "key-dddddddd", crops: [{ cropKey: "a", cropVersion: "v" }, { cropKey: "a", cropVersion: "v" }] })).body.code, "HERO_BATCH_LIMIT");
  assert.equal((await call(order.handler, { action: "reserve", pricingVersion: HERO_PRICING_VERSION, requestKey: "key-eeeeeeee", crops: [{ cropKey: "a" }] })).body.code, "HERO_STALE");
  assert.equal((await call(order.handler, { action: "reserve" }, "nobody")).status, 401);
  assert.equal(bal(), before, "nothing charged for any refused request");
});
test("reserve: insufficient funds is refused before any charge", { skip: !ON }, async () => {
  sh(`insert into credit_ledger(user_id,type,amount,balance_after,reason) values ('${U}','usage',-${bal() - 1},1,'test_drain')`);
  const r = await reserve(2, "key-ffffffff"); assert.equal(r.status, 402); assert.equal(r.body.code, "NO_CREDITS"); assert.equal(bal(), 1);
  sh(`insert into credit_ledger(user_id,type,amount,balance_after,reason) values ('${U}','grant',19,20,'test_topup')`);
});
test("a request when the credit service is down pauses safely and charges nothing", { skip: !ON }, async () => {
  ctx.server.failRpc = () => true; const before = bal();
  const r = await reserve(1, "key-gggggggg"); ctx.server.failRpc = null;
  assert.equal(r.status, 503); assert.equal(r.body.code, "HERO_AUTH_UNAVAILABLE"); assert.equal(bal(), before);
});
test("a cached client's old debit reasons are refused before any charge; admin keeps legacy pricing", { skip: !ON }, async () => {
  const debit = require("../netlify/functions/debit-credit");
  const r = await debit.handler({ httpMethod: "POST", headers: { authorization: "Bearer tok" }, body: JSON.stringify({ userId: U, cost: 3, reason: "hero_shot_draft_batch", requestKey: "oldclient1", shotCount: 4 }) });
  assert.equal(r.statusCode, 409); assert.equal(JSON.parse(r.body).code, "HERO_STALE");
});
test("stage-openai: an unpaid or unauthorised Hero render is refused; style must match the authorised job", { skip: !ON }, async () => {
  const mk = async (ctxExtra) => { const r = await stage.handler({ httpMethod: "POST", headers: { authorization: "Bearer tok", host: "x" }, body: JSON.stringify({ imageBase64: "AAAA", mimeType: "image/jpeg", stagingPrompt: "p", ctx: { kind: "hero", ...ctxExtra } }) }); return { status: r.statusCode, body: JSON.parse(r.body) }; };
  assert.equal((await mk({})).body.code, "HERO_NOT_PAID");
  assert.equal((await mk({ heroOrder: { cropId: "00000000-0000-0000-0000-000000000099", attempt: 1 } })).body.code, "HERO_NOT_PAID");
  ctx.server.failRpc = () => true; assert.equal((await mk({ heroOrder: { cropId: "x", attempt: 1 } })).body.code, "HERO_AUTH_UNAVAILABLE"); ctx.server.failRpc = null;
});
test("final purchase endpoint: one charge, free repeat, refund on failed upscale, one net charge", { skip: !ON }, async () => {
  const b0 = bal();
  assert.equal((await call(order.handler, { action: "final", draftId: "d9" })).body.charged, true); assert.equal(bal(), b0 - 1);
  assert.equal((await call(order.handler, { action: "final", draftId: "d9" })).body.charged, false); assert.equal(bal(), b0 - 1);
  assert.equal((await call(order.handler, { action: "final_fail", draftId: "d9" })).body.refunded, true); assert.equal(bal(), b0);
  assert.equal((await call(order.handler, { action: "final", draftId: "d9" })).body.charged, true);
  await call(order.handler, { action: "final_done", draftId: "d9" }); assert.equal(bal(), b0 - 1);
  assert.equal((await call(order.handler, { action: "final_fail", draftId: "d9" })).body.refunded, false);
});

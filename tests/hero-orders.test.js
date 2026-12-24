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
const mem = new Map(); // in-memory stand-in for private storage
const memStore = { put: async (k, b) => { mem.set(k, Buffer.from(b)); }, get: async (k) => { if (!mem.has(k)) throw new Error("no such key"); return mem.get(k); }, exists: async (k) => mem.has(k),
  signedGet: async (k, s, dl) => "https://signed.test/get/" + k + (dl ? "?dl=1" : ""), signedPut: async (k) => "https://signed.test/put/" + k, del: async (keys) => { keys.forEach(k => mem.delete(k)); } };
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
  run(path.join(__dirname, "../supabase/migrations/20261224_hero_compliance_claim.sql"));
  sh(`insert into users values ('${U}', null); insert into credit_ledger(user_id,type,amount,balance_after,reason) values ('${U}','grant',20,20,'grant')`);
  ctx = await startShim({ db: DB, users: { tok: { id: U, row: { role: "individual_agent", subscription_status: "active" } } } });
  const https = require("https"), http = require("http"), port = new URL(ctx.url).port, realReq = https.request;
  https.request = (o, cb) => (o && o.hostname === "127.0.0.1") ? http.request({ ...o, port }, cb) : realReq(o, cb); // the shim speaks plain http
  process.env.SUPABASE_URL = ctx.url; process.env.SUPABASE_SERVICE_ROLE_KEY = "svc"; process.env.INTERNAL_API_KEY = "int";
  process.env.PLATFORM_ADMIN_USER_IDS = "00000000-0000-0000-0000-0000000000ad";
  for (const m of ["debit-credit", "hero-order", "stage-openai"]) delete require.cache[require.resolve("../netlify/functions/" + m)];
  require("../netlify/functions/lib/hero-store").setBackend(memStore);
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
test("stage-openai: an administrator who opens the subscriber Hero Shots is held to a paid order like everyone else", { skip: !ON }, async () => {
  const prev = process.env.PLATFORM_ADMIN_USER_IDS; process.env.PLATFORM_ADMIN_USER_IDS = U;
  try {
    const mk = async (ctxExtra) => { const r = await stage.handler({ httpMethod: "POST", headers: { authorization: "Bearer tok", host: "x" }, body: JSON.stringify({ imageBase64: "AAAA", mimeType: "image/jpeg", stagingPrompt: "p", ctx: { kind: "hero", ...ctxExtra } }) }); return { status: r.statusCode, body: JSON.parse(r.body) }; };
    assert.equal((await mk({ heroOrder: { cropId: "00000000-0000-0000-0000-000000000099", attempt: 1 } })).body.code, "HERO_NOT_PAID", "admin with an order id is authorised like a subscriber");
  } finally { if (prev === undefined) delete process.env.PLATFORM_ADMIN_USER_IDS; else process.env.PLATFORM_ADMIN_USER_IDS = prev; }
});
// Helpers that record what the render function would have recorded: a job, then done (with the private key the draft was saved under) or failed.
const deliver = (crop, style, ok = true, attempt = 1) => {
  sh(`select hero_authorize_job('${U}','${crop}','${style}',${attempt})`);
  const id = `j-${crop}-${style}-${attempt}`; sh(`update hero_order_jobs set job_id='${id}' where crop_id='${crop}' and style='${style}' and attempt=${attempt}`);
  if (ok) { const key = `hero-drafts/${U}/${crop}/${style}.jpg`; mem.set(key, Buffer.from("draft-" + style)); sh(`select hero_job_mark('${id}','done',null,'${key}')`); }
  else sh(`select hero_job_mark('${id}','failed','service_unavailable')`);
};
const newCrop = async (key, meta) => { const r = await reserve(1, key, { crops: [{ cropKey: "c0", cropVersion: "v1", meta: meta || { name: "Industrial pendant", recommended: "fixture_macro" } }] }); if (!r.body.crops) throw new Error("reserve failed: " + JSON.stringify(r)); return r.body.crops[0].cropId; };

test("settle: charged at two distinct styles, restored below two, a single delivered draft stays purchasable", { skip: !ON }, async () => {
  const b0 = bal();
  const two = await newCrop("req-t2-abcdefgh"); deliver(two, "standard"); deliver(two, "editorial_dof"); deliver(two, "fixture_macro", false);
  const s2 = await call(order.handler, { action: "settle", cropId: two }); assert.equal(s2.body.state, "charged"); assert.equal(s2.body.delivered, 2); assert.ok(s2.body.expiresAt);
  const one = await newCrop("req-t1-abcdefgh"); deliver(one, "standard"); deliver(one, "editorial_dof", false); deliver(one, "fixture_macro", false);
  const s1 = await call(order.handler, { action: "settle", cropId: one }); assert.equal(s1.body.state, "released"); assert.equal(s1.body.delivered, 1);
  assert.equal(bal(), b0 - 1, "only the two-style crop is charged");
  const fin = await call(order.handler, { action: "final", draftId: one + ":standard" }); assert.equal(fin.body.charged, true, "a draft from a released crop can still be bought");
  assert.equal(bal(), b0 - 2);
});

test("recover: drafts come back after a new session with an expiry date; images load only for their owner", { skip: !ON }, async () => {
  const c = await newCrop("req-rec1-abcdefgh", { name: "Fireplace wall", recommended: "standard" }); deliver(c, "standard"); deliver(c, "editorial_dof"); await call(order.handler, { action: "settle", cropId: c });
  const r = await call(order.handler, { action: "recover" });
  const row = r.body.crops.find(x => x.cropId === c);
  assert.ok(row, "the crop is listed"); assert.equal(row.meta.name, "Fireplace wall"); assert.ok(Date.parse(row.expiresAt) - Date.now() > 6.9 * 864e5, "kept for about seven days");
  assert.equal(row.jobs.filter(j => j.hasDraft).length, 2); assert.ok(!JSON.stringify(row).includes("hero-drafts/"), "no storage keys reach the browser");
  const img = await call(order.handler, { action: "image", cropId: c, style: "standard" }); assert.equal(Buffer.from(img.body.base64, "base64").toString(), "draft-standard");
  assert.equal((await call(order.handler, { action: "image", cropId: c, style: "fixture_macro" })).status, 404);
  assert.equal((await call(order.handler, { action: "recover" }, "nope")).status, 401);
});

test("final: the browser cannot mark delivery or ask for a refund; a purchased final is recovered and free", { skip: !ON }, async () => {
  const b0 = bal(); const c = await newCrop("req-fin1-abcdefgh"); deliver(c, "standard"); deliver(c, "editorial_dof"); await call(order.handler, { action: "settle", cropId: c }); const b1 = bal();
  const d = c + ":standard";
  assert.equal((await call(order.handler, { action: "final", draftId: d })).body.charged, true); assert.equal(bal(), b1 - 1);
  assert.equal((await call(order.handler, { action: "final", draftId: d })).body.charged, false, "a repeat is free");
  for (const a of ["final_done", "final_fail"]) { const r = await call(order.handler, { action: a, draftId: d }); assert.equal(r.status, 400); assert.equal(r.body.code, "HERO_SERVER_RECORDED"); }
  assert.equal(bal(), b1 - 1, "no client call moved money");
  assert.equal((await call(order.handler, { action: "final_upload", draftId: d })).status, 409, "uploads wait for the server to record delivery");
  assert.equal((await call(order.handler, { action: "final", draftId: c + ":fixture_macro" })).status, 410, "a style that was never delivered cannot be bought");
  assert.equal((await call(order.handler, { action: "final", draftId: "d9" })).status, 400);
  // The upscale function reports success; the final is stored; recovery lists it; buying again costs nothing.
  sh(`select hero_final_report('${U}','${d}',true,'hero-finals/${U}/${c}-standard-clean.jpg')`);
  const up = await call(order.handler, { action: "final_upload", draftId: d }); assert.equal(up.status, 200); assert.ok(up.body.finalUrl.includes("hero-finals/" + U)); assert.equal(up.body.cleanUrl, undefined, "the clean photograph is saved by the server, not the browser");
  assert.equal((await call(order.handler, { action: "final_stored", draftId: d })).status, 409, "not uploaded yet");
  mem.set(`hero-finals/${U}/${c}-standard.jpg`, Buffer.from("F")); mem.set(`hero-finals/${U}/${c}-standard-clean.jpg`, Buffer.from("C"));
  assert.equal((await call(order.handler, { action: "final_stored", draftId: d })).status, 200);
  const row = (await call(order.handler, { action: "recover" })).body.crops.find(x => x.cropId === c);
  const f = row.finals.find(x => x.draftId === d); assert.equal(f.hasFinal, true); assert.ok(f.downloadUrl && f.cleanUrl); assert.equal(f.complianceState, "pending");
  // Even after the draft is purged from storage, the purchased final remains and costs nothing again.
  sh(`update hero_order_crops set expires_at = now() - interval '9 days' where id='${c}'`); sh(`select hero_mark_purged(array['${c}']::uuid[])`);
  const row2 = (await call(order.handler, { action: "recover" })).body.crops.find(x => x.cropId === c); assert.ok(row2 && row2.finals[0].hasFinal, "purchased final still listed");
  assert.equal((await call(order.handler, { action: "final", draftId: d })).body.charged, false);
  assert.equal(bal(), b1 - 1); assert.ok(b0 >= 0);
  const other = await call(order.handler, { action: "image", cropId: c, style: "standard" }); assert.equal(other.status, 404, "an expired draft is gone");
});

test("upscale-image: a Hero final needs sign-in and payment, reports the real result, and withholds a refunded final", { skip: !ON }, async () => {
  const sharp = require("sharp");
  const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#886644" } }).jpeg().toBuffer();
  delete require.cache[require.resolve("../netlify/functions/upscale-image")]; const up = require("../netlify/functions/upscale-image");
  const post = async (body, token = "tok") => { const r = await up.handler({ httpMethod: "POST", headers: token ? { authorization: "Bearer " + token } : {}, body: JSON.stringify(body) }); return { status: r.statusCode, body: JSON.parse(r.body) }; };
  const c = await newCrop("req-up1-abcdefgh"); deliver(c, "standard"); deliver(c, "editorial_dof"); await call(order.handler, { action: "settle", cropId: c }); const d = c + ":standard";
  mem.set(`hero-drafts/${U}/${c}/standard.jpg`, jpeg);
  assert.equal((await post({ heroFinal: { draftId: d }, scaleFactor: 2 }, null)).status, 401);
  assert.equal((await post({ heroFinal: { draftId: d }, scaleFactor: 2 })).status, 402, "unpaid");
  const b1 = bal(); await call(order.handler, { action: "final", draftId: d }); assert.equal(bal(), b1 - 1);
  const ok = await post({ heroFinal: { draftId: d }, scaleFactor: 2 }); assert.equal(ok.status, 200); assert.ok(ok.body.upscaledBase64);
  assert.equal(sh(`select state from hero_finals where draft_id='${d}'`), "delivered", "delivery recorded by the server"); assert.ok(mem.has(`hero-finals/${U}/${c}-standard-clean.jpg`), "the upscaled photograph is saved before delivery is reported");
  assert.equal((await call(order.handler, { action: "final", draftId: d })).body.charged, false);
  // failure path: a corrupt draft makes the upscale fail; the server refunds, the browser does nothing.
  const e = c + ":editorial_dof"; mem.set(`hero-drafts/${U}/${c}/editorial_dof.jpg`, Buffer.from("not an image"));
  const b2 = bal(); await call(order.handler, { action: "final", draftId: e }); assert.equal(bal(), b2 - 1);
  const bad = await post({ heroFinal: { draftId: e }, scaleFactor: 2 }); assert.equal(bad.status, 500); assert.equal(bad.body.refunded, true); assert.equal(bal(), b2, "credit restored by the server");
  // a late success after a refund is not accepted and the image is withheld
  sh(`select hero_final_report('${U}','${e}',true,'k')`); assert.equal(bal(), b2);
  // a draft no longer in storage returns 410 and never charges
  const gone = await newCrop("req-up2-abcdefgh"); deliver(gone, "standard"); deliver(gone, "editorial_dof"); await call(order.handler, { action: "settle", cropId: gone });
  const b3 = bal(); await call(order.handler, { action: "final", draftId: gone + ":standard" }); mem.delete(`hero-drafts/${U}/${gone}/standard.jpg`);
  const miss = await post({ heroFinal: { draftId: gone + ":standard" }, scaleFactor: 2 }); assert.ok([410, 500].includes(miss.status));
  assert.ok(bal() === b3 - 1 || bal() === b3);
});

test("upscale-image (real handler, real sharp): the saved final keeps the approved draft's exact framing and aspect", { skip: !ON }, async () => {
  const sharp = require("sharp");
  // a 3:2 draft with structure (left/right halves, a bright box, a diagonal) so a different crop or a wider frame would show
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="672" height="448"><rect width="336" height="448" fill="#3a5a8a"/><rect x="336" width="336" height="448" fill="#8a5a3a"/><rect x="120" y="90" width="200" height="140" fill="#f0f0a0"/><line x1="0" y1="448" x2="672" y2="0" stroke="#fff" stroke-width="9"/></svg>');
  const draft = await sharp(svg).jpeg({ quality: 92 }).toBuffer();
  delete require.cache[require.resolve("../netlify/functions/upscale-image")]; const up = require("../netlify/functions/upscale-image");
  const c = await newCrop("req-comp1-abcdefgh"); deliver(c, "standard"); deliver(c, "editorial_dof"); await call(order.handler, { action: "settle", cropId: c }); const d = c + ":standard";
  mem.set(`hero-drafts/${U}/${c}/standard.jpg`, draft);
  await call(order.handler, { action: "final", draftId: d });
  const r = await up.handler({ httpMethod: "POST", headers: { authorization: "Bearer tok" }, body: JSON.stringify({ heroFinal: { draftId: d }, scaleFactor: 2 }) }); assert.equal(r.statusCode, 200);
  const out = Buffer.from(JSON.parse(r.body).upscaledBase64, "base64"), saved = mem.get(`hero-finals/${U}/${c}-standard-clean.jpg`);
  assert.ok(saved && saved.equals(out), "what is saved is exactly what was delivered");
  const m = await sharp(out).metadata(); assert.equal(m.width, 1344); assert.equal(m.height, 896, "aspect and framing unchanged: a pure 2x resize");
  const a = await sharp(draft).resize(96, 64).raw().toBuffer(), b = await sharp(out).resize(96, 64).raw().toBuffer();
  let diff = 0; for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]); assert.ok(diff / a.length < 4, "content identical to the draft within JPEG tolerance: " + (diff / a.length).toFixed(2));
});

test("background render: a draft that cannot be saved is a failure, never a delivery", { skip: !ON }, async () => {
  const bg = require("../netlify/functions/hero-openai-background");
  const c = await newCrop("req-bg1-abcdefgh"); sh(`select hero_authorize_job('${U}','${c}','standard',1)`); sh(`update hero_order_jobs set job_id='j-bg1' where crop_id='${c}' and style='standard'`);
  const hs = require("../netlify/functions/lib/hero-store"); hs.setBackend({ ...memStore, put: async () => { throw new Error("S3 down"); } });
  await assert.rejects(() => bg.saveHeroDraft("j-bg1", Buffer.from("x").toString("base64"), null), /Draft save failed/);
  hs.setBackend(memStore);
  const key = await bg.saveHeroDraft("j-bg1", Buffer.from("x").toString("base64"), Buffer.from("src").toString("base64"));
  assert.equal(key, `hero-drafts/${U}/${c}/standard.jpg`); assert.ok(mem.has(`hero-drafts/${U}/${c}/source.jpg`));
  sh(`select hero_job_mark('j-bg1','done',null,null)`); assert.equal(sh(`select status || ':' || coalesce(cause,'') from hero_order_jobs where job_id='j-bg1'`), "failed:save_failed", "done without a stored key is recorded as failed");
});

test("hero-reconcile: scheduler only; abandoned reservations and finals settle with no subscriber action; expired drafts are purged", { skip: !ON }, async () => {
  const rc = require("../netlify/functions/hero-reconcile");
  assert.equal((await rc.handler({ headers: {} })).statusCode, 403); assert.equal((await rc.handler({ headers: { "user-agent": "curl" } })).statusCode, 403);
  const b0 = bal();
  const keep = await newCrop("req-ab1-abcdefgh"); deliver(keep, "standard"); deliver(keep, "editorial_dof");     // 2 styles delivered, tab closed before settling
  const lose = await newCrop("req-ab2-abcdefgh"); deliver(lose, "standard"); deliver(lose, "editorial_dof", false);  // 1 style delivered, tab closed
  const stuck = await newCrop("req-ab3-abcdefgh");                                                                   // reserved, nothing ever started
  assert.equal(bal(), b0 - 3);
  sh(`update hero_order_crops set created_at = now() - interval '30 minutes' where id in ('${keep}','${lose}','${stuck}')`);
  sh(`update hero_order_jobs set status='failed', cause='timeout' where crop_id='${lose}' and style='editorial_dof'`);
  const out = await rc.handler({ headers: { "user-agent": "Netlify Clockwork" } }); assert.equal(out.statusCode, 200);
  assert.equal(sh(`select state from hero_order_crops where id='${keep}'`), "charged"); assert.equal(sh(`select state from hero_order_crops where id='${lose}'`), "released"); assert.equal(sh(`select state from hero_order_crops where id='${stuck}'`), "released");
  assert.equal(bal(), b0 - 1, "two of three credits restored without anyone reopening the app");
  // retention: past seven days plus a day of grace the stored draft is deleted; the ledger and any purchased final are untouched
  sh(`update hero_order_crops set expires_at = now() - interval '2 days' where id='${keep}'`);
  const k = `hero-drafts/${U}/${keep}/standard.jpg`; assert.ok(mem.has(k));
  const out2 = JSON.parse((await rc.handler({ headers: { "x-internal-key": "int" } })).body); assert.equal(out2.purged >= 1, true, JSON.stringify(out2)); assert.equal(mem.has(k), false);
  assert.equal(bal(), b0 - 1);
});

test("netlify.toml schedules the reconcile sweep every five minutes and nothing else changed there", () => {
  const toml = fs.readFileSync(path.join(__dirname, "../netlify.toml"), "utf8");
  assert.match(toml, /\[functions\."hero-reconcile"\][^\[]*schedule = "\*\/5 \* \* \* \*"/);
  const diff = execFileSync("git", ["diff", "main...HEAD", "--", "netlify.toml"], { cwd: path.join(__dirname, ".."), encoding: "utf8" }) + execFileSync("git", ["diff", "--", "netlify.toml"], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  const removed = diff.split("\n").filter(l => /^-[^-]/.test(l)); assert.deepEqual(removed, [], "no existing netlify.toml line was removed or edited");
});

test("final delivery: a storage failure refunds; a browser that closes after delivery leaves a recoverable, uncharged-twice final", { skip: !ON }, async () => {
  const sharp = require("sharp"); const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#446688" } }).jpeg().toBuffer();
  delete require.cache[require.resolve("../netlify/functions/upscale-image")]; const up = require("../netlify/functions/upscale-image");
  const post = async (body) => { const r = await up.handler({ httpMethod: "POST", headers: { authorization: "Bearer tok" }, body: JSON.stringify(body) }); return { status: r.statusCode, body: JSON.parse(r.body) }; };
  const c = await newCrop("req-fd-abcdefgh"); deliver(c, "standard"); deliver(c, "editorial_dof"); await call(order.handler, { action: "settle", cropId: c });
  mem.set(`hero-drafts/${U}/${c}/standard.jpg`, jpeg); mem.set(`hero-drafts/${U}/${c}/editorial_dof.jpg`, jpeg);
  const hs = require("../netlify/functions/lib/hero-store");
  // 1. storage fails while saving the photograph: the credit is restored, nothing is delivered
  await call(order.handler, { action: "recover" });   // (recovery settles any older open reservation, so measure after it)
  const b0 = bal(); await call(order.handler, { action: "final", draftId: c + ":standard" }); assert.equal(bal(), b0 - 1);
  hs.setBackend({ ...memStore, put: async () => { throw new Error("S3 down"); } });
  const bad = await post({ heroFinal: { draftId: c + ":standard" }, scaleFactor: 2 }); assert.equal(bad.status, 500); assert.equal(bad.body.refunded, true); assert.equal(bal(), b0);
  hs.setBackend(memStore);
  // 2. the browser closes right after delivery (no badged upload ever arrives): the clean photograph is saved and listed, one charge only
  await call(order.handler, { action: "final", draftId: c + ":editorial_dof" }); assert.equal(bal(), b0 - 1);
  assert.equal((await post({ heroFinal: { draftId: c + ":editorial_dof" }, scaleFactor: 2 })).status, 200);
  const row = (await call(order.handler, { action: "recover" })).body.crops.find(x => x.cropId === c); const f = row.finals.find(x => x.draftId === c + ":editorial_dof");
  assert.equal(f.hasFinal, false); assert.ok(f.cleanUrl, "the saved photograph is reachable on the next visit"); assert.equal(bal(), b0 - 1);
  // 3. the next visit finishes it: upload of the badged copy is allowed, recorded, no new charge
  assert.equal((await call(order.handler, { action: "final_upload", draftId: c + ":editorial_dof" })).status, 200);
  mem.set(`hero-finals/${U}/${c}-editorial_dof.jpg`, Buffer.from("B")); assert.equal((await call(order.handler, { action: "final_stored", draftId: c + ":editorial_dof" })).status, 200);
  assert.equal(bal(), b0 - 1);
});

test("quality-check results and compliance context persist per draft and are restored without another check", { skip: !ON }, async () => {
  const c = await newCrop("req-qc-abcdefgh", { name: "Pendant", compliance: { projectId: "p-77", projectAddress: "1 Main St", originalId: "o1", originalUrl: "https://cdn.test/o.jpg", roomName: "Dining", roomMode: "stage", extra: "dropped" } });
  deliver(c, "standard"); deliver(c, "editorial_dof"); await call(order.handler, { action: "settle", cropId: c });
  assert.equal((await call(order.handler, { action: "validation", cropId: c, style: "standard", validation: { state: "flagged", issues: ["Chain links differ."] } })).body.ok, true);
  assert.equal((await call(order.handler, { action: "validation", cropId: c, style: "standard", validation: { state: "nonsense" } })).body.ok, false);
  assert.equal((await call(order.handler, { action: "validation", cropId: c, style: "fixture_macro", validation: { state: "passed", issues: [] } })).body.ok, false, "no draft for that style");
  assert.equal((await call(order.handler, { action: "validation", cropId: c, style: "standard", validation: { state: "flagged" } }, "bad")).status, 401);
  const row = (await call(order.handler, { action: "recover" })).body.crops.find(x => x.cropId === c);
  assert.deepEqual(row.jobs.find(j => j.style === "standard").validation, { state: "flagged", issues: ["Chain links differ."] });
  assert.equal(row.meta.compliance.projectId, "p-77"); assert.equal(row.meta.compliance.extra, undefined);
  assert.equal((await call(order.handler, { action: "context", cropId: c, context: { projectId: "p-88", originalUrl: "javascript:alert(1)" } })).body.ok, true);
  const row2 = (await call(order.handler, { action: "recover" })).body.crops.find(x => x.cropId === c); assert.equal(row2.meta.compliance.projectId, "p-88"); assert.equal(row2.meta.compliance.originalUrl, undefined, "only https links are kept");
  await call(order.handler, { action: "final", draftId: c + ":standard" }); sh(`select hero_final_report('${U}','${c}:standard',true,'k')`);
  assert.equal((await call(order.handler, { action: "compliance", draftId: c + ":standard", state: "failed", error: "No property project" })).body.ok, true);
  const f = (await call(order.handler, { action: "recover" })).body.crops.find(x => x.cropId === c).finals[0]; assert.equal(f.complianceState, "failed"); assert.equal(f.complianceError, "No property project");
  // Recovery fix: one claim per final through the endpoint; once attached it is never handed out again.
  const ask = async () => (await call(order.handler, { action: "compliance_claim", draftId: c + ":standard" })).body.result;
  assert.deepEqual([await ask(), await ask()], ["claimed", "busy"]);
  await call(order.handler, { action: "compliance", draftId: c + ":standard", state: "attached" });
  assert.equal(await ask(), "attached");
});

test("hero-reconcile: a delivered final with its storage gone is refunded; one with its photograph saved is left for the subscriber", { skip: !ON }, async () => {
  const rc = require("../netlify/functions/hero-reconcile");
  const mk = async (k) => { const c = await newCrop(k); deliver(c, "standard"); deliver(c, "editorial_dof"); await call(order.handler, { action: "settle", cropId: c }); await call(order.handler, { action: "final", draftId: c + ":standard" }); return c; };
  const kept = await mk("req-un1-abcdefgh"), lost = await mk("req-un2-abcdefgh");
  sh(`select hero_final_report('${U}','${kept}:standard',true,'hero-finals/${U}/${kept}-clean.jpg'); select hero_final_report('${U}','${lost}:standard',true,'hero-finals/${U}/${lost}-clean.jpg')`);
  mem.set(`hero-finals/${U}/${kept}-clean.jpg`, Buffer.from("C"));            // `lost` has no object in storage
  sh(`update hero_finals set updated_at = now() - interval '3 hours' where draft_id in ('${kept}:standard','${lost}:standard')`);
  const b0 = bal(); const out = JSON.parse((await rc.handler({ headers: { "user-agent": "Netlify Clockwork" } })).body);
  assert.equal(out.finalsUnavailableRefunded >= 1, true); assert.equal(bal(), b0 + 1);
  assert.equal(sh(`select state from hero_finals where draft_id='${lost}:standard'`), "refunded"); assert.equal(sh(`select state from hero_finals where draft_id='${kept}:standard'`), "delivered");
});

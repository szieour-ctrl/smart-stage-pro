// UX-001 Phase 2, end to end: Netlify functions -> the Railway stored-file route -> back, against a REAL local Postgres and an in-memory
// private store served over local HTTP. The correction engine itself is NOT exercised: a stand-in returns a marked copy of its input.
// Run with UX001_TEST_PG=1 and PGHOST/PGPORT/PGUSER, with the render repo checked out beside this one. Skipped otherwise.
"use strict";
const test = require("node:test"), assert = require("node:assert");
const { execFileSync } = require("child_process"), path = require("path"), fs = require("fs"), http = require("http"), crypto = require("crypto");
const RENDER = process.env.SSPP_RENDER_DIR || path.join(__dirname, "../../smart-stage-pro-plus-render");
const ON = !!process.env.UX001_TEST_PG && fs.existsSync(path.join(RENDER, "src/lib/storedCorrect.js"));
const { startShim } = require("./helpers/pg-shim");
const sc = require("../netlify/functions/lib/sc-stored");

const DB = "ux001_node_" + process.pid, SECRET = "test-railway-secret";
const A = "00000000-0000-0000-0000-0000000000a1", B = "00000000-0000-0000-0000-0000000000b1";
const LA = "10000000-0000-0000-0000-0000000000a1", LB = "10000000-0000-0000-0000-0000000000b1";
const sh = (sql) => execFileSync("psql", ["-q", "-t", "-A", "-d", DB, "-v", "ON_ERROR_STOP=1", "-c", sql], { encoding: "utf8" }).trim();
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const mem = new Map();
let ctx, base, servers = [], engine, railway, mode = { engine: "ok", railway: "up" }, engineInputs = [], lastDispatch = null, lastReport = null, reportStatuses = [];
let runFn, reportFn, assetFn, sharp;

const listen = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => { servers.push(s); r("http://127.0.0.1:" + s.address().port); }); });
const read = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
const call = async (h, body, token = "tokA") => { const r = await h({ httpMethod: "POST", headers: token ? { authorization: "Bearer " + token } : {}, body: JSON.stringify(body) }); return { status: r.statusCode, body: JSON.parse(r.body) }; };
const counter = () => sh(`select coalesce((select total_corrections||' '||credits_charged from smart_correct_usage where user_id='${A}'),'0 0')`);
const balance = () => Number(sh(`select balance_after from credit_ledger where user_id='${A}' order by created_at desc,id desc limit 1`));
const settle = async () => { await new Promise((r) => setTimeout(r, 50)); await railway.drain(); };
let n = 0;
async function photo(user, listing, { format = "jpeg", width = 1600, token = "tokA", kind = "source_original" } = {}) {
  const i = ++n;
  const bytes = await sharp({ create: { width, height: Math.round(width * 0.75), channels: 3, background: { r: (i * 37) % 255, g: 120, b: (i * 91) % 255 } } })[format]().toBuffer();
  const spec = { listingId: listing, kind, sha256: sha(bytes), bytes: bytes.length, mime: "image/" + format, filename: `IMG_${i}.${format}`, room: "Kitchen", width, height: Math.round(width * 0.75) };
  const init = await call(assetFn, { ...spec, action: "init" }, token); assert.equal(init.status, 200, JSON.stringify(init.body));
  await fetch(init.body.uploads.native.url, { method: "PUT", body: bytes });
  const done = await call(assetFn, { ...spec, action: "complete", uploadId: init.body.uploadId }, token); assert.equal(done.status, 200, JSON.stringify(done.body));
  return { id: done.body.assetId, bytes };
}
const start = (assetIds, extra = {}, token = "tokA") => call(runFn, { action: "start", listingId: LA, assetIds, requestKey: "rk-" + crypto.randomBytes(8).toString("hex"), ...extra }, token);
const library = async (token = "tokA", listingId = LA) => (await call(assetFn, { action: "library", listingId }, token)).body;
const runOf = async (runId) => (await library()).runs.find((r) => r.runId === runId);
const report = (body, { secret = SECRET, ts = Date.now(), raw, signRaw } = {}) => {
  const text = raw || JSON.stringify(body);
  return reportFn({ httpMethod: "POST", headers: { "x-sc-timestamp": String(ts), "x-sc-signature": sc.sign(secret, "report", ts, signRaw || text) }, body: text });
};

test.before(async () => {
  if (!ON) return;
  sharp = require(path.join(RENDER, "node_modules/sharp"));
  const express = require(path.join(RENDER, "node_modules/express"));
  const { createStoredCorrect } = require(path.join(RENDER, "src/lib/storedCorrect"));
  execFileSync("psql", ["-q", "-d", "postgres", "-c", `create database ${DB}`]);
  const file = (f) => execFileSync("psql", ["-q", "-d", DB, "-v", "ON_ERROR_STOP=1", "-f", path.join(__dirname, f)], { stdio: "pipe" });
  file("sql/ux001_phase2_schema_stub.sql");
  for (const m of ["20261221_gap001_listing_asset_registry", "20261222_gap001b_disclosure_original", "20261223_ux001_phase2_smart_correct"]) file(`../supabase/migrations/${m}.sql`);
  sh(`insert into users(id) values ('${A}'),('${B}'); insert into listings(id,address,user_id,slug) values ('${LA}','2525 Demo St','${A}','a'),('${LB}','2525 Demo St','${B}','b');
      select listing_registry_activate('${LA}'); select listing_registry_activate('${LB}');
      insert into credit_ledger(user_id,type,amount,balance_after) values ('${A}','bonus',10,10),('${B}','bonus',10,10)`);
  ctx = await startShim({ db: DB, users: { tokA: { id: A, row: { role: "individual_agent", subscription_status: "active" } }, tokB: { id: B, row: { role: "individual_agent", subscription_status: "active" } } } });

  const s3 = await listen(async (req, res) => {
    const key = decodeURIComponent(req.url.split("?")[0].slice(4));
    if (req.method === "PUT") { mem.set(key, await read(req)); return res.end(); }
    if (!mem.has(key)) { res.statusCode = 404; return res.end(); }
    res.end(mem.get(key));
  });
  require("../netlify/functions/lib/hero-store").setBackend({
    put: async (k, b) => { mem.set(k, Buffer.from(b)); }, get: async (k) => { if (!mem.has(k)) throw new Error("no such key"); return mem.get(k); },
    exists: async (k) => mem.has(k), head: async (k) => (mem.has(k) ? { size: mem.get(k).length, sha256hex: null } : null),
    getRange: async (k, a, b) => mem.get(k).slice(a, b + 1), copy: async (a, b) => { mem.set(b, mem.get(a)); }, del: async (keys) => keys.forEach((k) => mem.delete(k)),
    signedGet: async (k, secs, dl) => `${s3}/s3/${k}${dl ? "?dl=" + encodeURIComponent(dl) : ""}`, signedPut: async (k) => `${s3}/s3/${k}`,
  });

  engine = async ({ id, imageBase64 }) => {
    engineInputs.push(Buffer.from(imageBase64, "base64"));
    if (mode.engine === "fail") return { id, status: "error", error: "engine said no" };
    if (mode.engine === "unchanged") return { id, status: "done", correctedBase64: imageBase64, modulesApplied: ["needs_manual_review"] };
    const input = Buffer.from(imageBase64, "base64"), png = input[0] === 0x89;
    const out = await sharp(input).modulate({ brightness: 1.1 })[png ? "png" : "jpeg"]().toBuffer();
    return { id, status: "done", correctedBase64: out.toString("base64"), modulesApplied: ["white_balance"], modulesSkipped: [] };
  };
  const app = express();
  app.use((req, res, next) => { if (mode.railway === "down") { res.statusCode = 503; return res.end(); } if (req.path === "/correct-stored") { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => { lastDispatch = { headers: req.headers, body: Buffer.concat(c).toString() }; }); } next(); });
  railway = createStoredCorrect({ correctOneImage: (i) => engine(i), secret: () => SECRET, storageHosts: ["127.0.0.1"], callbackHosts: ["127.0.0.1"], allowHttp: true, retryMs: [0, 10, 10], log: { error() {} }, sharp });
  railway.mount(app);
  const railwayUrl = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => { servers.push(s); r("http://127.0.0.1:" + s.address().port); }); });
  base = await listen(async (req, res) => {
    const body = (await read(req)).toString(); lastReport = { headers: req.headers, body };
    const r = await reportFn({ httpMethod: req.method, headers: req.headers, body }); reportStatuses.push(r.statusCode);
    res.statusCode = r.statusCode; res.end(r.body);
  });

  const https = require("https"), port = new URL(ctx.url).port, realReq = https.request;
  https.request = (o, cb) => (o && o.hostname === "127.0.0.1") ? http.request({ ...o, port }, cb) : realReq(o, cb);
  Object.assign(process.env, { SUPABASE_URL: ctx.url, SUPABASE_SERVICE_ROLE_KEY: "svc", INTERNAL_API_KEY: "int", RAILWAY_SECRET: SECRET, RAILWAY_SMART_CORRECT_URL: railwayUrl, URL: base });
  delete process.env.RAILWAY_SMART_CORRECT_UPLOAD_URL;
  runFn = require("../netlify/functions/smart-correct-run").handler;
  reportFn = require("../netlify/functions/smart-correct-report").handler;
  assetFn = require("../netlify/functions/listing-asset").handler;
});
test.after(() => { if (!ON) return; ctx && ctx.server.close(); servers.forEach((s) => s.close()); try { execFileSync("psql", ["-q", "-d", "postgres", "-c", `drop database ${DB} with (force)`]); } catch {} });

const T = (name, fn) => test(name, { skip: !ON }, fn);

T("a batch runs on the stored uploads, saves private drafts, counts once each, and approval makes Camera Ready versions", async () => {
  const jpg = await photo(A, LA), png = await photo(A, LA, { format: "png", width: 3600 });
  engineInputs = [];
  const r = await start([jpg.id, png.id]); assert.equal(r.status, 202, JSON.stringify(r.body));
  await settle();
  assert.equal(engineInputs.length, 2); assert.ok(engineInputs.some((b) => b.equals(jpg.bytes)) && engineInputs.some((b) => b.equals(png.bytes)), "the engine received the stored uploads byte for byte");
  let lib = await library();
  assert.deepEqual(lib.runs.map((x) => x.state), ["ready", "ready"]); assert.equal(counter(), "2 0");
  assert.equal(lib.assets.length, 2, "drafts are not in the photo library");
  const pngRun = lib.runs.find((x) => x.sourceAssetId === png.id), jpgRun = lib.runs.find((x) => x.sourceAssetId === jpg.id);
  assert.match(pngRun.downloadUrl, /download\.jpg/); assert.match(jpgRun.downloadUrl, /result\.jpg/); assert.match(pngRun.processingUrl, /proc\.jpg/);
  assert.ok(![...mem.keys()].some((k) => k.includes("/_incoming/")), "scratch uploads are removed");

  const ok = await call(runFn, { action: "decide", runId: jpgRun.runId, decision: "approve" }); assert.equal(ok.status, 200, JSON.stringify(ok.body));
  await call(runFn, { action: "decide", runId: jpgRun.runId, decision: "approve" });
  lib = await library();
  const version = lib.assets.find((x) => x.assetId === ok.body.assetId);
  assert.equal(version.kind, "camera_ready"); assert.equal(version.corrected, true); assert.equal(version.parentAssetId, jpg.id);
  assert.equal(lib.assets.length, 3); assert.equal(counter(), "2 0", "review and approval cost nothing");
  const original = Buffer.from(await (await fetch(lib.assets.find((x) => x.assetId === jpg.id).nativeUrl)).arrayBuffer());
  assert.ok(original.equals(jpg.bytes), "the upload is unchanged");
  const picked = await call(assetFn, { action: "pick", listingId: LA, assetId: version.assetId }); assert.equal(picked.status, 200);
  assert.ok(Buffer.from(picked.body.data, "base64").length > 1000);
  const frames = (await call(assetFn, { action: "list", listingId: LA })).body.frames;
  assert.deepEqual(frames.map((f) => f.assetId).sort(), lib.assets.map((x) => x.assetId).sort(), "video and Reel frames keep taking uploaded photos, and the Camera Ready version");
  const gallery = (await call(assetFn, { action: "gallery" })).body.assets; assert.deepEqual(gallery.map((x) => x.assetId), [version.assetId]);
  assert.equal((await call(assetFn, { action: "gallery" }, "tokB")).body.assets.length, 0);
});

T("five corrections use one Image; a repeated request or a double click never runs or counts twice", async () => {
  const ids = []; for (let i = 0; i < 3; i++) ids.push((await photo(A, LA)).id);
  engineInputs = [];
  const key = "rk-double-click-1";
  const both = await Promise.all([start(ids, { requestKey: key }), start(ids, { requestKey: key })]);
  assert.ok(both.every((x) => x.status === 202)); await settle();
  assert.equal(engineInputs.length, 3); assert.equal(counter(), "5 1"); assert.equal(balance(), 9);
  assert.equal(sh(`select count(*) from credit_ledger where reason='smart_correct_batch'`), "1");
});

T("replayed, forged, altered, expired and unsigned messages change nothing", async () => {
  const p = await photo(A, LA);
  const r = await start([p.id]); await settle();
  const before = counter(), sent = lastDispatch, rep = lastReport, runs = engineInputs.length;
  const railwayUrl = process.env.RAILWAY_SMART_CORRECT_URL + "/correct-stored";
  const replay = await fetch(railwayUrl, { method: "POST", headers: { "content-type": "application/json", "x-sc-timestamp": sent.headers["x-sc-timestamp"], "x-sc-signature": sent.headers["x-sc-signature"] }, body: sent.body });
  assert.deepEqual(await replay.json(), { accepted: 0 }); await settle(); assert.equal(engineInputs.length, runs);
  assert.equal((await fetch(railwayUrl, { method: "POST", headers: { "content-type": "application/json" }, body: sent.body })).status, 401);
  const again = await reportFn({ httpMethod: "POST", headers: rep.headers, body: rep.body }); assert.equal(JSON.parse(again.body).duplicate, true);
  const body = JSON.parse(rep.body);
  assert.equal((await report(body, { secret: "wrong" })).statusCode, 401);
  assert.equal((await report(body, { ts: Date.now() - 6 * 60 * 1000 })).statusCode, 401);
  assert.equal((await report(body, { raw: rep.body.replace('"ok":true', '"ok":false'), signRaw: rep.body })).statusCode, 401);
  const ts = Date.now(), legacy = crypto.createHmac("sha256", SECRET).update(`report.${ts}.${sha(rep.body)}`).digest("hex");   // signed with the raw secret, as browser tokens are
  assert.equal((await reportFn({ httpMethod: "POST", headers: { "x-sc-timestamp": String(ts), "x-sc-signature": legacy }, body: rep.body })).statusCode, 401);
  assert.equal(counter(), before); assert.equal((await runOf(r.body.runs[0].runId)).state, "ready");
});

T("a result that is not what was reported is refused: nothing saved, counted or charged", async () => {
  const p = await photo(A, LA), before = counter();
  const real = engine; engine = () => new Promise(() => {});   // hold the run open
  const r = await start([p.id]); const runId = r.body.runs[0].runId; engine = real;
  const key = sh(`select result_key from smart_correct_runs where id='${runId}'`);
  mem.set(sc.incoming(key), Buffer.from(p.bytes));
  const res = await report({ runId, ok: true, resultSha256: "0".repeat(64), width: 10, height: 10 });
  assert.equal(res.statusCode, 422); assert.equal(counter(), before); assert.equal((await runOf(runId)).state, "failed"); assert.ok(!mem.has(key));
});

T("engine failure, engine unreachable and a temporary save failure", async () => {
  const p = await photo(A, LA), before = counter();
  mode.engine = "fail"; let r = await start([p.id]); await new Promise((x) => setTimeout(x, 200)); mode.engine = "ok";
  assert.equal((await runOf(r.body.runs[0].runId)).state, "failed"); assert.equal(counter(), before);
  mode.railway = "down"; r = await start([p.id]); mode.railway = "up";
  assert.equal(r.status, 502); assert.equal(counter(), before); assert.equal(sh(`select count(*) from smart_correct_runs where state='running' and source_asset_id='${p.id}'`), "0");
  let failures = 1; ctx.server.failRpc = (fn) => fn === "sc_run_complete" && failures-- > 0; reportStatuses = [];
  const q = await photo(A, LA); r = await start([q.id]); await new Promise((x) => setTimeout(x, 800)); ctx.server.failRpc = null;
  assert.deepEqual(reportStatuses, [503, 200], "the engine reports again after a temporary failure");
  assert.equal((await runOf(r.body.runs[0].runId)).state, "ready");
  assert.equal(counter().split(" ")[0], String(+before.split(" ")[0] + 1));
});

T("an unchanged result counts as before and approving it reuses the upload", async () => {
  const p = await photo(A, LA), before = +counter().split(" ")[0];
  mode.engine = "unchanged"; const r = await start([p.id]); await settle(); mode.engine = "ok";
  const run = await runOf(r.body.runs[0].runId); assert.equal(run.unchanged, true); assert.equal(+counter().split(" ")[0], before + 1);
  const d = await call(runFn, { action: "decide", runId: run.runId, decision: "approve" }); assert.equal(d.body.assetId, p.id);
});

T("another account, a signed-out caller and an unaffordable batch are refused", async () => {
  const p = await photo(A, LA), mine = await photo(B, LB, { token: "tokB" }), before = counter(), engineCalls = engineInputs.length;
  assert.equal((await start([p.id], {}, "tokB")).status, 403);
  assert.equal((await start([mine.id])).body.code, "NOT_ELIGIBLE");
  const runId = sh(`select id from smart_correct_runs where user_id='${A}' and state='ready' limit 1`);
  assert.equal((await call(runFn, { action: "decide", runId, decision: "approve" }, "tokB")).status, 403);
  for (const action of ["library", "pick", "relabel"]) assert.equal((await call(assetFn, { action, listingId: LA, assetId: p.id, associationId: p.id }, "tokB")).status, 403, action);
  for (const [fn, b] of [[runFn, { action: "start" }], [assetFn, { action: "library", listingId: LA }]]) assert.equal((await call(fn, b, null)).status, 401);
  const bal = balance();
  sh(`insert into credit_ledger(user_id,type,amount,balance_after) values ('${A}','usage',-${bal},0); update smart_correct_usage set total_corrections = credits_charged*5 + 4 where user_id='${A}'`);
  const r = await start([p.id]); assert.equal(r.status, 402); assert.equal(r.body.code, "NO_CREDITS");
  const quote = (await call(runFn, { action: "quote", count: 1 })).body; assert.equal(quote.sufficient, false); assert.equal(quote.owed, 1);
  assert.equal(engineInputs.length, engineCalls, "nothing was sent to the engine");
  sh(`insert into credit_ledger(user_id,type,amount,balance_after) values ('${A}','bonus',${bal},${bal})`);
});

T("floor plans stay private references; a HEIC file is kept exactly as uploaded", async () => {
  const p = await photo(A, LA);
  const row = (await library()).assets.find((x) => x.assetId === p.id);
  assert.equal((await call(assetFn, { action: "relabel", listingId: LA, associationId: row.associationId, label: "Main level", space: "Floor Plan" })).status, 200);
  assert.equal((await start([p.id])).body.code, "NOT_ELIGIBLE");
  assert.equal((await call(assetFn, { action: "pick", listingId: LA, assetId: p.id })).body.code, "NOT_ELIGIBLE");
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), crypto.randomBytes(500)]);
  const spec = { listingId: LA, assetId: p.id, sha256: sha(heic), bytes: heic.length };
  const init = await call(assetFn, { action: "as_uploaded_init", ...spec });
  await fetch(init.body.upload.url, { method: "PUT", body: heic });
  assert.equal((await call(assetFn, { action: "as_uploaded_complete", ...spec, uploadId: init.body.uploadId })).status, 200);
  const url = (await library()).assets.find((x) => x.assetId === p.id).asUploadedUrl;
  assert.ok(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(heic));
});

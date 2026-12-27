// Forward-looking Hero Shot lineage: the originating photograph travels with every new composition. Offline: no network, no paid calls.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const nodeCrypto = require("crypto");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const html = read("index.html");
const between = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return html.slice(i, j); };

const USER = "owner-1", OTHER = "owner-2", PID = "proj-1", LISTING = "99999999-0000-4000-8000-000000000001";
const ROOT = "aaaaaaaa-0000-4000-8000-000000000001", FOREIGN = "bbbbbbbb-0000-4000-8000-000000000002", ELSEWHERE = "cccccccc-0000-4000-8000-000000000003";
const CROP = "11111111-2222-4333-8444-555555555555", DRAFT = CROP + ":editorial_dof";
const SHA = "a".repeat(64);
const HOST = "https://b.s3.r.amazonaws.com/";

process.env.S3_BUCKET_NAME = "b"; process.env.S3_REGION = "r";

// ── stubs for the REST reads the server makes ──────────────────────────────────────────────────────
function stubAuth(db) {
  const p = require.resolve("../netlify/functions/lib/hero-auth");
  require.cache[p] = { id: p, filename: p, loaded: true, exports: { authUser: async () => ({ id: USER }), getJson: async (q) => {
    const has = (s) => q.includes(s);
    if (q.startsWith("/rest/v1/listings?")) return { status: 200, body: has(`user_id=eq.${USER}`) && has(`project_id=eq.${PID}`) ? [{ id: LISTING, slug: "one-test" }] : [] };
    if (q.startsWith("/rest/v1/media_assets?id=")) { const id = q.match(/id=eq\.([0-9a-f-]+)/)[1]; return { status: 200, body: (db.assets[id] || {}).owner === USER && has(`owner_user_id=eq.${USER}`) ? [{ id }] : [] }; }
    if (q.startsWith("/rest/v1/media_assets?s3_key=")) { const k = decodeURIComponent(q.match(/s3_key=eq\.([^&]+)/)[1]); return { status: 200, body: db.keys.includes(k) ? [{ id: "k" }] : [] }; }
    if (q.startsWith("/rest/v1/listing_assets?")) { const id = q.match(/asset_id=eq\.([0-9a-f-]+)/)[1]; return { status: 200, body: (db.assets[id] || {}).listing === LISTING ? [{ id: "l" }] : [] }; }
    if (q.startsWith("/rest/v1/hero_order_crops?")) { const id = q.match(/id=eq\.([0-9a-f-]+)/)[1]; return { status: 200, body: has(`user_id=eq.${USER}`) && db.crops[id] ? [{ meta: { compliance: db.crops[id] } }] : [] }; }
    return { status: 404, body: null };
  } } };
  delete require.cache[require.resolve("../netlify/functions/lib/hero-lineage")];
  return require("../netlify/functions/lib/hero-lineage");
}
const newDb = () => ({ assets: { [ROOT]: { owner: USER, listing: LISTING }, [FOREIGN]: { owner: OTHER, listing: LISTING }, [ELSEWHERE]: { owner: USER, listing: "other" } }, keys: ["listings/one-test/originals/kitchen-01.jpg"], crops: {} });

test("reserve keeps only this user's photos on this listing; pending references stay", async () => {
  const lineage = stubAuth(newDb());
  const crop = (originalAssetId, parentAssetId) => ({ meta: { compliance: { projectId: PID, lineage: 1, originalAssetId, parentAssetId, originalSha: SHA, originalRef: SHA } } });
  const out = await lineage.verifyCrops(USER, [crop(ROOT, ROOT), crop(FOREIGN, ELSEWHERE)]);
  assert.deepStrictEqual([out[0].meta.compliance.originalAssetId, out[0].meta.compliance.parentAssetId], [ROOT, ROOT]);
  assert.deepStrictEqual(Object.keys(out[1].meta.compliance).sort(), ["lineage", "originalRef", "originalSha", "projectId"]);
});

test("the stored context keeps the lineage fields", () => {
  const { heroCompliance } = require("../netlify/functions/lib/hero-credit-rules");
  const o = heroCompliance({ projectId: PID, lineage: 1, originalAssetId: ROOT, parentAssetId: ELSEWHERE, originalSha: SHA, originalRef: SHA, parentIsOriginal: true, roomName: "Kitchen" });
  assert.deepStrictEqual([o.originalAssetId, o.parentAssetId, o.originalSha, o.originalRef, o.parentIsOriginal, o.lineage], [ROOT, ELSEWHERE, SHA, SHA, true, 1]);
  const old = heroCompliance({ projectId: PID, originalAssetId: ROOT, parentAssetId: ROOT });
  assert.ok(!("originalAssetId" in old) && !("lineage" in old)); assert.strictEqual(old.parentAssetId, ROOT);   // already recorded by the released code
});

test("a later context update cannot add, change or drop a composition's lineage", () => {
  const lineage = stubAuth(newDb());
  const kept = lineage.keepLineage({ lineage: 1, originalAssetId: ROOT, originalRef: SHA }, { originalAssetId: FOREIGN, roomName: "K", originalUrl: "u" });
  assert.deepStrictEqual([kept.originalAssetId, kept.originalRef, kept.originalUrl], [ROOT, SHA, undefined]);   // nothing is added later
  const old = lineage.keepLineage({ projectId: PID }, { lineage: 1, originalAssetId: ROOT, parentAssetId: ROOT, originalUrl: "u", roomName: "K" });
  assert.deepStrictEqual(Object.keys(old).sort(), ["roomName"]);
  assert.strictEqual(lineage.keepLineage({ parentAssetId: ROOT }, { parentAssetId: FOREIGN }).parentAssetId, ROOT);
});

test("an original URL is accepted only from this listing's own originals", async () => {
  const lineage = stubAuth(newDb());
  assert.ok(await lineage.verifiedOriginalUrl(USER, PID, HOST + "listings/one-test/originals/kitchen-01.jpg"));
  assert.ok(await lineage.verifiedOriginalUrl(USER, PID, HOST + `smart-stage-originals/${PID}/x.jpg`));
  for (const bad of ["listings/someone-else/originals/kitchen-01.jpg", "listings/one-test/finals/kitchen-01.jpg", "listings/one-test/originals/unregistered.jpg", "smart-stage-originals/other-project/x.jpg"])
    assert.strictEqual(await lineage.verifiedOriginalUrl(USER, PID, HOST + bad), null, bad);
  assert.strictEqual(await lineage.verifiedOriginalUrl(USER, PID, "https://elsewhere.example/x.jpg"), null);
});

// ── page: the module that travels with a session ───────────────────────────────────────────────────
const b64 = (s) => Buffer.from("\xff\xd8\xff" + s, "latin1").toString("base64");
const CAMERA = b64("camera original"), CORRECTED = b64("smart corrected"), STAGED = b64("staged image");
const sha = (s) => nodeCrypto.createHash("sha256").update(Buffer.from(s, "base64")).digest("hex");

function page({ storage = new Map(), published = [] } = {}) {
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, Uint8Array, String, atob, btoa, setTimeout, Promise, Map, WeakMap,
    crypto: nodeCrypto.webcrypto, compressImageForUpload: async (base64, mimeType) => ({ base64, mimeType }),
    fetch: async (url, o = {}) => {
      const u = String(url);
      if (u.startsWith("put:")) { storage.set(u.slice(4), Buffer.from(o.body)); return { ok: true }; }
      if (u.startsWith("get:")) return { ok: true, arrayBuffer: async () => new Uint8Array(storage.get(u.slice(4))).buffer };
      if (u.includes("upload-original")) { published.push(JSON.parse(o.body).imageBase64); return { ok: true, status: 200, json: async () => ({ publicUrl: HOST + `smart-stage-originals/${PID}/${published.length}.jpg` }) }; }
      throw new Error("unexpected " + u);
    },
  };
  ctx.window = ctx; ctx.records = {};
  ctx.HeroSub = { post: async (action, body) => {
    if (action === "original_upload") return { ok: true, data: storage.has(body.sha) ? { exists: true } : { url: "put:" + body.sha, headers: {} } };
    if (action === "original") { const c = ctx.records[body.cropId]; return c && storage.has(c.originalRef) ? { ok: true, data: { url: "get:" + c.originalRef } } : { ok: false, data: {} }; }
    return { ok: false, data: {} };
  } };
  vm.createContext(ctx); vm.runInContext(read("hero-original.js"), ctx);
  return { H: ctx.HeroOriginal, ctx, storage, published };
}

test("fresh composition: library photo is carried as root and, when cropped directly, as parent", async () => {
  const { H } = page(); const orig = { base64: CAMERA, savedAssetId: ROOT, sourceSha: sha(CAMERA) };
  await H.prepare(orig);
  const c = H.context(orig, CAMERA);
  assert.deepStrictEqual([c.originalAssetId, c.originalSha, c.parentIsOriginal], [ROOT, sha(CAMERA), true]);
  assert.strictEqual(H.context(orig, STAGED).parentIsOriginal, false);   // immediate source differs; root unchanged
});

test("corrected photo: the root stays the camera original, never the corrected bytes", async () => {
  const { H, storage } = page(); const orig = { base64: CAMERA, savedAssetId: ROOT, sourceSha: sha(CAMERA), name: "a.jpg" };
  H.keepRoot(orig); Object.assign(orig, { base64: CORRECTED, savedAssetId: null, sourceSha: null, originalUrl: null });
  H.keepRoot(orig);   // a second correction does not replace the camera copy
  await H.prepare(orig);
  const c = H.context(orig, CORRECTED);
  assert.deepStrictEqual([c.originalAssetId, c.originalSha, c.parentIsOriginal], [ROOT, sha(CAMERA), false]);
  assert.strictEqual(H.rootOf(orig).base64, CAMERA); assert.strictEqual(storage.size, 0);
});

test("pending upload: the stable reference is recorded without waiting for the upload", async () => {
  const { H } = page(); const orig = { base64: CAMERA };
  orig.savePromise = new Promise(() => {}); setTimeout(() => { orig.sourceSha = sha(CAMERA); }, 50);
  await H.prepare(orig);
  const c = H.context(orig, CAMERA);
  assert.deepStrictEqual([c.originalAssetId, c.originalSha, c.originalRef], [null, sha(CAMERA), sha(CAMERA)]);
});

test("saved session: the camera copy and references survive; promises saved as {} are harmless", async () => {
  const p = page(); const orig = { base64: CAMERA, savePromise: {} };
  p.H.keepRoot(orig); orig.base64 = CORRECTED; orig.rootPhoto.savePromise = {};
  const resumed = JSON.parse(JSON.stringify(orig));
  await p.H.prepare(resumed);
  assert.strictEqual(p.H.context(resumed, CORRECTED).originalRef, sha(CAMERA));
  assert.strictEqual(p.storage.size, 1);
});

test("final recovery on a listing without the library: the recorded private copy is published once", async () => {
  const p = page(); const orig = { base64: CAMERA };
  await p.H.prepare(orig);
  const c = JSON.parse(JSON.stringify(p.H.context(orig, CAMERA)));
  const later = page({ storage: p.storage }); later.ctx.records[CROP] = c;
  const one = await later.H.recoveredUrl(c, CROP, PID, "Kitchen"), two = await later.H.recoveredUrl(c, CROP, PID, "Kitchen");
  assert.ok(one && one === two); assert.deepStrictEqual(later.published, [CAMERA]);
  assert.strictEqual(await later.H.recoveredUrl({ originalName: "a.jpg" }, CROP, PID, "Kitchen"), null);   // older composition: nothing is guessed
});

// ── server: the real add-image with a database behind it ───────────────────────────────────────────
const https = require("https"), { EventEmitter } = require("events");
function server(db, { resolves = "exact", insertFails = false } = {}) {
  const data = { ["pid_" + PID]: JSON.stringify({ userId: USER, address: "1 Test St", images: [] }) };
  let version = 1; const marks = [], calls = [], rows = [];
  const store = { get: async (k) => data[k] || null, getWithMetadata: async (k) => data[k] ? { data: data[k], etag: String(version) } : null,
    set: async (k, v) => { data[k] = v; version++; return { modified: true }; }, setJSON: async () => {}, list: async () => ({ blobs: [] }) };
  stubAuth(db);
  const stubs = { "@netlify/blobs": { getStore: () => store },
    "../netlify/functions/lib/hero-orders-db": { rpc: async (fn, args) => { if (fn === "hero_final_compliance") marks.push(args.p_state); if (fn === "hero_meta_register") calls.push("parent:" + args.p_parent); return { ok: true, data: { ok: true } }; } },
    "../netlify/functions/lib/disclosure-original": { publishDisclosureOriginal: async (u, id) => { calls.push("publish"); const row = rows.find((r) => r.id === id);
      if (row.source_asset_id) { row.cloudinary_original_url = "https://disclosure/copy.jpg"; return { ok: true }; } return { ok: false, pending: true }; } } };
  for (const [id, exports] of Object.entries(stubs)) { const p = require.resolve(id); require.cache[p] = { id: p, filename: p, loaded: true, exports }; }
  const real = https.request;
  https.request = (options, cb) => {
    const req = new EventEmitter(); let body = "";
    req.write = (c) => { body += c; }; req.end = () => setImmediate(() => {
      const u = decodeURIComponent(options.path), m = options.method, send = (status, value) => { const res = new EventEmitter(); res.statusCode = status; cb(res); res.emit("data", JSON.stringify(value)); res.emit("end"); };
      const b = body ? JSON.parse(body) : null;
      if (u.includes("rpc/hero_register_source_hash")) { const row = rows.find((r) => r.id === b.p_staged); calls.push("hash"); row.source_sha256 = b.p_sha; if (resolves === "exact") row.source_asset_id = ROOT; return send(200, { ok: true }); }
      if (u.includes("rpc/hero_register_source")) { calls.push("asset:" + b.p_asset); rows.find((r) => r.id === b.p_staged).source_asset_id = b.p_asset; return send(200, { ok: true }); }
      if (u.includes("rpc/hero_meta_register")) { calls.push("parent:" + b.p_parent); return send(200, { ok: true }); }
      if (u.includes("/staged_images") && m === "GET") return send(200, rows.filter((r) => u.includes(r.cloudinary_staged_url)).map((r) => ({ id: r.id, cloudinary_original_url: r.cloudinary_original_url })));
      if (u.includes("/staged_images") && m === "POST") { if (insertFails) return send(500, []); const row = { id: "s" + (rows.length + 1), ...(Array.isArray(b) ? b[0] : b) }; rows.push(row); return send(201, [row]); }
      if (u.includes("/listings?")) return send(200, [{ id: LISTING, project_id: PID, user_id: USER }]);
      return send(200, []);
    });
    req.on("error", () => {}); req.setTimeout = () => {}; req.destroy = () => {};
    return req;
  };
  process.env.INTERNAL_API_KEY = "shared"; process.env.SUPABASE_URL = "https://db.test"; process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  const p = require.resolve("../netlify/functions/project-manage"); delete require.cache[p];
  const { handler } = require(p);
  const add = async (extra = {}) => {
    const r = await handler({ httpMethod: "POST", headers: { "x-internal-key": "shared" }, queryStringParameters: { action: "add-image" },
      body: JSON.stringify({ projectId: PID, userId: USER, imageData: { roomName: "Shot", isHeroShot: true, stagedUrl: "https://x/final" + calls.length + ".jpg", heroDraftId: DRAFT, ...extra } }) }, {});
    assert.strictEqual(r.statusCode, 200, r.body); return JSON.parse(r.body);
  };
  const restore = () => { https.request = real; delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; };
  return { add, rows, marks, calls, restore };
}

test("compliance: an unresolved original is never recorded as complete", async (t) => {
  const db = newDb(); const s = server(db); t.after(s.restore);
  const out = await s.add();
  assert.strictEqual(out.originalLinked, false); assert.match(out.complianceWarning, /not linked/);
  assert.ok(!s.marks.includes("attached")); assert.ok(s.marks.includes("failed"));
  const again = await s.add({ originalUrl: HOST + `smart-stage-originals/${PID}/x.jpg` });   // older composition: the record is not reconnected
  assert.strictEqual(again.originalLinked, false); assert.ok(!s.marks.includes("attached"));
});

test("compliance: recorded root and parent are registered even if the recovered page sends nothing", async (t) => {
  const db = newDb(); db.crops[CROP] = { projectId: PID, lineage: 1, originalAssetId: ROOT, parentIsOriginal: true };
  const s = server(db); t.after(s.restore);
  const out = await s.add({ sourceAssetId: FOREIGN });
  assert.ok(s.calls.includes("asset:" + ROOT), s.calls.join()); assert.ok(s.calls.includes("parent:" + ROOT), s.calls.join());
  assert.ok(!s.calls.join().includes(FOREIGN));
  assert.strictEqual(out.originalLinked, true); assert.deepStrictEqual(s.marks, ["attached"]);
});

test("compliance: a pending upload stays incomplete, then completes once the same composition is reported after it registers", async (t) => {
  const db = newDb(); db.crops[CROP] = { projectId: PID, lineage: 1, originalSha: SHA };
  const s = server(db, { resolves: "pending" }); t.after(s.restore);
  const first = await s.add();
  assert.strictEqual(first.originalLinked, false); assert.ok(!s.marks.includes("attached"));
  s.rows[0].source_asset_id = ROOT; s.rows[0].cloudinary_original_url = "https://disclosure/copy.jpg";   // what the upload-complete step does
  const again = await s.add();
  assert.strictEqual(again.originalLinked, true); assert.strictEqual(s.marks.at(-1), "attached"); assert.strictEqual(s.rows.length, 1);
});

test("compliance: browser-supplied lineage is never used when the composition recorded none", async (t) => {
  for (const stored of [undefined, { projectId: PID }, { projectId: PID, lineage: 1 }]) {
    const db = newDb(); if (stored) db.crops[CROP] = stored;
    const s = server(db); t.after(s.restore);
    const out = await s.add({ sourceAssetId: ROOT, sourceSha256: SHA, heroParentAssetId: ROOT, originalUrl: HOST + `smart-stage-originals/${PID}/x.jpg` });
    assert.strictEqual(out.originalLinked, false); assert.ok(!s.marks.includes("attached"));
    assert.ok(!s.calls.some((c) => c.includes(ROOT) || c === "hash"), s.calls.join());
    assert.ok(!s.rows[0].cloudinary_original_url && !s.rows[0].source_asset_id); s.restore();
  }
});

test("compliance: without the library, the original is published by the server from the recorded private copy", async (t) => {
  const store = require("../netlify/functions/lib/hero-store"), copies = [];
  store.setBackend({ exists: async (k) => k === `hero-drafts/${USER}/originals/${SHA}.jpg`, copy: async (a, b) => copies.push([a, b]) });
  const db = newDb(); db.crops[CROP] = { projectId: PID, lineage: 1, originalRef: SHA };
  const s = server(db); t.after(() => { s.restore(); store.setBackend(null); });
  const out = await s.add({ originalUrl: HOST + `smart-stage-originals/${PID}/something-else.jpg` });
  const key = `listings/one-test/originals/hero-${SHA.slice(0, 24)}.jpg`;
  assert.deepStrictEqual(copies, [[`hero-drafts/${USER}/originals/${SHA}.jpg`, key]]);
  assert.strictEqual(s.rows[0].cloudinary_original_url, HOST + key);
  assert.strictEqual(out.originalLinked, true); assert.deepStrictEqual(s.marks, ["attached"]);
});

test("compliance: a failed compliance write is never recorded as complete, even with a recorded original", async (t) => {
  const db = newDb(); db.crops[CROP] = { projectId: PID, lineage: 1, originalUrl: HOST + `smart-stage-originals/${PID}/x.jpg` };
  const s = server(db, { insertFails: true }); t.after(s.restore);
  for (const out of [await s.add(), await s.add()]) assert.strictEqual(out.originalLinked, false);   // first report, then the retry
  assert.ok(!s.marks.includes("attached"), s.marks.join()); assert.ok(s.marks.includes("failed"));
});

// ── administrator renders: the same record, kept with the render job ──
const JOBID = "oai-1798300000000-abc123";
function memoryStore() {
  const store = require("../netlify/functions/lib/hero-store"), objects = new Map(), copies = [];
  store.setBackend({ put: async (k, v) => objects.set(k, v), get: async (k) => { if (!objects.has(k)) throw new Error("missing"); return objects.get(k); },
    exists: async (k) => objects.has(k), copy: async (a, b) => copies.push([a, b]) });
  return { objects, copies, restore: () => store.setBackend(null) };
}

test("admin render: the recorded source completes compliance the same way a subscriber order does", async (t) => {
  const db = newDb(); const lineage = stubAuth(db); const m = memoryStore(); t.after(m.restore);
  m.objects.set(`hero-drafts/${USER}/originals/${SHA}.jpg`, Buffer.from("x"));
  assert.ok(await lineage.recordRender(USER, JOBID, { projectId: PID, lineage: 1, originalRef: SHA, originalAssetId: FOREIGN, roomName: "Kitchen" }));
  const saved = JSON.parse(String(m.objects.get(lineage.renderKey(USER, JOBID))));
  assert.strictEqual(saved.originalAssetId, undefined);   // another account's photo is dropped, as for an order
  assert.strictEqual(await lineage.compositionContext(OTHER, JOBID), null);
  const s = server(db); t.after(s.restore);
  const out = await s.add({ heroDraftId: null, heroRenderJobId: JOBID });
  assert.strictEqual(out.originalLinked, true); assert.strictEqual(m.copies.length, 1);
  assert.strictEqual(s.rows[0].cloudinary_original_url, HOST + `listings/one-test/originals/hero-${SHA.slice(0, 24)}.jpg`);
});

test("admin render without a stored record stays unresolved", async (t) => {
  const m = memoryStore(); t.after(m.restore);
  const s = server(newDb()); t.after(s.restore);
  const out = await s.add({ heroDraftId: null, heroRenderJobId: JOBID, sourceAssetId: ROOT, originalUrl: HOST + `smart-stage-originals/${PID}/x.jpg` });
  assert.strictEqual(out.originalLinked, false); assert.ok(!s.rows[0].cloudinary_original_url && !s.rows[0].source_asset_id);
});

test("an original is never published to a property other than the composition's", async (t) => {
  const db = newDb(); db.crops[CROP] = { projectId: "proj-other", lineage: 1, originalRef: SHA };
  const m = memoryStore(); t.after(m.restore); m.objects.set(`hero-drafts/${USER}/originals/${SHA}.jpg`, Buffer.from("x"));
  const s = server(db); t.after(s.restore);
  const out = await s.add();
  assert.strictEqual(m.copies.length, 0); assert.strictEqual(out.originalLinked, false);
  const lineage = require("../netlify/functions/lib/hero-lineage");
  assert.strictEqual(await lineage.recordedOriginalUrl(USER, PID, { originalUrl: HOST + `smart-stage-originals/${PID}/x.jpg` }), null);   // no recorded project
});

test("the page and the render function carry the administrator record", () => {
  assert.match(html, /if \(_heroAdminFlagValue\) heroCtx\.heroCompliance = heroComplianceContext\(roomId, sourceClean\);/);
  assert.match(read("netlify/functions/stage-openai.js"), /if \(heroAdmin\) \{[\s\S]*?recordRender\(userId, jobId, ctx\.heroCompliance\)/);
});

// ── server: the upload-complete step finishes a Hero Shot bought while its original was still uploading ──
test("a pending original that registers publishes the disclosure copy and completes that final only", async () => {
  const calls = [];
  const set = (id, exports) => { const p = require.resolve(id); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  set("../netlify/functions/lib/hero-auth", { authUser: async () => ({ id: USER }), getJson: async (q) => {
    if (q.includes("hero_parent_asset_id=is.null")) return { status: 200, body: [{ id: "a1b2c3d4-0000-4000-8000-000000000009", hero_claim: "final:" + DRAFT }] };
    if (q.startsWith("/rest/v1/hero_order_crops")) return { status: 200, body: [{ meta: { compliance: { lineage: 1, parentIsOriginal: true } } }] };
    if (q.includes("content_sha256")) return { status: 200, body: [{ id: ROOT, s3_key: "k", thumbnail_key: null, processing_key: null }] };
    if (q.startsWith("/rest/v1/staged_images")) { assert.ok(q.includes(`source_asset_id=eq.${ROOT}`) && q.includes(`user_id=eq.${USER}`)); return { status: 200, body: [{ id: "a1b2c3d4-0000-4000-8000-000000000009", hero_claim: "final:" + DRAFT }] }; }
    return { status: 404, body: null };
  } });
  set("../netlify/functions/lib/hero-orders-db", { rpc: async (fn, args) => { calls.push([fn, args]);
    const d = { listing_assets_for: { ok: true, active: true }, listing_is_frozen: false, listing_asset_save: { ok: true, asset_id: ROOT, linked: true },
      hero_meta_register: { ok: true }, disclosure_ready: { ok: true, unresolved: [{ stagedId: "a1b2c3d4-0000-4000-8000-000000000009" }] }, hero_final_compliance: { ok: true } };
    return { ok: true, data: d[fn] }; } });
  const published = [];
  set("../netlify/functions/lib/disclosure-original", { publishDisclosureOriginal: async (u, id) => { published.push(id); return { ok: true }; } });
  set("../netlify/functions/lib/private-inventory", { UUID: /^[0-9a-f-]{36}$/, SHA: /^[0-9a-f]{64}$/, TYPES: { "image/jpeg": "jpg" }, MAX_NATIVE_BYTES: 1000, MAX_COPY_BYTES: 1000, keys: () => ({}) });
  delete require.cache[require.resolve("../netlify/functions/lib/hero-lineage")];
  const p = require.resolve("../netlify/functions/listing-asset"); delete require.cache[p];
  const r = await require(p).handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ action: "init", listingId: LISTING, kind: "camera_ready", sha256: SHA, bytes: 10, mime: "image/jpeg" }) });
  assert.strictEqual(r.statusCode, 200, r.body);
  assert.strictEqual(published.length, 1);
  const done = calls.find(([f]) => f === "hero_final_compliance");
  assert.deepStrictEqual([done[1].p_draft, done[1].p_state], [DRAFT, "attached"]);
  assert.strictEqual(calls.find(([f]) => f === "hero_meta_register")[1].p_parent, ROOT);
});

test("Gallery thumbnails crop away from the baked disclosure mark; stored images are not touched", () => {
  const g = read("gallery.html");
  assert.match(g, /\.tile\.marked img\{object-position:left bottom;\}/);
  assert.match(g, /\.card-cover img\{object-position:left bottom;/);
});

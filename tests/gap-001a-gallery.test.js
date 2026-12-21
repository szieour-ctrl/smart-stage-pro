// GAP-001A (Dec 21, 2026): Camera Ready photos saved to the persistent listing library appear in the subscriber Gallery.
// Isolated test: no network, no production data. Supabase is stubbed; the Gallery page script is exercised in a VM.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { EventEmitter } = require("events");
Object.assign(process.env, { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", S3_BUCKET_NAME: "b", S3_REGION: "r" });
const { handler } = require("../netlify/functions/media-gallery");

function stub(routes) {
  const real = https.request, seen = [];
  https.request = (options, cb) => {
    const req = new EventEmitter();
    req.write = () => {}; req.setTimeout = () => {}; req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const p = options.path; seen.push(p);
      const hit = routes.find(([re]) => re.test(p));
      const res = new EventEmitter(); res.statusCode = hit ? hit[1] : 404; cb(res);
      res.emit("data", Buffer.from(JSON.stringify(hit ? hit[2] : [])));
      res.emit("end");
    });
    return req;
  };
  return { seen, restore: () => { https.request = real; } };
}
const auth = [/\/auth\/v1\/user/, 200, { id: "u1" }];
const usersRow = [/\/rest\/v1\/users/, 200, [{ id: "u1", role: "subscriber", team_id: null, brokerage_id: null }]];

test("assets action returns the listing id and each catalog row's id; public rows stay public", async () => {
  const s = stub([auth, usersRow, [/\/rest\/v1\/listings/, 200, [{ id: "11111111-1111-4111-8111-111111111111" }]],
    [/\/rest\/v1\/media_assets/, 200, [{ id: "a1", room: "Kitchen", image_type: "final", s3_key: "listings/x/finals/kitchen-01.jpg", thumbnail_key: null }]]]);
  try {
    const r = await handler({ httpMethod: "GET", headers: { authorization: "Bearer t" }, queryStringParameters: { action: "assets", slug: "x" } });
    const d = JSON.parse(r.body);
    assert.strictEqual(r.statusCode, 200);
    assert.strictEqual(d.listingId, "11111111-1111-4111-8111-111111111111");
    assert.strictEqual(d.assets[0].assetId, "a1");
    assert.match(d.assets[0].url, /^https:\/\/b\.s3\.r\.amazonaws\.com\/listings\//);
    assert.ok(s.seen.some((p) => /media_assets\?listing_slug=eq\.x&select=id,/.test(p)), "the catalog query selects id");
  } finally { s.restore(); }
});

test("assets action still refuses a listing the caller cannot see", async () => {
  const s = stub([auth, usersRow, [/\/rest\/v1\/listings/, 200, []]]);
  try {
    const r = await handler({ httpMethod: "GET", headers: { authorization: "Bearer t" }, queryStringParameters: { action: "assets", slug: "other" } });
    assert.strictEqual(r.statusCode, 403);
    assert.strictEqual(JSON.parse(r.body).listingId, undefined);
  } finally { s.restore(); }
});

// ── the Gallery page script ──────────────────────────────────────────────
const html = fs.readFileSync(path.join(__dirname, "..", "gallery.html"), "utf8");
function load(fnName) {
  const start = html.indexOf(`async function ${fnName}(`);
  assert.ok(start > 0, `${fnName} exists in gallery.html`);
  let depth = 0, i = html.indexOf("{", start);
  for (let j = i; j < html.length; j++) { if (html[j] === "{") depth++; else if (html[j] === "}" && --depth === 0) { return html.slice(start, j + 1); } }
  throw new Error("unbalanced");
}
function sandbox(fetchImpl, session) {
  const ctx = { _assets: [{ assetId: "pub1", room: "Kitchen", imageType: "final", url: "https://pub/k.jpg", s3Key: "listings/x/finals/k.jpg" }],
    LA: "/.netlify/functions/listing-asset", readAppSession: () => session, fetch: fetchImpl };
  vm.createContext(ctx);
  vm.runInContext(load("addCameraReady") + "\nthis.addCameraReady = addCameraReady;", ctx);
  return ctx;
}
const photo = (n, extra = {}) => ({ assetId: `0000000${n}-0000-4000-8000-000000000000`, room: "Kitchen", kind: "camera_ready", filename: `k-${n}.jpg`, sourceLabel: "Camera Ready", thumbUrl: `https://signed/t${n}`, processingUrl: `https://signed/p${n}`, nativeUrl: `https://signed/n${n}`, ...extra });

test("Camera Ready photos are added as private, labelled tiles with the owner's token and no public link", async () => {
  let call;
  const c = sandbox(async (url, init) => { call = { url, init }; return { ok: true, json: async () => ({ ok: true, active: true, assets: [photo(1), photo(2)], frames: [] }) }; }, { access_token: "tok" });
  await c.addCameraReady("22222222-2222-4222-8222-222222222222");
  assert.strictEqual(call.url, "/.netlify/functions/listing-asset");
  assert.strictEqual(call.init.headers.Authorization, "Bearer tok");
  assert.deepStrictEqual(JSON.parse(call.init.body), { action: "list", listingId: "22222222-2222-4222-8222-222222222222" });
  const added = c._assets.filter((a) => a.imageType === "camera_ready");
  assert.strictEqual(added.length, 2);
  for (const a of added) {
    assert.strictEqual(a.isPrivate, true);
    assert.strictEqual(a.label, "Camera Ready");
    assert.strictEqual(a.s3Key, null);
    assert.ok(a.url.startsWith("https://signed/p"), "uses the working copy for viewing, never the native file");
  }
  assert.strictEqual(c._assets.length, 3, "existing Gallery rows are untouched");
});

test("a photo already in the Gallery (same asset id) is not added twice", async () => {
  const c = sandbox(async () => ({ ok: true, json: async () => ({ ok: true, active: true, assets: [photo(1, { assetId: "pub1" }), photo(2)] }) }), { access_token: "t" });
  await c.addCameraReady("22222222-2222-4222-8222-222222222222");
  assert.strictEqual(c._assets.filter((a) => a.assetId === "pub1").length, 1);
  assert.strictEqual(c._assets.length, 2);
});

test("inactive, frozen, refused or failing listings leave the Gallery exactly as it was", async () => {
  for (const impl of [
    async () => ({ ok: true, json: async () => ({ ok: true, active: false, assets: [], frames: [] }) }),
    async () => ({ ok: false, status: 403, json: async () => ({ error: "NOT_OWNER" }) }),
    async () => ({ ok: false, status: 503, json: async () => ({ error: "UNAVAILABLE" }) }),
    async () => { throw new Error("network"); },
  ]) {
    const c = sandbox(impl, { access_token: "t" });
    await c.addCameraReady("22222222-2222-4222-8222-222222222222");
    assert.strictEqual(c._assets.length, 1);
  }
  const noSession = sandbox(async () => { throw new Error("must not be called"); }, null);
  await noSession.addCameraReady("22222222-2222-4222-8222-222222222222");
  assert.strictEqual(noSession._assets.length, 1);
});

test("tiles for private photos have no copy-link and open in the viewer", () => {
  assert.match(html, /a\.isPrivate \? '' : '<button class="tbtn gold" data-act="copy">Copy link<\/button>'/);
  assert.match(html, /act === 'view' \|\| a\.isPrivate/);
  assert.match(html, /getElementById\('lbCopy'\)\.style\.display = a\.isPrivate \? 'none' : ''/);
});

test("a published disclosure copy is never a Gallery tile: both catalog queries exclude it, so Camera Ready shows once", async () => {
  const s = stub([auth, usersRow, [/\/rest\/v1\/listings/, 200, [{ id: "11111111-1111-4111-8111-111111111111" }]], [/\/rest\/v1\/media_assets/, 200, []]]);
  try {
    await handler({ httpMethod: "GET", headers: { authorization: "Bearer t" }, queryStringParameters: { action: "assets", slug: "x" } });
    const q = s.seen.filter((p) => /media_assets/.test(p));
    assert.ok(q.length >= 1 && q.every((p) => decodeURIComponent(p).includes("disclosure_class.neq.original_disclosure")));
  } finally { s.restore(); }
});

test("Gallery shows a one-button recovery notice only when a required disclosure is unresolved; otherwise nothing", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "gallery.html"), "utf8");
  assert.match(html, /checkDisclosures\(data\.listingId\)/);
  assert.match(html, /action: 'disclosure_ready'/); assert.match(html, /action: 'publish_disclosure_original'/);
  assert.match(html, /d\.ready \|\| !\(d\.unresolved \|\| \[\]\)\.length\) return/);
});

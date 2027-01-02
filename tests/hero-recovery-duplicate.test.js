// Reopening, viewing or retrying a purchased Hero Shot must never create a second compliance entry. No network and no paid calls.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const USER = "owner-1", PID = "proj-1", DRAFT = "11111111-2222-3333-4444-555555555555:editorial_dof";

// ── server: the real add-image, on a compare-and-swap Blobs store ──────────────────────────────────
function server() {
  const data = { ["pid_" + PID]: JSON.stringify({ userId: USER, address: "1 Test St", images: [] }) };
  let version = 1; const marks = [];
  const tick = () => new Promise((r) => setImmediate(r));
  const store = {
    get: async (k) => data[k] || null,
    getWithMetadata: async (k) => { await tick(); return data[k] ? { data: data[k], etag: String(version) } : null; },
    set: async (k, v, o) => { await tick(); if (o && o.onlyIfMatch !== undefined) { if (o.onlyIfMatch !== String(version)) return { modified: false }; version++; } data[k] = v; return { modified: true }; },
    setJSON: async () => {}, list: async () => ({ blobs: [] }),
  };
  const stubs = { "@netlify/blobs": { getStore: () => store }, "../netlify/functions/lib/hero-orders-db": { rpc: async (fn, args) => { marks.push([fn, args]); return { ok: true, data: { ok: true } }; } } };
  for (const [id, exports] of Object.entries(stubs)) { const p = require.resolve(id); require.cache[p] = { id: p, filename: p, loaded: true, exports }; }
  process.env.INTERNAL_API_KEY = "shared"; delete process.env.SUPABASE_URL;
  const p = require.resolve("../netlify/functions/project-manage"); delete require.cache[p];
  const { handler } = require(p);
  const add = async (draft = DRAFT, extra = {}) => {
    const r = await handler({ httpMethod: "POST", headers: { "x-internal-key": "shared" }, queryStringParameters: { action: "add-image" },
      body: JSON.stringify({ projectId: PID, userId: USER, imageData: { roomName: "Shot", isHeroShot: true, stagedUrl: "https://x/" + Math.random() + ".jpg", heroDraftId: draft, originalUrl: "https://x/original.jpg", ...extra } }) }, {});
    assert.strictEqual(r.statusCode, 200, r.body); return JSON.parse(r.body);
  };
  return { add, images: () => JSON.parse(data["pid_" + PID]).images, hide: () => { const d = JSON.parse(data["pid_" + PID]); d.images[0].hidden = true; data["pid_" + PID] = JSON.stringify(d); }, marks };
}

test("server: repeating the same purchased final keeps one entry, even after the agent hid it", async () => {
  const s = server();
  const first = await s.add(); const again = await s.add();
  assert.strictEqual(first.added, true); assert.strictEqual(again.alreadyAttached, true); assert.strictEqual(again.imageId, first.imageId);
  s.hide(); await s.add();
  assert.strictEqual(s.images().length, 1); assert.strictEqual(s.images()[0].hidden, true);
  // no compliance database here, so nothing may be recorded as complete
  assert.ok(s.marks.every(([f, a]) => f === "hero_final_compliance" && a.p_state === "failed" && a.p_user === USER));
});

test("server: eight simultaneous requests for one final add one entry", async () => {
  const s = server();
  const out = await Promise.all(Array.from({ length: 8 }, () => s.add()));
  assert.strictEqual(s.images().length, 1); assert.strictEqual(out.filter((r) => r.added).length, 1);
});

test("server: different finals and ordinary staged images are still added", async () => {
  const s = server();
  await s.add(); await s.add(DRAFT.replace("editorial_dof", "standard"));
  await s.add(null, { isHeroShot: false }); await s.add(null, { isHeroShot: false });
  assert.strictEqual(s.images().length, 4);
});

// ── page: the real attachHeroShotToProject and recovery resolver ───────────────────────────────────
const between = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return html.slice(i, j); };
const attachSrc = between("async function attachHeroShotToProject(", "// Manual retry");
const resolveSrc = between("async function heroResolveRecoveredFinal(", "// Uploads the badged final and its clean twin");

// One server-side record shared by every "tab": claim and report behave as the database functions do.
function world(state = "pending") {
  const w = { state, claimed: false, uploads: 0, entries: 0, claimFails: false, addFails: false };
  w.post = async (action, body) => {
    await new Promise((r) => setImmediate(r));
    if (action === "compliance_claim") {
      if (w.claimFails) return { ok: false, data: {} };
      if (w.state === "attached") return { ok: true, data: { result: "attached" } };
      if (w.claimed) return { ok: true, data: { result: "busy" } };
      w.claimed = true; return { ok: true, data: { result: "claimed" } };
    }
    if (action === "compliance") { if (body.state === "attached" || w.state !== "attached") w.state = body.state; w.claimed = false; }
    return { ok: true, data: { ok: true } };
  };
  w.tab = () => {
    const entry = { name: "Shot", draftUid: DRAFT, complianceCtx: { projectId: PID, roomName: "Kitchen" }, recoveredFinal: { viewUrl: "https://signed/final", complianceState: w.state === "attached" ? "attached" : "pending" } };
    const res = (json) => ({ ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json), arrayBuffer: async () => new ArrayBuffer(4) });
    const ctx = {
      console: { log() {}, warn() {}, error() {} }, Uint8Array, String, btoa, setTimeout,
      SESSION: { rooms: [], originals: [] }, _heroAdminFlagValue: false, savedRoomName: (r) => r.roomName,
      HeroSub: { post: w.post, refresh() {}, roomFor: () => ({ heroDetailShots: { 1: entry } }) },
      renderRoomQueue() {}, showToast() {}, readStoredSessionDirect: () => ({ user: { id: USER } }), base64ToBlob: () => ({}), uploadCleanCopyForVideo: async () => {},
      fetch: async (url) => {
        if (String(url).includes("upload-staged")) return res({ uploadUrl: "https://put", publicUrl: "https://x/final.jpg", s3Key: "listings/a/finals/b.jpg" });
        if (url === "https://put") { w.uploads++; return res({}); }
        if (String(url).includes("add-image")) { if (w.addFails) return { ok: false, status: 500, text: async () => "{}" }; w.entries++; return res({ added: true }); }
        return res({});
      },
    };
    vm.createContext(ctx); vm.runInContext(resolveSrc + attachSrc, ctx);
    return { entry, open: () => ctx.heroResolveRecoveredFinal("r", 1), attach: () => ctx.attachHeroShotToProject("AA==", {}, entry, 1) };
  };
  return w;
}

test("page: an existing purchased final is opened and downloaded again and again with no upload and no entry", async () => {
  const w = world("attached");
  for (let i = 0; i < 5; i++) { const t = w.tab(); await t.open(); await t.attach(); assert.strictEqual(t.entry.complianceAttachStatus, "success"); }
  assert.deepStrictEqual([w.uploads, w.entries], [0, 0]);
});

test("page: a stale page that still says pending does not add an attached final", async () => {
  const w = world("pending"); const stale = w.tab(); w.state = "attached";
  await stale.open();
  assert.deepStrictEqual([w.uploads, w.entries], [0, 0]); assert.strictEqual(stale.entry.recoveredFinal.complianceState, "attached");
});

test("page: an unfinished purchase is attached once, then repeated recovery adds nothing", async () => {
  const w = world("pending");
  await w.tab().open(); await w.tab().open(); await w.tab().open();
  assert.deepStrictEqual([w.uploads, w.entries, w.state], [1, 1, "attached"]);
});

test("page: six tabs recovering at the same moment upload once and add once", async () => {
  const w = world("pending");
  await Promise.all(Array.from({ length: 6 }, () => w.tab().open()));
  assert.deepStrictEqual([w.uploads, w.entries], [1, 1]);
});

test("page: if the record cannot be checked, nothing is uploaded and Retry is offered; a failed attachment can be retried", async () => {
  const w = world("pending"); w.claimFails = true;
  const t = w.tab(); await t.open();
  assert.deepStrictEqual([w.uploads, w.entries, t.entry.complianceAttachStatus], [0, 0, "failed"]);
  w.claimFails = false; w.addFails = true; await t.attach(); await new Promise((r) => setTimeout(r, 10));   // the failure report is sent without waiting
  assert.deepStrictEqual([w.entries, w.state], [0, "failed"]);
  w.addFails = false; await t.attach(); await t.attach();
  assert.deepStrictEqual([w.entries, w.state], [1, "attached"]);
});

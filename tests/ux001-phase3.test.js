// UX-001 Phase 3: workspaces, version choice, kept preset results, and seven-day drafts.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const html = read("index.html");

const A = "A".repeat(3000), B = "B".repeat(3000), C = "C".repeat(3000), O = "O".repeat(3000);
function studio(rooms, on = true) {
  const ctx = {
    SESSION: { rooms, originals: [{ id: "o1", base64: O }] },
    PHOTOGRAPHIC_PRESETS: { magazine: { label: "Magazine" }, mls_bright: { label: "MLS Bright" } },
    EXT_ENHANCEMENTS: [], extActiveId: () => null, renderRoomQueue: () => {},
    document: { body: { classList: { contains: () => on } } },
    resolveCleanDraft: (r) => ({ base64: r.presetCleanBase64 || r.stagedCleanBase64 }),
  };
  ctx.window = ctx;
  vm.runInNewContext(read("ssp-studio.js"), ctx);
  return ctx.sspStudio;
}
const room = (extra) => ({ id: "r1", originalId: "o1", roomName: "Great Room", status: "done", extSelections: {}, stagedCleanBase64: A,
  drafts: [{ stagedCleanBase64: B }, null], draftPos: 1, ...extra });

test("source versions: the current draft first, then earlier drafts", () => {
  const r = room(), s = studio([r]);
  assert.deepStrictEqual([...s.versionsOf(r, null)].map((v) => [v.label, v.base64[0]]), [["Current staged draft", "A"], ["Earlier draft 1", "B"]]);
  r.presetSourceRef = s.versionsOf(r, null)[1].ref;
  assert.strictEqual(s.presetSource(r, null).base64, B);
  assert.strictEqual(studio([r], false).presetSource(r, null), null, "switch off: the existing source rule applies");
});

test("every preset result is kept; a new one never replaces an earlier one", () => {
  const r = room({ presetCleanBase64: C, presetKey: "magazine" }), s = studio([r]);
  s.presetApplied(r, null, "magazine", { label: "Current staged draft" });
  r.presetCleanBase64 = B; r.presetKey = "mls_bright";
  s.presetApplied(r, null, "mls_bright", { label: "Earlier draft 1" });
  s.presetApplied(r, null, "mls_bright", null);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r.presetResults.map((x) => [x.key, x.sourceLabel]))), [["magazine", "Current staged draft"], ["mls_bright", "Earlier draft 1"]]);
});

test("Hero Shots: a chosen version carries its own source type; no choice keeps the existing rule", () => {
  const r = room(), s = studio([r]);
  assert.strictEqual(s.heroSource(r), null);
  s.heroPick("r1", "original");
  assert.deepStrictEqual([s.heroSource(r).tier, s.heroSource(r).type, s.heroSource(r).base64 === O], ["original_upload", "camera_ready", true]);
  s.heroPick("r1", s.versionsOf(r, null)[1].ref);
  assert.deepStrictEqual([s.heroSource(r).tier, s.heroSource(r).type], ["staged_clean", "staged_draft"]);
  r.roomMode = "declutter";
  assert.strictEqual(s.heroSource(r), null, "a choice from another room mode is not used");
});

test("sources never come from the badged copy", () => {
  const r = room({ stagedBase64: "Z".repeat(3000), finalBase64: "Y".repeat(3000) }), s = studio([r]);
  for (const v of [...s.versionsOf(r, null), ...s.heroOptions(r).list]) assert.ok(!/^[ZY]/.test(v.base64));
});

test("a Final keeps the preset it was made with", () => {
  assert.strictEqual((html.match(/recordFinalSource\(/g) || []).length, 3);
  assert.match(html, /const _fk = _ph && _ph\.finalPresetKey !== undefined/);
  assert.match(html, /'finalSourceFp','finalPresetKey'\]/);
});

test("switch off leaves the existing queue, and nothing asks for Shot Focus", () => {
  assert.match(html, /if \(typeof sspStudio !== 'undefined' && sspStudio\.render\(\)\) return;/);
  assert.ok(!/(set|update) Shot Focus/i.test(html));
});

const drafts = () => {
  const ctx = { crypto: require("crypto").webcrypto, atob, btoa, document: undefined };
  ctx.window = ctx;
  vm.runInNewContext(read("ssp-drafts.js"), ctx);
  return ctx.sspDrafts;
};
test("saved state keeps images outside the record and restores them exactly", async () => {
  const d = drafts(), url = "data:image/png;base64," + A;
  const state = { rooms: [{ stagedBase64: A, lastPrompt: "A long instruction. ".repeat(200), presetResults: [{ base64: B }] }], originals: [{ base64: A, dataUrl: url }] };
  const { state: packed, files } = await d.pack(state);
  assert.strictEqual(files.size, 2, "one file per distinct image");
  assert.ok(JSON.stringify(packed).length < 4600);
  const images = Object.fromEntries([...files.values()].map((f) => [f.sha, f.body]));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(d.unpack(packed, images))), state);
  assert.throws(() => d.unpack(packed, {}), /missing image/);
});
test("work that was still running comes back as its last finished state", () => {
  const s = drafts().settle({ rooms: [{ status: "processing", extSelections: {}, finalStatus: "generating" },
    { status: "done", stagedBase64: "x", complianceAttachStatus: "pending", extSelections: {} }] });
  assert.strictEqual(s.rooms[0].status, "pending");
  assert.strictEqual(s.rooms[0].finalStatus, null);
  assert.strictEqual(s.rooms[1].complianceAttachStatus, "unconfirmed", "no Retry that could add a second entry");
});

// ── the server function ──
const UID = "acc46528-dbf5-40f7-b1ef-781aa4493dd9", LID = "11111111-1111-4111-8111-111111111111", SHA = "a".repeat(64);
function server({ ux = true, owns = true } = {}) {
  const calls = [], deleted = [];
  require("../netlify/functions/lib/admin-check").verifyJWT = async (h) => (h ? { id: UID, app_metadata: { ux001: ux } } : null);
  const guard = require("../netlify/functions/lib/guard");
  const realProtect = guard.protect;
  guard.protect = (handler) => handler;
  const store = require("../netlify/functions/lib/hero-store");
  store.setBackend({ head: async () => null, signedPut: async (k) => "put:" + k, signedGet: async (k) => "get:" + k, del: async (k) => deleted.push(...k) });
  const d = require("../netlify/functions/lib/session-drafts-lib");
  d.setRpc(async (name, args) => { calls.push([name, args]);
    if (name === "ux_draft_row") return { state: { rooms: [] }, files: [SHA], version: 3, updated_at: "2026-12-24", expires_at: "2000-01-01" };
    if (name === "ux_draft_claim_expired") return calls.filter((c) => c[0] === name).length === 1 ? [{ user_id: UID, listing_id: LID, files: [SHA] }] : [];
    return { ok: true, version: 1, dropped: [] }; });
  delete require.cache[require.resolve("../netlify/functions/session-draft")];
  const fn = require("../netlify/functions/session-draft");
  guard.protect = realProtect;
  const call = async (body, auth = "Bearer x") => { const r = await fn.handler({ httpMethod: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) }); return [r.statusCode, JSON.parse(r.body)]; };
  return { call, calls, deleted };
}
test("drafts need a signed-in account with the switch", async () => {
  assert.strictEqual((await server().call({ action: "load", listingId: LID }, null))[0], 401);
  assert.strictEqual((await server({ ux: false }).call({ action: "load", listingId: LID }))[0], 403);
  assert.match(read("netlify/functions/session-draft.js"), /protect\(handler, \{ check: async \(\{ userId, body \}\) => \{ if \(body\.listingId\) await assertListingId/);
});
test("draft files stay inside the owner's own draft folder", async () => {
  const s = server();
  const [status, out] = await s.call({ action: "begin", listingId: LID, files: [{ sha: SHA, bytes: 10 }] });
  assert.strictEqual(status, 200);
  assert.strictEqual(out.uploads[0].url, `put:private-inventory/${UID}/_session/${LID}/${SHA}`);
  assert.strictEqual((await s.call({ action: "begin", listingId: LID, files: [{ sha: "../x", bytes: 10 }] }))[0], 413);
  assert.strictEqual((await s.call({ action: "save", listingId: LID, state: {}, files: [SHA], version: 0 }))[0], 409, "a file that never uploaded blocks the save");
});
test("an expired draft is not offered, and cleanup deletes only draft files", async () => {
  const s = server();
  assert.deepStrictEqual((await s.call({ action: "load", listingId: LID }))[1], { draft: null, version: 3 });
  const { cleanup } = require("../netlify/functions/session-draft-cleanup");
  assert.strictEqual(await cleanup(), 1);
  assert.deepStrictEqual(s.deleted, [`private-inventory/${UID}/_session/${LID}/${SHA}`]);
});

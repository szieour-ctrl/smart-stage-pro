const test = require("node:test");
const assert = require("node:assert");
const labels = require("../hero-labels.js");
const meta = require("../netlify/functions/lib/hero-meta");
const rules = require("../netlify/functions/lib/hero-credit-rules");

const L = "11111111-1111-4111-8111-111111111111", S = "22222222-2222-4222-8222-222222222222", ROOT = "33333333-3333-4333-8333-333333333333";
const row = (extra = {}) => ({ id: S, listing_id: L, cloudinary_staged_url: "u1", room_type: "Marble Fireplace", parent_room_label: "Open Plan (Kitchen / Dining / Living)", is_hero_shot: true, source_asset_id: null, ...extra });

test("compact title shortens only Open Plan; the metadata keeps the full label", () => {
  const h = meta.heroAssetOf(row({ hero_style: "editorial_dof" }));
  assert.equal(labels.title(h), "Open Plan — Marble Fireplace");
  assert.equal(h.roomLabel, "Open Plan (Kitchen / Dining / Living)");
  assert.equal(labels.compactRoom("Primary Bedroom (Upstairs)"), "Primary Bedroom (Upstairs)");
  assert.equal(labels.compactRoom("Open Plan (Kitchen / Dining / Living) — Island"), "Open Plan — Island");
});

test("badges: EDOF and MDOF only; Standard and unknown show none and unknown stays unclassified", () => {
  const of = (s) => labels.badge(meta.heroAssetOf(row({ hero_style: s })));
  assert.deepEqual([of("editorial_dof"), of("fixture_macro"), of("standard"), of(null), of(undefined), of("other")], ["EDOF", "MDOF", "", "", "", ""]);
  assert.equal(meta.heroAssetOf(row()).heroStyle, null);
  assert.equal(labels.badgeHtml(null), "");
});

test("parent, root and composition are separate and never invented", () => {
  const none = meta.heroAssetOf(row());
  assert.deepEqual([none.parentAssetId, none.rootAssetId, none.compositionRef], [null, null, null]);
  const full = meta.heroAssetOf(row({ source_asset_id: S, hero_parent_asset_id: L, hero_composition_ref: "c1" }), new Map([[S, ROOT]]));
  assert.deepEqual([full.parentAssetId, full.rootAssetId, full.compositionRef], [L, ROOT, "c1"]);
});

test("before the migration the lookup falls back to room and feature only", async () => {
  const calls = [];
  const get = async (table, f) => { calls.push(f); return /hero_style/.test(f) ? { status: 400, data: {} } : { status: 200, data: [row()] }; };
  const index = await meta.heroIndex(get, [L]);
  const [out] = meta.attach([{ stagedUrl: "u1" }], index, L, (i) => i.stagedUrl);
  assert.equal(out.heroAsset.featureLabel, "Marble Fireplace");
  assert.equal(out.heroAsset.heroStyle, null);
  assert.equal(calls.length, 2);
});

test("a failed lookup leaves items as they were, and another listing's URL does not match", async () => {
  const bad = await meta.heroIndex(async () => { throw new Error("down"); }, [L]);
  assert.deepEqual(meta.attach([{ stagedUrl: "u1" }], bad, L, (i) => i.stagedUrl), [{ stagedUrl: "u1" }]);
  const index = await meta.heroIndex(async () => ({ status: 200, data: [row()] }), [L]);
  assert.deepEqual(meta.attach([{ stagedUrl: "u1" }], index, ROOT, (i) => i.stagedUrl), [{ stagedUrl: "u1" }]);
});

test("the recovered order context keeps a well-formed parent id only", () => {
  assert.equal(rules.heroCompliance({ parentAssetId: S }).parentAssetId, S);
  assert.equal(rules.heroCompliance({ parentAssetId: "../x" }).parentAssetId, undefined);
});

test("historical recovery is report-only, even when asked to apply, and uses only the recorded draft-to-row association", async () => {
  const { recover } = require("../netlify/functions/hero-meta-recover");
  const calls = [];
  const store = { get: async () => JSON.stringify({ images: [{ heroDraftId: "d:standard", stagedUrl: "u1" }, { heroDraftId: "e:standard", stagedUrl: "gone" }, { roomName: "FINAL_EDOF.jpg", stagedUrl: "u3" }] }) };
  const db = async (m, table, b, f) => table === "listings" ? { status: 200, data: [{ id: L }] } : { status: 200, data: /u1/.test(f) ? [{ id: S, user_id: "u" }] : [] };
  const call = async (fn, args) => { calls.push(args); return { ok: true, data: { ok: true, style: "standard" } }; };
  const out = await recover({ projectId: "p1", apply: true }, { store, db, call });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].p_dry, true);
  assert.deepEqual(out.results.map((r) => r.result), ["standard", "NO_SINGLE_ROW"]);
});

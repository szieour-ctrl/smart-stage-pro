"use strict";
// GAP-001B: disclosure copy of the verified original behind a Hero Shot (server library; the database rules are covered by integration/dbtests/70_*).
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const U = "acc46528-dbf5-40f7-b1ef-781aa4493dd9", ST = "11111111-1111-4111-8111-111111111111";
process.env.S3_BUCKET_NAME = "b"; process.env.S3_REGION = "us-east-2";
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 7)]);
const SRC_KEY = `private-inventory/${U}/${"a".repeat(64)}.proc.jpg`;

let calls, db, objs;
const dbPath = require.resolve("../netlify/functions/lib/hero-orders-db");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { rpc: async (fn, args) => { calls.push([fn, args]); return db[fn](args); } } };
const hs = require("../netlify/functions/lib/hero-store");
hs.setBackend({
  put: async (k, b) => { objs.set(k, b); }, get: async (k) => { if (!objs.has(k)) throw new Error("nf"); return objs.get(k); },
  head: async (k) => objs.has(k) ? { size: objs.get(k).length } : null, getRange: async (k, a, b) => objs.get(k).slice(a, b + 1),
  del: async (k) => { objs.delete(k); }, exists: async (k) => objs.has(k), copy: async () => {}, signedGet: async () => "x", signedPut: async () => "x",
});
const lib = require("../netlify/functions/lib/disclosure-original");
const source = (over = {}) => ({ ok: true, data: { ok: true, slug: "2525-demo-st", room: "Kitchen & Bar", existing: null, source: { asset_id: "s-1", s3_key: `private-inventory/${U}/${"a".repeat(64)}.jpg`, processing_key: SRC_KEY, sha256: "a".repeat(64), width: 3000, height: 2000 }, ...over } });
const reset = () => { calls = []; objs = new Map([[SRC_KEY, jpeg]]); db = { disclosure_requirement_mark: async () => ({ ok: true, data: { ok: true, state: "pending" } }), disclosure_original_source: async () => source(), disclosure_original_register: async (a) => ({ ok: true, data: { ok: true, reused: false, asset_id: "d-1", s3_key: a.p_key } }) }; };

test("publishes a public copy under listings/<slug>/originals/, never reusing the private key, and registers it", async () => {
  reset();
  const r = await lib.publishDisclosureOriginal(U, ST);
  assert.ok(r.ok); assert.strictEqual(r.reused, false);
  assert.match(r.s3Key, /^listings\/2525-demo-st\/originals\/kitchen-bar-aaaaaaaaaaaa\.jpg$/);
  assert.ok(objs.has(r.s3Key)); assert.ok(!r.url.includes("private-inventory"));
  assert.strictEqual(r.url, `https://b.s3.us-east-2.amazonaws.com/${r.s3Key}`);
  assert.ok(objs.has(SRC_KEY), "the private source is untouched");
  const reg = calls.find((c) => c[0] === "disclosure_original_register")[1];
  assert.strictEqual(reg.p_bytes, jpeg.length); assert.match(reg.p_sha, /^[0-9a-f]{64}$/);
});
test("an already published original is returned as it is: nothing is copied or registered", async () => {
  reset(); db.disclosure_original_source = async () => source({ existing: { asset_id: "d-9", s3_key: "listings/2525-demo-st/originals/x.jpg" } });
  const r = await lib.publishDisclosureOriginal(U, ST);
  assert.ok(r.ok && r.reused && r.assetId === "d-9"); assert.strictEqual(objs.size, 1); assert.ok(!calls.some((c) => c[0] === "disclosure_original_register"));
});
test("unverified, pending, frozen, inactive, ambiguous or someone else's: refused, nothing stored, nothing inferred", async () => {
  for (const e of ["NO_VERIFIED_SOURCE", "FROZEN", "REGISTRY_NOT_ACTIVE", "SLUG_AMBIGUOUS", "NOT_OWNER"]) {
    reset(); db.disclosure_original_source = async () => ({ ok: true, data: { ok: false, error: e } });
    const r = await lib.publishDisclosureOriginal(U, ST); assert.deepStrictEqual([r.ok, r.error], [false, e]); assert.strictEqual(objs.size, 1);
  }
});
test("database unreachable: UNAVAILABLE, nothing stored", async () => { reset(); db.disclosure_original_source = async () => ({ ok: false }); const r = await lib.publishDisclosureOriginal(U, ST); assert.strictEqual(r.error, "UNAVAILABLE"); assert.strictEqual(objs.size, 1); });
test("a source key outside this owner's private folder is refused", async () => {
  reset(); db.disclosure_original_source = async () => source({ source: { asset_id: "s", s3_key: "private-inventory/other/x.jpg", processing_key: "private-inventory/00000000-0000-4000-8000-000000000000/x.jpg" } });
  assert.strictEqual((await lib.publishDisclosureOriginal(U, ST)).error, "BAD_SOURCE");
});
test("a non-image or oversized source is refused and nothing is published", async () => {
  reset(); objs.set(SRC_KEY, Buffer.from("not an image at all, plain text")); assert.strictEqual((await lib.publishDisclosureOriginal(U, ST)).error, "BAD_TYPE");
  reset(); objs.set(SRC_KEY, Buffer.alloc(13 * 1024 * 1024)); assert.strictEqual((await lib.publishDisclosureOriginal(U, ST)).error, "TOO_LARGE"); assert.strictEqual(objs.size, 1);
});
test("if the database refuses the registration the copied object is removed", async () => {
  reset(); db.disclosure_original_register = async () => ({ ok: true, data: { ok: false, error: "BAD_KEY" } });
  const r = await lib.publishDisclosureOriginal(U, ST); assert.strictEqual(r.error, "BAD_KEY"); assert.strictEqual(objs.size, 1);
});
test("two Hero Shots racing for the same original end with one stored photograph", async () => {
  reset(); db.disclosure_original_register = async () => ({ ok: true, data: { ok: true, reused: true, asset_id: "d-1", s3_key: "listings/2525-demo-st/originals/winner.jpg" } });
  objs.set("listings/2525-demo-st/originals/winner.jpg", jpeg);
  const r = await lib.publishDisclosureOriginal(U, ST); assert.ok(r.ok && r.reused && r.s3Key.endsWith("winner.jpg")); assert.strictEqual(objs.size, 2);
});
test("resolveHeroOriginals maps only public listings/…/originals keys and never a private one", async () => {
  reset(); db.compliance_hero_originals = async () => ({ ok: true, data: [
    { staged_url: "u1", original_key: "listings/a/originals/k.jpg" }, { staged_url: "u2", original_key: "private-inventory/x/y.jpg" }, { staged_url: "u3", original_key: "listings/a/finals/f.jpg" }] });
  const m = await lib.resolveHeroOriginals(["u1", "u2", "u3", "u1", ""]);
  assert.deepStrictEqual(Object.keys(m), ["u1"]); assert.deepStrictEqual(calls[0][1].p_staged_urls, ["u1", "u2", "u3"]);
  db.compliance_hero_originals = async () => ({ ok: false }); assert.deepStrictEqual(await lib.resolveHeroOriginals(["u1"]), {});
  assert.deepStrictEqual(await lib.resolveHeroOriginals([]), {});
});
test("hooks: the action, the add-image step and the page lookup exist and only fill an absent original", () => {
  const fs = require("fs"), r = (f) => fs.readFileSync(path.join(__dirname, "..", "netlify/functions", f), "utf8");
  assert.match(r("listing-asset.js"), /action === "publish_disclosure_original"/);
  assert.match(r("project-manage.js"), /if \(!imageEntry\.originalUrl\)[\s\S]{0,200}publishDisclosureOriginal/);
  assert.match(r("compliance-page.js"), /!im\.originalUrl && im\.stagedUrl/);
});

test("a failed publication keeps everything, records an actionable pending state and says so (never silent); the retry is the same call", async () => {
  reset(); db.disclosure_original_register = async () => ({ ok: true, data: { ok: false, error: "CONFLICT" } });
  const r = await lib.publishDisclosureOriginal(U, ST);
  assert.deepStrictEqual([r.ok, r.error, r.pending], [false, "CONFLICT", true]);
  const m = calls.find((c) => c[0] === "disclosure_requirement_mark")[1]; assert.deepStrictEqual([m.p_staged, m.p_reason], [ST, "CONFLICT"]);
  assert.strictEqual(objs.size, 1, "no stray object; the private source is untouched");
  db.disclosure_original_register = async (a) => ({ ok: true, data: { ok: true, reused: false, asset_id: "d-2", s3_key: a.p_key } });   // recovery
  const again = await lib.publishDisclosureOriginal(U, ST); assert.ok(again.ok);
});
test("not applicable (legacy/frozen/inactive): the refusal is reported but no pending state is claimed", async () => {
  reset(); db.disclosure_original_source = async () => ({ ok: true, data: { ok: false, error: "REGISTRY_NOT_ACTIVE" } });
  db.disclosure_requirement_mark = async () => ({ ok: true, data: { ok: false, error: "NOT_APPLICABLE" } });
  const r = await lib.publishDisclosureOriginal(U, ST); assert.deepStrictEqual([r.ok, r.pending], [false, false]);
});
test("database down: UNAVAILABLE is returned (the caller warns the subscriber), nothing is claimed recorded", async () => {
  reset(); db.disclosure_original_source = async () => ({ ok: false }); const r = await lib.publishDisclosureOriginal(U, ST);
  assert.deepStrictEqual([r.error, r.pending], ["UNAVAILABLE", false]); assert.ok(!calls.some((c) => c[0] === "disclosure_requirement_mark"));
});
test("readiness and pending lookups pass through; failures degrade to empty/UNAVAILABLE", async () => {
  reset(); db.disclosure_ready = async () => ({ ok: true, data: { ok: true, ready: false, unresolved: [{ stagedId: ST }] } });
  assert.strictEqual((await lib.readiness(U, ST)).ready, false);
  db.compliance_pending_staged = async () => ({ ok: true, data: [{ staged_url: "u1" }] }); assert.ok((await lib.pendingStaged(["u1", "u2"])).has("u1"));
  db.compliance_pending_staged = async () => ({ ok: false }); assert.strictEqual((await lib.pendingStaged(["u1"])).size, 0);
  db.disclosure_ready = async () => ({ ok: false }); assert.strictEqual((await lib.readiness(U, ST)).error, "UNAVAILABLE");
});
test("hooks: add-image warns on pending, the page withholds pending Hero Shots, the action exposes readiness", () => {
  const fs = require("fs"), r = (f) => fs.readFileSync(path.join(__dirname, "..", "netlify/functions", f), "utf8");
  assert.match(r("project-manage.js"), /dr\.pending[\s\S]{0,200}complianceWarning = "Your Hero Shot is saved\./);
  assert.match(r("compliance-page.js"), /pendingStaged[\s\S]{0,300}hidden: true/);
  assert.match(r("listing-asset.js"), /action === "disclosure_ready"/);
});

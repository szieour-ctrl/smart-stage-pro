"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const lib = require("../netlify/functions/lib/agent-marketing-lipsync-test-lib");

const asset = (extra) => ({ id: "a1", asset_key: "k/img.png", generation: { state: "done", format: "9x16", ...(extra || {}) } });
function deps(over) {
  const saved = [], puts = [];
  const d = {
    now: () => 1000, id: () => "t1", tts: async () => Buffer.from("mp3"), put: async (k, b, t) => puts.push([k, t]),
    presign: async (k) => "https://s3/" + k, imageBuffer: async () => Buffer.from("img"), vision: async () => '{"face_height_fraction": 0.1}',
    heygen: { create: async (a) => { d.sent = a; return { videoId: "v1" }; }, get: async () => ({ status: "processing" }), download: async () => Buffer.from("mp4") },
    keys: { audio: (id) => `p/${id}.mp3`, clip: (id) => `p/${id}.mp4` }, save: async (t) => saved.push(t), ...(over || {}),
  };
  d.saved = saved; d.puts = puts; return d;
}

test("pickLine: own words win, tags removed, capped at 20 words", () => {
  assert.strictEqual(lib.pickLine({ narrationExcerpt: "x" }, "Hello there"), "Hello there");
  assert.strictEqual(lib.pickLine({ narrationExcerpt: "[calm] Hi friend." }), "Hi friend.");
  assert.ok(lib.pickLine({ narrationExcerpt: Array(40).fill("word").join(" ") }).split(" ").length <= 20);
  assert.strictEqual(lib.pickLine({}), lib.DEFAULT_LINE);
});
test("parseFace and faceNote", () => {
  assert.strictEqual(lib.parseFace('ok {"face_height_fraction": 0.12}'), 0.12);
  assert.strictEqual(lib.parseFace("nope"), null);
  assert.match(lib.faceNote(0.1), /small/);
  assert.doesNotMatch(lib.faceNote(0.3), /small/);
});
test("start sends the image and the voice clip to HeyGen with the right shape", async () => {
  const d = deps(), r = await lib.start({ asset: asset(), assets: [asset()], scene: { narrationExcerpt: "Sellers stall." }, deps: d });
  assert.strictEqual(r.test.status, "pending"); assert.strictEqual(r.test.face, 0.1);
  assert.strictEqual(d.sent.aspect, "9:16"); assert.match(d.sent.imageUrl, /img\.png/); assert.match(d.sent.audioUrl, /t1\.mp3/);
  assert.strictEqual(d.saved[0][0].videoId, "v1");
});
test("start: 16x9 uses 16:9; unknown shape and not-ready are refused; voice failure sends nothing to HeyGen", async () => {
  const d = deps(); await lib.start({ asset: asset({ format: "16x9" }), assets: [], scene: {}, deps: d }); assert.strictEqual(d.sent.aspect, "16:9");
  assert.strictEqual((await lib.start({ asset: asset({ format: "1x1" }), assets: [], scene: {}, deps: deps() })).error.status, 400);
  assert.strictEqual((await lib.start({ asset: asset({ state: "generating" }), assets: [], scene: {}, deps: deps() })).error.status, 409);
  const bad = deps({ tts: async () => { throw new Error("no voice"); } });
  assert.strictEqual((await lib.start({ asset: asset(), assets: [], scene: {}, deps: bad })).error.status, 502); assert.strictEqual(bad.sent, undefined);
});
test("start: face check failing does not block; running try is not doubled; project cap holds", async () => {
  const d = deps({ vision: async () => { throw new Error("x"); } });
  assert.strictEqual((await lib.start({ asset: asset(), assets: [], scene: {}, deps: d })).test.face, null);
  const running = asset({ lipsyncTests: [{ id: "old", status: "pending", at: 900, line: "x", aspect: "9:16" }] });
  const d2 = deps(); const r = await lib.start({ asset: running, assets: [running], scene: {}, deps: d2 }); assert.ok(r.already); assert.strictEqual(d2.sent, undefined);
  const full = asset({ lipsyncTests: Array(lib.MAX_PER_PROJECT).fill({ id: "z", status: "done" }) });
  assert.strictEqual((await lib.start({ asset: full, assets: [full], scene: {}, deps: deps() })).error.status, 429);
});
test("status: pending stays pending, done stores the clip, failed and timeout are reported", async () => {
  const pend = asset({ lipsyncTests: [{ id: "t1", status: "pending", videoId: "v1", at: 900 }] });
  assert.strictEqual((await lib.status({ asset: pend, testId: "t1", deps: deps() })).test.status, "pending");
  const ok = deps({ heygen: { get: async () => ({ status: "completed", videoUrl: "https://h/x.mp4", duration: 6 }), download: async () => Buffer.from("m") } });
  const r = await lib.status({ asset: pend, testId: "t1", deps: ok });
  assert.strictEqual(r.test.status, "done"); assert.match(r.test.clipUrl, /t1\.mp4/); assert.deepStrictEqual(ok.puts[0], ["p/t1.mp4", "video/mp4"]);
  const bad = deps({ heygen: { get: async () => ({ status: "failed", failure: "face not found" }) } });
  assert.match((await lib.status({ asset: pend, testId: "t1", deps: bad })).test.error, /face not found/);
  const late = deps({ now: () => 900 + lib.MAX_WAIT_MS + 1 });
  assert.strictEqual((await lib.status({ asset: pend, testId: "t1", deps: late })).test.status, "failed");
  assert.strictEqual((await lib.status({ asset: pend, testId: "nope", deps: deps() })).error.status, 404);
});
test("endpoint and page are wired, and the live switch is required", () => {
  const ep = fs.readFileSync(__dirname + "/../netlify/functions/agent-marketing-images.js", "utf8"), pg = fs.readFileSync(__dirname + "/../agent-marketing.html", "utf8");
  assert.match(ep, /lipsync_test_start/); assert.match(ep, /lipLib\.live\(process\.env\)\) return reply\(503/); assert.match(ep, /am\.isEnabledFor\(userId\)/);
  assert.match(pg, /data-lip="start"/); assert.match(pg, /lipsync_test_status/);
});

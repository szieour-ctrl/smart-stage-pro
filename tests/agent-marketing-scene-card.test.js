// "My scene image" (Nov 29, 2026, Sam): the opening/closing card shows the subscriber's own approved Image of you, animated, one clip per format.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const L = require("../netlify/functions/lib/agent-marketing-lipsync-lib");
const S = require("../netlify/functions/lib/agent-marketing-scene-card-lib");
const img = require("../netlify/functions/lib/agent-marketing-images-lib");

const audio = { key: "agent-marketing-assets/u/p/j/narration.mp3" };
const LIVE = { HEYGEN_API_KEY: "k", AGENT_MARKETING_HEYGEN_LIVE: "approved" };
const manifest = () => ({ scenes: [
  { n: 1, composition: "opening_headline_focus", window: { start: 0, end: 5 }, visual: { image_keys: { "9x16": "i1_tall", "16x9": "i1_wide" } } },
  { n: 2, composition: "stat_big_number", window: { start: 5, end: 30 }, visual: { image_keys: {} } },
  { n: 3, composition: "closing_headline_focus", window: { start: 30, end: 40 }, visual: { image_keys: { "9x16": "i3_tall", "16x9": "i3_wide" } } },
] });
function rig() {
  const log = { creates: [], badge: 0, puts: [] }; let v = 0;
  return { log, deps: {
    cutExcerpt: async () => Buffer.from("mp3"), put: async (k) => { log.puts.push(k); }, presign: async (k) => `https://s3/${k}`,
    badgeImage: async (k) => { log.badge++; return k + "_badge"; },
    heygen: { create: async (a) => { log.creates.push(a); return { videoId: `v${++v}` }; }, get: async (id) => ({ status: "completed", videoUrl: `https://f/${id}.mp4`, duration: 5 }), download: async () => Buffer.from("mp4") },
    saveState: async () => {}, sleep: async () => {}, now: (() => { let t = 0; return () => (t += 1); })(),
  } };
}
const job = { id: "amj-1", assets: { audio, lipsync: { requested: true } } };

test("scene option: the opening makes one clip per format from its own picture at its own shape; the closing keeps its single shared headshot clip", async () => {
  const { deps, log } = rig();
  const r = await L.prepareLipSync({ job, manifest: manifest(), audio, headshotKey: "hs", scene: { roles: ["opening"], formats: ["9x16", "16x9"], images: { 1: { "9x16": "i1_tall", "16x9": "i1_wide" } } }, env: LIVE, deps });
  assert.strictEqual(log.creates.length, 3);
  const op = log.creates.filter((c) => /i1_/.test(c.imageUrl));
  assert.deepStrictEqual(op.map((c) => [c.aspect, c.imageUrl.replace("https://s3/", "")]).sort(), [["16:9", "i1_wide"], ["9:16", "i1_tall"]], "sent exactly as stored, no badge crop");
  assert.strictEqual(log.creates.filter((c) => c.aspect === "4:5" || c.aspect === "1:1").length, 1);
  const s1 = r.manifest.scenes[0].lipsync;
  assert.strictEqual(s1.mode, "scene"); assert.deepStrictEqual(Object.keys(s1.clip_keys).sort(), ["16x9", "9x16"]);
  assert.ok(r.manifest.scenes[2].lipsync.clip_key && !r.manifest.scenes[2].lipsync.mode);
  assert.strictEqual(r.report.filter((x) => x.mode === "scene").length, 2);
});
test("scene option on both cards is four clips; with no scene choice it is the same two as before", async () => {
  const a = rig();
  await L.prepareLipSync({ job, manifest: manifest(), audio, headshotKey: "hs", scene: { roles: ["opening", "closing"], formats: ["9x16", "16x9"], images: { 1: { "9x16": "a", "16x9": "b" }, 3: { "9x16": "c", "16x9": "d" } } }, env: LIVE, deps: a.deps });
  assert.strictEqual(a.log.creates.length, 4);
  const b = rig();
  await L.prepareLipSync({ job, manifest: manifest(), audio, headshotKey: "hs", env: LIVE, deps: b.deps });
  assert.strictEqual(b.log.creates.length, 2);
});
test("scene option with one format selected makes one clip for that card; a missing picture falls back to the normal clip", async () => {
  const a = rig();
  await L.prepareLipSync({ job, manifest: manifest(), audio, headshotKey: "hs", scene: { roles: ["opening"], formats: ["16x9"], images: { 1: { "16x9": "b" } } }, env: LIVE, deps: a.deps });
  assert.strictEqual(a.log.creates.filter((c) => c.imageUrl.endsWith("/b")).length, 1);
  const b = rig();
  await L.prepareLipSync({ job, manifest: manifest(), audio, headshotKey: "hs", scene: { roles: ["opening"], formats: ["9x16"], images: {} }, env: LIVE, deps: b.deps });
  assert.strictEqual(b.log.creates.length, 2);
});
test("eligibility: only an approved, finished Image of you in every chosen format; opening is the first scene, closing the last", () => {
  const narrative = { scenes: [{}, {}, {}, {}] };
  const row = (i, f, extra) => ({ scene_index: i, status: "approved", asset_key: "k", generation: { state: "done", format: f, kind: "agent_scene" }, ...(extra || {}) });
  assert.strictEqual(S.sceneIndexFor(narrative, "opening"), 0); assert.strictEqual(S.sceneIndexFor(narrative, "closing"), 3);
  assert.ok(S.eligible({ narrative, assets: [row(0, "9x16"), row(0, "16x9")], role: "opening", formats: ["9x16", "16x9"] }).ok);
  assert.match(S.eligible({ narrative, assets: [row(0, "9x16")], role: "opening", formats: ["9x16", "16x9"] }).reason, /16:9/);
  const concept = row(0, "9x16"); concept.generation.kind = "concept";
  assert.strictEqual(S.eligible({ narrative, assets: [concept], role: "opening", formats: ["9x16"] }).ok, false);
  assert.strictEqual(S.eligible({ narrative, assets: [row(0, "9x16", { status: "pending" })], role: "opening", formats: ["9x16"] }).ok, false);
  assert.deepStrictEqual(S.cleanCards({ opening: "scene", closing: "seated", x: "scene" }), { opening: "scene", closing: "seated" });
  assert.deepStrictEqual(S.cleanCards({ opening: "bogus" }), {});
});
test("Image of you on the opening and closing scenes faces the camera; other scenes and concept images are unchanged", () => {
  const n = { scenes: [{}, {}, {}] };
  assert.ok(img.isEdgeScene(n, 0) && img.isEdgeScene(n, 2) && !img.isEdgeScene(n, 1));
  for (const f of ["9x16", "16x9"]) {
    assert.ok(img.buildFormatPrompt({ kind: "agent_scene", scenePrompt: "kitchen", format: f, facing: true }).includes(img.FACING_RULE));
    assert.ok(!img.buildFormatPrompt({ kind: "agent_scene", scenePrompt: "kitchen", format: f }).includes(img.FACING_RULE));
    assert.ok(!img.buildFormatPrompt({ kind: "concept", scenePrompt: "street", format: f, facing: true }).includes(img.FACING_RULE));
  }
});
test("wiring: renderer gets the clips, the request is checked, the page offers the choice", () => {
  const prep = require("../netlify/functions/agent-marketing-prepare-background.js");
  const m = { audio: { narration_key: "n" }, scenes: [{ visual: { image_keys: { "9x16": "i1" } }, lipsync: { mode: "scene", clip_keys: { "9x16": "c1", "16x9": "c2" } } }] };
  assert.deepStrictEqual([...prep.dispatchKeys(m, "hs")].sort(), ["c1", "c2", "hs", "i1", "n"]);
  const rd = fs.readFileSync(__dirname + "/../netlify/functions/agent-marketing-render.js", "utf8"), pg = fs.readFileSync(__dirname + "/../agent-marketing.html", "utf8");
  assert.match(rd, /sceneCard\.eligible/); assert.match(rd, /My scene image is animated with lip sync/);
  assert.match(pg, /My scene image \(animated\)/); assert.match(pg, /sceneAvail\(/);
});
test("the closing card uses the approved Image of you instead of the brand plate, and the wide prompt keeps the left side open", () => {
  const prep = fs.readFileSync(__dirname + "/../netlify/functions/agent-marketing-prepare-background.js", "utf8");
  assert.match(prep, /sceneRole\) \{[\s\S]{0,400}generation\.kind === "agent_scene"[\s\S]{0,200}continue;[\s\S]{0,40}\}\s*\n\s*if \(n\.kind === "plate"\)/);
  assert.match(img.buildFormatPrompt({ kind: "agent_scene", scenePrompt: "x", format: "16x9", facing: true }), /right half/);
  assert.doesNotMatch(img.buildFormatPrompt({ kind: "agent_scene", scenePrompt: "x", format: "9x16", facing: true }), /right half/);
});
test("an animated scene is limited to 24 spoken words, checked at the storyboard and again before the Reel starts (before any paid call)", () => {
  const words = (n) => Array(n).fill("word").join(" ");
  const narrative = { scenes: [{ narrationExcerpt: words(24) }, { narrationExcerpt: words(5) }, { narrationExcerpt: "[calm] " + words(25) }] };
  const row = (i, f) => ({ scene_index: i, status: "approved", asset_key: "k", generation: { state: "done", format: f, kind: "agent_scene" } });
  assert.strictEqual(S.MAX_WORDS, 24);
  assert.strictEqual(S.sceneWords(narrative, "opening"), 24); assert.strictEqual(S.sceneWords(narrative, "closing"), 25, "audio tags are not spoken words");
  assert.ok(S.eligible({ narrative, assets: [row(0, "9x16")], role: "opening", formats: ["9x16"] }).ok);
  const over = S.eligible({ narrative, assets: [row(2, "9x16")], role: "closing", formats: ["9x16"] });
  assert.strictEqual(over.ok, false); assert.match(over.reason, /25 words[\s\S]*24 words/);
  const rd = fs.readFileSync(__dirname + "/../netlify/functions/agent-marketing-render.js", "utf8");
  assert.match(rd, /sceneCard\.eligible/); assert.doesNotMatch(rd, /elevenlabs/i, "the render request makes no voice; the check runs here, before any paid call");
  const pg = fs.readFileSync(__dirname + "/../agent-marketing.html", "utf8");
  assert.match(pg, /MAX_ANIM_WORDS = 24/); assert.match(pg, /function wordLine\(/); assert.match(pg, /limit " \+ MAX_ANIM_WORDS/);
});
test("series scripts: the opening and closing scenes are cut at 24 words or fewer; other templates split as before", () => {
  const P = require("../netlify/functions/lib/agent-marketing-plan-lib"), am = require("../netlify/functions/lib/agent-marketing-lib");
  const t = "The highest offer on paper isn't always the best deal. My first step with every seller is a plain-language walk through the timeline — so you always know what happens next and who's responsible for it. Pricing comes next, and it starts with what buyers actually paid for homes like yours, not what sellers hoped for. Then we plan the launch: photos, timing, and the first weekend of showings, so the right buyers see it first. Offers arrive, and we compare them on terms, timing and certainty, not only on price. Drop a question in the comments, or message me the word PRICING, and I'll show you what that first step looks like for you.";
  const plain = P.segmentNarration(t, 45), edge = P.segmentNarration(t, 45, { edgeCap: S.MAX_WORDS });
  assert.strictEqual(am.countWords(plain.segments[0]), 35, "unchanged without the cap");
  const counts = edge.segments.map((x) => am.countWords(x));
  assert.ok(counts[0] <= S.MAX_WORDS && counts[counts.length - 1] <= S.MAX_WORDS, `edges ${counts}`);
  assert.ok(counts[0] >= 18, "the opening still has hook length, not just one short sentence");
  assert.strictEqual(edge.segments.join(" ").replace(/\s+/g, " "), t, "no word lost or moved out of order");
  const src = fs.readFileSync(__dirname + "/../netlify/functions/lib/agent-marketing-plan-lib.js", "utf8");
  assert.match(src, /isSeriesTemplate\(project\.template\) \? \{ edgeCap: EDGE_SCENE_WORDS \}/); assert.match(src, /EDGE_SCENE_WORDS = 24/);
});

test("Article-Led Writer scripts: a whole opening or closing sentence of about the right length stays whole; a long one is cut at a clause", () => {
  const P = require("../netlify/functions/lib/agent-marketing-plan-lib"), am = require("../netlify/functions/lib/agent-marketing-lib");
  const say = (n, w) => Array.from({ length: n }, (_, i) => w + i).join(" ");
  const run = (first, last) => { const text = [first, `${say(20, "c")}.`, `${say(22, "d")}.`, `${say(18, "e")}.`, `${say(12, "f")}.`, last].join(" "); const s = P.segmentNarration(text, 45, { writerEdges: true }).segments; assert.strictEqual(s.join(" "), text); const n = s.map((x) => am.countWords(x)); return [n[0], n[n.length - 1]]; };
  assert.deepStrictEqual(run(`${say(19, "a")}.`, `${say(20, "g")}.`), [19, 20], "not cut mid-sentence to reach a number");
  assert.deepStrictEqual(run(`${say(9, "a")}, ${say(15, "b")}, ${say(30, "h")}.`, `${say(26, "g")}.`), [24, 26]);
});

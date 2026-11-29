const test = require("node:test");
const assert = require("node:assert");
const rpt = require("../netlify/functions/lib/agent-marketing-repeat-lib");
const assetsLib = require("../netlify/functions/lib/agent-marketing-assets-lib");

const scenes = [
  { visualSource: "BRAND_CARD" },
  { visualSource: "GPT_IMAGE_2_CONCEPT", aiGenerationPrompt: "a" },
  { visualSource: "GPT_IMAGE_2_CONCEPT", aiGenerationPrompt: "b" },
  { visualSource: "CONCEPT_REUSE", reuseOfScene: 2 },
  { visualSource: "GPT_IMAGE_2_CONCEPT", aiGenerationPrompt: "c" },
  { visualSource: "BRAND_CARD" },
];
const F = ["9x16", "16x9"];
const idsOf = (extra) => rpt.identities(Object.assign({ scenes, approved: [], own: new Map(), formats: F }, extra));

test("a re-framed scene next to the scene it copies is a repeat in every format", () => {
  const r = rpt.repeats(idsOf());
  assert.deepStrictEqual(r.map((x) => [x.a, x.b, x.formats]), [[2, 3, F]]);
  assert.match(rpt.messages(rpt.status(idsOf(), []))[0], /Scenes 3 and 4 use the same image in 9:16 and 16:9\./);
});

test("brand cards and different generated scenes never count as repeats", () => {
  const ids = idsOf();
  assert.strictEqual(ids["9x16"][0], null);
  assert.ok(!rpt.repeats(ids).some((x) => x.a === 1 || x.a === 4));
});

test("keeping the repeat clears it for that pair and format only", () => {
  const ids = idsOf();
  const acks = rpt.keep([], ids, 2, 3, ["16x9"]);
  assert.deepStrictEqual(rpt.unresolved(ids, acks, F).map((p) => p.open), [["9x16"]]);
  assert.deepStrictEqual(rpt.unresolved(ids, acks, ["16x9"]), []);
  const both = rpt.keep(acks, ids, 2, 3, null);
  assert.deepStrictEqual(rpt.unresolved(ids, both, F), []);
});

test("a kept repeat stops counting when either scene gets its own image", () => {
  const acks = rpt.keep([], idsOf(), 2, 3, null);
  const own = new Map([[3, { key: "photo-1" }]]);
  const ids = idsOf({ own });
  assert.deepStrictEqual(rpt.repeats(ids), []);
  assert.strictEqual(rpt.stillKept(acks, ids).length, 0);
});

test("a re-framed scene with a generated image approved in every format is no longer a copy", () => {
  const approved = F.map((f) => ({ scene_index: 3, format: f, asset_key: "k3" + f }));
  assert.deepStrictEqual(rpt.repeats(idsOf({ approved })), []);
  const half = [approved[0]];
  assert.strictEqual(rpt.repeats(idsOf({ approved: half })).length, 1, "a replacement in one format only leaves the scene re-framed");
});

test("the same own photo on two neighbouring scenes is a repeat", () => {
  const own = new Map([[1, { key: "p" }], [2, { key: "p" }]]);
  const r = rpt.repeats(idsOf({ own }));
  assert.ok(r.some((x) => x.a === 1 && x.b === 2));
});

test("final image keys are read per format: one format can repeat while the other does not", () => {
  const keys = [{}, { "9x16": "a", "16x9": "b" }, { "9x16": "c", "16x9": "d" }, { "9x16": "e", "16x9": "d" }];
  const open = rpt.fromKeys(keys, 4, F, []);
  assert.deepStrictEqual(open, [{ a: 2, b: 3, format: "16x9" }]);
  assert.deepStrictEqual(rpt.fromKeys(keys, 4, ["9x16"], []), []);
  assert.deepStrictEqual(rpt.fromKeys(keys, 4, F, [{ a: 2, b: 3, format: "16x9", id: "x" }]), []);
});

test("the render plan uses the scene's own image once it replaces a re-framed one", () => {
  const n = { scenes: scenes.map((s, i) => ({ ...s, index: i })) };
  assert.strictEqual(assetsLib.imageNeeds(n, [], {})[3].kind, "reuse");
  assert.strictEqual(assetsLib.imageNeeds(n, [], { replaced: new Set([3]) })[3].kind, "generate");
  assert.strictEqual(assetsLib.imageNeeds(n, [3], { replaced: new Set([3]) })[3].kind, "own");
});

test("the planner is told to vary neighbouring scenes for series Reels only; other templates' prompt is unchanged", () => {
  const plan = require("../netlify/functions/lib/agent-marketing-plan-lib");
  const base = plan.buildStoryboardSystemPrompt();
  assert.ok(!/S3\./.test(base));
  assert.strictEqual(plan.buildStoryboardSystemPrompt(undefined, { template: "local_market_insider" }), base);
  const series = plan.buildStoryboardSystemPrompt(undefined, { template: "agent_review_highlights" });
  assert.match(series, /S3\. When neighbouring scenes make different points/);
  assert.match(series, /do not plan CONCEPT_REUSE for a scene right after/);
});

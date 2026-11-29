// Seated-at-desk presenter picture (Nov 29, 2026): the approved pose reaches the renderer and the lip-sync step; without it nothing changes.
const test = require("node:test");
const assert = require("node:assert");
const pose = require("../netlify/functions/lib/agent-marketing-pose-lib");
const fit = require("../netlify/functions/lib/agent-marketing-overlay-fit-lib");
const prep = require("../netlify/functions/agent-marketing-prepare-background");

const sheet = (rows) => async () => ({ data: rows });
test("seatedDesk returns the approved seated-at-desk crop, and null when it is missing or left out", async () => {
  const got = await pose.seatedDesk("u", sheet([{ id: "a0", panel_index: 0, s3_key: "k0" }, { id: "a1", panel_index: 1, s3_key: "k1" }]));
  assert.deepStrictEqual({ id: got.id, key: got.key, asset: got.assetId }, { id: "seated_desk", key: "k1", asset: "a1" });
  assert.strictEqual(await pose.seatedDesk("u", sheet([{ id: "a0", panel_index: 0, s3_key: "k0" }])), null);
  assert.strictEqual(await pose.seatedDesk("u", async () => { throw new Error("db down"); }), null, "a sheet that cannot be read never stops a Reel");
});

test("the renderer is given the pose's download link, beside the headshot", () => {
  const manifest = { audio: { narration_key: "n" }, brand: { headshot_key: "hs", presenter_key: "pose" }, scenes: [] };
  const keys = prep.dispatchKeys(manifest, "hs");
  assert.ok(keys.has("pose") && keys.has("hs"));
  const plain = prep.dispatchKeys({ audio: { narration_key: "n" }, brand: { headshot_key: "hs" }, scenes: [] }, "hs");
  assert.ok(!plain.has("pose"));
});

test("overlay fit: opening and closing are measured in the presenter geometry only when the subscriber has the pose", async () => {
  const seen = [];
  const measureFn = async (body) => { seen.push(body.items.map((x) => [x.kind, !!x.presenter])); return body.formats.flatMap((f) => body.items.map((x) => ({ id: x.id, format: f, ok: true }))); };
  const args = { ov: { hook: "A hook", value: ["One"], takeaway: "Take this away now", emotional: "Feel calm" }, labels: { title: "T", kind: "K", eyebrow: "E", review: {} }, reviewText: "x", scenes: [{ narrationExcerpt: "a" }, { narrationExcerpt: "b" }], measureFn };
  await fit.check({ ...args, presenter: true });
  await fit.check({ ...args });
  assert.deepStrictEqual(seen[0].filter((x) => x[0] !== "expert"), [["opening", true], ["closing", true]]);
  assert.deepStrictEqual(seen[1].filter((x) => x[0] !== "expert"), [["opening", false], ["closing", false]]);
});

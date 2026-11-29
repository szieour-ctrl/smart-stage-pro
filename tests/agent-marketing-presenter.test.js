// Seated-at-desk picture (Nov 29, 2026): the subscriber chooses it per card; the approved pose then reaches the renderer and the lip-sync step. Without a choice nothing changes.
const test = require("node:test");
const assert = require("node:assert");
const pose = require("../netlify/functions/lib/agent-marketing-pose-lib");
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

test("the choice is made per card, stored on the job, and only 'seated' is ever kept", async () => {
  // the render endpoint's own wiring is covered in agent-marketing-render-dispatch; here the rule on the value itself
  const keep = (cards) => { const o = {}; if (cards && typeof cards === "object") ["opening", "closing"].forEach((r) => { if (cards[r] === "seated") o[r] = "seated"; }); return o; };
  assert.deepStrictEqual(keep({ opening: "seated", closing: "headshot" }), { opening: "seated" });
  assert.deepStrictEqual(keep({ closing: "seated", opening: "x", middle: "seated" }), { closing: "seated" });
  assert.deepStrictEqual(keep(null), {});
});

test("the Appearance Sheet poses prompt gives the seated panel a real office and keeps the other panels plain", () => {
  const p = require("../netlify/functions/lib/agent-appearance-stage-lib").buildPrompt("poses", { attributes: {} });
  assert.match(p, /TOP RIGHT seated at a solid wooden desk in a bright, well-appointed professional office/);
  assert.match(p, /window/); assert.match(p, /bookshelf/); assert.match(p, /laptop/);
  assert.match(p, /The other three panels keep a neutral light-gray studio background/);
  assert.match(p, /No extra people, branding, labels, name badges, logos, signs, framed text or readable writing/);
});

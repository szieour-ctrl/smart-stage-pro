// The Flare second frame function (demo AI Motion presets). No network.
const test = require("node:test");
const assert = require("node:assert");
const fn = require("../netlify/functions/motion-angle-background");

test("only the renderer can call it, and only for the three two-image motions", async () => {
  process.env.RAILWAY_SECRET = "shh";
  assert.strictEqual((await fn.handler({ headers: {}, body: "{}" })).statusCode, 401);
  const bad = { headers: { "x-railway-secret": "shh" }, body: JSON.stringify({ id: "a".repeat(32), preset: "crane_up", imageUrl: "https://x/y.jpg" }) };
  assert.strictEqual((await fn.handler(bad)).statusCode, 400);
  assert.deepStrictEqual(Object.keys(fn.PROMPTS).sort(), ["orbit_arc", "pan_zoom_reveal", "rack_focus"]);
});

test("output shape follows the photo and lands in the public finals prefix", () => {
  assert.strictEqual(fn.sizeFor(4000, 2667), "1536x1024");
  assert.strictEqual(fn.sizeFor(2000, 3000), "1024x1536");
  assert.strictEqual(fn.angleKey("ab"), "smart-stage-finals/motion-angles/ab.png");
});

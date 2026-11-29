// The picture HeyGen is given (Nov 29, 2026): exactly the clip's shape, cropped around the person, no frame, made once and reused.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const sharp = require("sharp");
const B = require("../netlify/functions/lib/agent-marketing-badge-lib");
// stats() of a region: cut the region out first (sharp's stats ignore a pending extract)
const regionStats = async (buf, region) => sharp(await sharp(buf).extract(region).toBuffer()).stats();

// A wide 3:2 studio-style photo: light wall, a darker "person" block in the middle, plus a 12px dark frame baked around the edge.
async function widePhoto({ frame = false } = {}) {
  const w = 1200, h = 800;
  let img = sharp({ create: { width: w, height: h, channels: 3, background: "#d9d9d9" } })
    .composite([{ input: { create: { width: 260, height: 520, channels: 3, background: "#1d2a44" } }, left: 470, top: 280 },
                { input: { create: { width: 150, height: 190, channels: 3, background: "#c98f6b" } }, left: 525, top: 90 }]);
  let buf = await img.jpeg().toBuffer();
  if (frame) buf = await sharp(buf).extend({ top: 12, bottom: 12, left: 12, right: 12, background: "#101010" }).jpeg().toBuffer();
  return buf;
}

test("derived key sits beside the original and names the shape", () => {
  assert.strictEqual(B.derivedKey("smart-stage-marketing/branding/u/headshot_1.jpg", "1:1"), "smart-stage-marketing/branding/u/headshot_1_badge_1x1_v1.jpg");
  assert.strictEqual(B.derivedKey("a/pose.png", "16:9"), "a/pose_badge_16x9_v1.jpg");
});

test("a wide photo becomes exactly a square, 4:5 or 16:9 picture - nothing left for HeyGen to pad", async () => {
  const src = await widePhoto();
  for (const [aspect, w, h] of [["1:1", 1024, 1024], ["4:5", 1024, 1280], ["16:9", 1280, 720]]) {
    const out = await B.makeBadge(src, aspect);
    const m = await sharp(out).metadata();
    assert.deepStrictEqual([m.width, m.height, m.format], [w, h, "jpeg"], aspect);
  }
});

test("the square crop is full height: the person fills more of the frame than in the wide photo (no letterbox)", async () => {
  const out = await B.makeBadge(await widePhoto(), "1:1");
  // in the source the person block (y 90-800 of 800) spans the full height; in a square cut from the middle the sides are gone, not the top or bottom
  const top = await regionStats(out, { left: 400, top: 0, width: 224, height: 40 });
  const bottom = await regionStats(out, { left: 400, top: 984, width: 224, height: 40 });
  // neither strip is a flat padding colour: the person's navy jacket reaches the bottom edge, the wall is at the top
  assert.ok(bottom.channels[2].mean < 120, "bottom edge shows the jacket, not padding");
  assert.ok(top.channels[0].mean > 150, "top edge shows the wall");
});

test("a frame baked around the photo is cut off", async () => {
  const framed = await widePhoto({ frame: true });
  const out = await B.makeBadge(framed, "1:1");
  const edge = await regionStats(out, { left: 0, top: 0, width: 1024, height: 6 });
  assert.ok(edge.channels[0].mean > 150, "no dark frame line remains along the top edge");
});

test("transparent pictures get a light fill, never black", async () => {
  const png = await sharp({ create: { width: 800, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: 200, height: 300, channels: 3, background: "#224488" } }, left: 300, top: 150 }]).png().toBuffer();
  const out = await B.makeBadge(png, "1:1");
  const corner = await regionStats(out, { left: 0, top: 0, width: 40, height: 40 });
  assert.ok(corner.channels[0].mean > 200);
});

test("made once: a stored badge is reused; a failure hands back the original picture", async () => {
  const src = await widePhoto();
  const store = new Map(); const log = { puts: 0, gets: 0 };
  const deps = { exists: async (k) => store.has(k), get: async () => { log.gets++; return src; }, put: async (k, b) => { log.puts++; store.set(k, b); } };
  const first = await B.ensureBadge({ key: "p/h.jpg", aspect: "1:1", ...deps });
  const second = await B.ensureBadge({ key: "p/h.jpg", aspect: "1:1", ...deps });
  assert.strictEqual(first, "p/h_badge_1x1_v1.jpg"); assert.strictEqual(second, first);
  assert.deepStrictEqual([log.gets, log.puts], [1, 1]);
  const bad = await B.ensureBadge({ key: "p/h.jpg", aspect: "1:1", exists: async () => false, get: async () => { throw new Error("nope"); }, put: async () => {} });
  assert.strictEqual(bad, "p/h.jpg");
  assert.strictEqual(await B.ensureBadge({ key: "p/h.jpg", aspect: "7:3", ...deps }), "p/h.jpg");
});

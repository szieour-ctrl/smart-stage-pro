// Download button for a generated image (Nov 29, 2026): the link saves the picture as a file; the card and the review window both offer it.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
Object.assign(process.env, { S3_REGION: "us-west-2", S3_BUCKET_NAME: "b", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" });
const images = require("../netlify/functions/agent-marketing-images");
const html = fs.readFileSync(require("path").join(__dirname, "..", "agent-marketing.html"), "utf8");
const src = fs.readFileSync(require("path").join(__dirname, "..", "netlify", "functions", "agent-marketing-images.js"), "utf8");

test("the saved file is named after its scene, format and version, with the picture's own extension", () => {
  assert.strictEqual(images.downloadName({ scene_index: 0, version: 2, asset_key: "x/y/a.png", generation: { format: "9x16" } }), "smart-stage-scene-1-9x16-v2.png");
  assert.strictEqual(images.downloadName({ scene_index: 4, version: 1, asset_key: "x/y/a.JPG", generation: { format: "16x9" } }), "smart-stage-scene-5-16x9-v1.jpg");
  assert.strictEqual(images.downloadName({ scene_index: 0, asset_key: "k", generation: {} }), "smart-stage-scene-1-image-v1.png");
});

test("the server hands out a link that forces a download, only for a finished picture", () => {
  assert.match(src, /ResponseContentDisposition: `attachment; filename=/);
  assert.match(src, /downloadUrl: g\.state === "done" && a\.asset_key/);
});

test("the page shows Download on a finished image's card (waiting for approval or approved) and in the review window", () => {
  assert.match(html, /function dlLink\(v, cls\)/);
  assert.match(html, /Review \/ revise<\/button>" \+ dlLink\(shown/);
  assert.match(html, /Revise…<\/button>" \+ dlLink\(shown/);
  assert.match(html, /Download image/);
  assert.match(html, /href="' \+ esc\(v\.downloadUrl\) \+ '" download/);
});

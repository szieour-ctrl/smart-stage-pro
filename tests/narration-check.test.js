// The voice check: demo account only, no Images, no video job, and the same clip-length fields a render sends.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { lengthFrames } = require("../netlify/functions/lib/narration-check");

const source = fs.readFileSync(path.join(__dirname, "../netlify/functions/video-job.js"), "utf8");

test("the check is refused unless the signed-in account is the demo account, before anything else runs", () => {
  const block = source.slice(source.indexOf('action === "narration-check" ||'), source.indexOf('"Unknown action: "'));
  assert.ok(block.indexOf("isDemoAccount(body.userId)") < block.indexOf("approve("));
  assert.doesNotMatch(block, /callDebitCredit|video_jobs|dispatchToRailway/);
});

test("the check sends the clip-length fields a render sends", () => {
  const sent = source.slice(source.indexOf("frames: frameRows.map"), source.indexOf("created: true"));
  const [one] = lengthFrames([{ imageUrl: "a", useAiMotion: false }]);
  for (const key of Object.keys(one)) assert.match(sent, new RegExp(`\\b${key}:`), key);
  assert.strictEqual(one.motionPreset, "auto");
  assert.strictEqual(lengthFrames([{ useAiMotion: true }])[0].motionPreset, null);
});

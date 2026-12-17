// An uploaded SSP final may only be matched to a clean copy by an exact byte-for-byte hash; nothing is analysed, generated or paid for.
"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const { sha256Hex, findVerifiedClean, HASH_RE } = require("../netlify/functions/lib/clean-match");
const rows = [{ cloudinary_staged_url: "https://s3/a.jpg", clean_s3_key: "smart-stage-video-clean/p/a.jpg", badge_type: "virtually_staged" }, { cloudinary_staged_url: "https://s3/b.jpg", clean_s3_key: "smart-stage-video-clean/p/b.jpg", badge_type: "digitally_enhanced" }, { cloudinary_staged_url: "https://s3/c.jpg", clean_s3_key: null }];
const bytes = { "https://s3/a.jpg": Buffer.from("final-A"), "https://s3/b.jpg": Buffer.from("final-B") };
const fetchBytes = async (u) => { if (u === "https://s3/boom.jpg") throw new Error("net"); return bytes[u] || null; };
test("an exact hash match returns the linked clean copy and its disclosure type", async () => {
  const hit = await findVerifiedClean(rows, fetchBytes, sha256Hex(Buffer.from("final-B")));
  assert.deepEqual(hit, { cleanKey: "smart-stage-video-clean/p/b.jpg", badgeType: "digitally_enhanced", stagedUrl: "https://s3/b.jpg" });
});
test("a different file, a near-duplicate, a malformed hash, or a row without a clean copy never matches", async () => {
  assert.equal(await findVerifiedClean(rows, fetchBytes, sha256Hex(Buffer.from("final-B "))), null);
  assert.equal(await findVerifiedClean(rows, fetchBytes, "xyz"), null); assert.ok(!HASH_RE.test("xyz"));
  assert.equal(await findVerifiedClean([rows[2]], fetchBytes, sha256Hex(Buffer.from("anything"))), null);
});
test("one unreachable row does not stop the search, and the row limit holds", async () => {
  const withBad = [{ cloudinary_staged_url: "https://s3/boom.jpg", clean_s3_key: "k0" }, ...rows];
  assert.equal((await findVerifiedClean(withBad, fetchBytes, sha256Hex(Buffer.from("final-A")))).cleanKey, "smart-stage-video-clean/p/a.jpg");
  let calls = 0; await findVerifiedClean(Array.from({ length: 100 }, () => ({ cloudinary_staged_url: "https://s3/x", clean_s3_key: "k" })), async () => { calls++; return null; }, sha256Hex(Buffer.from("q")), 25); assert.equal(calls, 25);
});
test("the endpoint is scoped to the signed-in user's own project and adds no AI or watermark-removal call", () => {
  const f = fs.readFileSync(path.join(__dirname, "..", "netlify/functions/upload-clean-copy.js"), "utf8");
  const m = f.slice(f.indexOf('body.action === "match"'), f.indexOf('return { statusCode: 400, headers, body: JSON.stringify({ error: "Unknown action" })'));
  assert.match(m, /user_id=eq\.\$\{encodeURIComponent\(user\.id\)\}/); assert.match(m, /project_id=eq/); assert.match(m, /clean_s3_key=not\.is\.null/);
  assert.ok(!/anthropic|openai|fal\.ai|replicate|vision|inpaint|remove/i.test(m), "no model call");
});

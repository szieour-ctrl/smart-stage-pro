// Hero metadata is only ever returned behind the existing sign-in and ownership checks.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", "netlify/functions", f), "utf8");

test("video frames: refused without a sign-in, before any lookup", async () => {
  const https = require("https"), real = https.request;
  let calls = 0; https.request = (...a) => { calls++; return real(...a); };
  try {
    const res = await require("../netlify/functions/video-job").handler({ httpMethod: "GET", headers: {}, queryStringParameters: { action: "frames", listingId: "11111111-1111-4111-8111-111111111111" } });
    assert.equal(res.statusCode, 401);
    assert.doesNotMatch(res.body, /heroAsset|stagedFrames/);
    assert.equal(calls, 0);
  } finally { https.request = real; }
});

test("video frames: the gate checks the listing named in the query", () => {
  const src = read("video-job.js");
  assert.match(src, /exports\.handler = require\("\.\/lib\/guard"\)\.protect\(exports\.handler/);
  assert.match(src, /\[body\.listingId, query\.listingId\]\) if \(listingId\) await g\.assertListingId/);
});

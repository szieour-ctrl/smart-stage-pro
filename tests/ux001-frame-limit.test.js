// Run with: npm test
// Listing Video scene limit (Sam, Dec 25, 2026): 30 for the demo account only until a full render is validated; 20 for everyone else.
"use strict";
const test = require("node:test");
const assert = require("node:assert");

const accounts = {
  demo: { email: "demo@smartstagepro.com", app_metadata: { ux001: true } },
  switched: { email: "someone@example.com", app_metadata: { ux001: true } },
  plain: { email: "someone@example.com", app_metadata: {} },
};
const p = require.resolve("../netlify/functions/lib/hero-auth");
require.cache[p] = { id: p, filename: p, loaded: true, exports: {
  getJson: async (path) => { const u = accounts[path.split("/").pop()]; return u ? { status: 200, body: u } : { status: 404, body: null }; },
  authUser: async () => null,
} };
const video = require("../netlify/functions/video-job");
const frames = (n) => Array.from({ length: n }, (_, i) => ({ imageUrl: `https://x.test/${i}.jpg`, motion: "kenburns" }));

test("only the demo account gets 30", async () => {
  assert.strictEqual(await video._frameLimit("demo"), 30);
  for (const id of ["switched", "plain", "unknown"]) assert.strictEqual(await video._frameLimit(id), 20);
});

test("create and regenerate refuse a 21st scene for other accounts before anything is charged or saved", async () => {
  for (const userId of ["switched", "plain"]) {
    await assert.rejects(video._createVideoJob({ listingId: "l", projectId: "p", userId, frames: frames(21) }), /21 requested, 20 max/);
    await assert.rejects(video._regenerateVideoJob({ jobId: "j", userId, frames: frames(21) }), /21 requested, 20 max/);
  }
  await assert.rejects(video._createVideoJob({ listingId: "l", projectId: "p", userId: "demo", frames: frames(31) }), /31 requested, 30 max/);
});

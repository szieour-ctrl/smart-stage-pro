// Video pricing (Dec 23, 2026): 1 Image within the monthly allotment, 2 beyond it; AI Motion and narration unchanged.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const src = read("netlify/functions/video-job.js");
const piece = (re) => src.match(re)[0];

function pricing() {
  const ctx = { PER_FRAME_COST: { ken_burns: 0 }, usesAiMotion: (f) => !!f.useAiMotion };
  vm.createContext(ctx);
  vm.runInContext([
    piece(/const BASE_VIDEO_COST = 1;/), piece(/const OVER_ALLOTMENT_VIDEO_COST = 2;/),
    piece(/function videoBasePrice\([\s\S]*?\n}/), piece(/function calculateDownloadCost\([\s\S]*?\n}/),
    piece(/const MONTHLY_VIDEO_LIMIT = {[\s\S]*?};/),
    "this.price = videoBasePrice; this.cost = calculateDownloadCost; this.limits = MONTHLY_VIDEO_LIMIT;",
  ].join("\n"), ctx);
  return ctx;
}
const paid = { isTrial: false, isPackage: false };

test("each plan: the last video inside the allotment is 1 Image, the next is 2", () => {
  const { price, limits } = pricing();
  assert.deepStrictEqual([limits.individual_agent, limits.team_member, limits.team_lead, limits.broker_admin], [5, 12, 12, 40]);
  for (const limit of [5, 12, 40]) {
    assert.strictEqual(price(paid, 1, limit, false), 1);
    assert.strictEqual(price(paid, limit, limit, false), 1);
    assert.strictEqual(price(paid, limit + 1, limit, false), 2);
    assert.strictEqual(price(paid, limit + 30, limit, false), 2);
  }
});

test("Trial and Listing Package pricing is unchanged", () => {
  const { price } = pricing();
  for (const c of [{ isTrial: true }, { isPackage: true }]) {
    assert.strictEqual(price(c, 1, 1, true), 0);
    assert.strictEqual(price(c, 9, 1, false), 1);
  }
});

test("a redo keeps the price the video was created with, and a free video stays free", () => {
  const { cost } = pricing();
  const frames = [{ useAiMotion: false }, { useAiMotion: true }];
  assert.strictEqual(cost(frames, false, 2), 2);
  assert.strictEqual(cost(frames, false, 1), 1);
  assert.strictEqual(cost(frames, true, 2), 0);
  assert.match(src, /calculateDownloadCost\(frames, !!existing\.trial_video_free, existing\.credits_used \|\| BASE_VIDEO_COST\)/);
});

test("premium charges are what they were", () => {
  assert.match(src, /const KLING_IMAGE_COST_PER_FRAME = 5;/);
  assert.match(src, /const NARRATION_IMAGE_COST = 3;/);
  assert.match(src, /const cost = existingFreeUsed \? NARRATION_IMAGE_COST : 0;/);
});

test("the month's place is claimed in one database statement, before the price is recorded", () => {
  assert.match(src, /rpc\/video_claim_slot/);
  assert.doesNotMatch(src, /videos_downloaded: existing\.videos_downloaded \+ 1/);
  const create = piece(/async function createVideoJob[\s\S]*?async function regenerateVideoJob/);
  assert.ok(create.indexOf('supabase("POST", "video_jobs"') < create.indexOf("await consumeVideoQuotaSlot(userId)"));
  assert.ok(create.indexOf("await consumeVideoQuotaSlot(userId)") < create.indexOf("await dispatchToRailway("));
  const sql = read("supabase/migrations/20261223_video_slot_claim.sql");
  assert.match(sql, /on conflict \(user_id, period_start\)\s+do update set videos_downloaded = u\.videos_downloaded \+ 1/);
  assert.match(sql, /revoke all on function public\.video_claim_slot\(uuid, date\) from public, anon, authenticated;/);
});

test("the quote and the builder show the whole price before anything is created", () => {
  assert.match(src, /downloadImageCost,\s*\n/);
  assert.match(src, /productionImageCost:\s+totalCost \+ downloadImageCost/);
  assert.match(read("build-video-demo.html"), /Total for this video, including download/);
});

test("public text states 1 Image within the allotment and 2 beyond", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /Videos<\/strong> per month included|flat 1 Image/);
  assert.strictEqual((html.match(/Videos<\/strong> per month at 1 Image each, then 2 Images/g) || []).length, 3);
});

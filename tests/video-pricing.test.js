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
  const sql = read("supabase/migrations/20261223_video_reel_pricing.sql");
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
  assert.strictEqual((html.match(/Videos<\/strong> per month(, shared pool,)? at 1 Image each, then 2 Images/g) || []).length, 3);
});

test("team and brokerage Video and AI Motion allotments are counted on the pool owner", () => {
  assert.match(src, /MONTHLY_VIDEO_LIMIT\[ctx\.poolRole\]/);
  assert.match(src, /MONTHLY_KLING_ALLOTMENT\[ctx\.poolRole\]/);
  assert.match(src, /p_user_id: ownerId, p_period: period/);
  for (const q of src.match(/`\?user_id=eq\.\$\{[^`]*&period_start=eq[^`]*`/g)) assert.match(q, /ownerId|ctx\.poolUserId/);
});

test("a failed first render gives the Video back, from every place a render fails", () => {
  assert.strictEqual((src.match(/await releaseVideoSlot\(/g) || []).length, 2);
  assert.match(read("netlify/functions/video-notify.js"), /status === "failed"\) \{\s*const released = await supabase\("POST", "rpc\/video_release_slot"/);
  assert.match(read("supabase/migrations/20261223_video_reel_pricing.sql"), /quota_released_at is null and quota_period is not null and credits_charged_at is null\s+and output_16x9_url is null and output_9x16_url is null/);
});

test("a Video download is claimed before it is charged", () => {
  const dl = piece(/async function downloadVideoJob[\s\S]*?\/\/ ── ACTION: QUOTE/);
  assert.match(dl, /credits_charged_at=is\.null&or=\(charge_claimed_at\.is\.null/);
  assert.ok(dl.indexOf("charge_in_progress") < dl.indexOf('callDebitCredit(userId, job.credits_used'));
});

test("Listing Reel prices: subscription 1 then 2; Trial and Listing Package unchanged", () => {
  const { reelPrices, MONTHLY_REEL_LIMIT } = require("../netlify/functions/lib/reel-quota-lib");
  assert.deepStrictEqual(reelPrices({}), { included: 1, extra: 2 });
  assert.deepStrictEqual(reelPrices({ isTrial: true }), { included: 0, extra: 1 });
  assert.deepStrictEqual(reelPrices({ isPackage: true }), { included: 0, extra: 1 });
  assert.deepStrictEqual([MONTHLY_REEL_LIMIT.individual_agent, MONTHLY_REEL_LIMIT.team_member, MONTHLY_REEL_LIMIT.broker_admin], [4, 10, 35]);
});

test("Listing Reels are offered to subscribers without a special address", () => {
  const b = read("build-video-demo.html");
  assert.doesNotMatch(b, /get\("reels"\) === "1"\) document/);
  assert.match(b, /onclick="enterReelMode\(\)">Listing Reel</);
});

test("AI Motion: 3 Images for the short speed-ramp reveal clip, 5 for a full-length clip", () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext([piece(/const KLING_IMAGE_COST_PER_FRAME = 5;/), piece(/const KLING_SHORT_CLIP_IMAGE_COST = 3;/), piece(/function aiClipPrice\([\s\S]*?\n}/), "this.price = aiClipPrice;"].join("\n"), ctx);
  const reveal = { useRevealEffect: true, revealEngine: "kling", isBeforeAfter: true, beforeUrl: "https://x/b.jpg" };
  const full = { useAiMotion: true };
  const frames = [reveal, reveal, full, { ...reveal, beforeUrl: null }, reveal];
  assert.deepStrictEqual(frames.map((_, i) => ctx.price(frames, i)), [5, 3, 5, 5, 5]);
});

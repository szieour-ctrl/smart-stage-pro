// A demo Hero Shot without a linked clean copy uses its delivered final's private clean copy, so one photo cannot switch labels off.
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");

Object.assign(process.env, { SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc", S3_BUCKET_NAME: "bkt", S3_REGION: "us-west-1", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" });
const url = "https://bkt.s3.us-west-1.amazonaws.com/x/hero.jpg";
let staged = { cloudinary_staged_url: url, listing_id: "L", clean_s3_key: null, badge_type: null, hero_claim: "final:d1:fixture_macro", parent_room_label: "Dining" };
let finals = [{ final_clean_key: "hero-finals/u/d1-clean.jpg" }], parentStaged = [];
https.request = (opts, cb) => {
  const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = () => {
    const p = decodeURIComponent(opts.path);
    const data = p.includes("/hero_finals") ? finals : p.includes("badge_type=eq.virtually_staged") ? parentStaged : [staged];
    const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {};
    process.nextTick(() => { cb(res); res.emit("data", Buffer.from(JSON.stringify(data))); res.emit("end"); });
  };
  return req;
};
require("../netlify/functions/lib/hero-store").setBackend({ signedGet: async (k) => "signed:" + k });
const get = require("../netlify/functions/video-job")._getCleanCopyInfo;

test("demo Hero Shot without a linked clean copy gets the delivered final's clean copy", async () => {
  const hit = (await get([{ image_url: url }], "L", "u")).get(url);
  assert.deepStrictEqual(hit, { url: "signed:hero-finals/u/d1-clean.jpg", badgeType: "digitally_enhanced" });
});
test("a Hero Shot of a staged room keeps the staged label", async () => {
  parentStaged = [{ id: "p" }];
  assert.strictEqual((await get([{ image_url: url }], "L", "u")).get(url).badgeType, "virtually_staged");
  parentStaged = [];
});
test("live accounts are unchanged, and a Hero Shot with no saved clean copy is left as before", async () => {
  assert.strictEqual((await get([{ image_url: url }], "L", null)).size, 0);
  finals = [];
  assert.strictEqual((await get([{ image_url: url }], "L", "u")).size, 0);
});

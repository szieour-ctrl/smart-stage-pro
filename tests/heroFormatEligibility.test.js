// The format check and the photo list accept the same Hero Shot clean copy the render uses (demo until released).
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");

Object.assign(process.env, { SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc", S3_BUCKET_NAME: "bkt", S3_REGION: "us-west-1", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" });
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
stub("../netlify/functions/lib/demo-account", { isDemoAccount: async (id) => id === "demo" });
stub("../netlify/functions/lib/release-switch", { isReleased: async () => false });

const url = "https://bkt.s3.us-west-1.amazonaws.com/x/hero.jpg";
const staged = { id: "h", cloudinary_staged_url: url, listing_id: "L", clean_s3_key: null, badge_type: null, hero_claim: "final:d1:fixture_macro", parent_room_label: null };
let owner = "demo";
https.request = (opts, cb) => {
  const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = () => {
    const p = decodeURIComponent(opts.path);
    const data = p.includes("/hero_finals") ? [{ final_clean_key: "hero-finals/u/d1-clean.jpg" }] : p.includes("/listings") ? [{ user_id: owner }] : [staged];
    const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {};
    process.nextTick(() => { cb(res); res.emit("data", Buffer.from(JSON.stringify(data))); res.emit("end"); });
  };
  return req;
};
require("../netlify/functions/lib/hero-store").setBackend({ signedGet: async (k) => "signed:" + k });
const job = require("../netlify/functions/video-job");
const frames = [{ imageUrl: url, useAiMotion: true, motionPreset: "kling" }, { imageUrl: url, useAiMotion: false }];

test("demo: AI Motion may use both formats with a Hero Shot whose clean copy is on its final", async () => {
  await job._validateFormatChoice(frames, ["16x9", "9x16"], "L", "demo");
});
test("live accounts keep the single-format rule for the same photo", async () => {
  await assert.rejects(job._validateFormatChoice(frames, ["16x9", "9x16"], "L", "sub"), /choose a single format/);
});
test("the photo list marks it ready for the demo owner only", async () => {
  const list = () => [{ id: "h", isHeroShot: true, nativeVerticalReady: false }];
  let f = list(); await job._markHeroCleanReady(f, "L"); assert.strictEqual(f[0].nativeVerticalReady, true);
  owner = "sub"; f = list(); await job._markHeroCleanReady(f, "L"); assert.strictEqual(f[0].nativeVerticalReady, false);
});

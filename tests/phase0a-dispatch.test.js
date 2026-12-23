// Every legitimate dispatcher -> background function round trip, with all network faked (no AI call, no cost).
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");

Object.assign(process.env, { SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc", INTERNAL_API_KEY: "int-key",
  ANTHROPIC_API_KEY: "fake", PLATFORM_ADMIN_USER_IDS: "admin-1", S3_BUCKET_NAME: "bkt", S3_REGION: "us-west-1",
  URL: "https://smartstagepro.com", STAGE_BG_REQUIRE_KEY: "true" });

console.log = console.warn = console.error = () => {};   // the handlers print emoji logs that corrupt the test runner's result stream
const sent = [];
https.request = (opts, cb) => {
  const req = new EventEmitter(); let body = "";
  req.write = (d) => { body += d; }; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = (d) => {
    if (d) body += d;
    const path = opts.path || "", host = opts.hostname;
    let status = 200, data = [];
    if (/-background$/.test(path)) { sent.push({ url: `https://${host}${path}`, headers: opts.headers, body }); status = 202; }
    else if (path.startsWith("/auth/v1/user")) data = { id: "22222222-2222-2222-2222-222222222222" };
    else if (path.startsWith("/rest/v1/listings")) data = [{ id: "11111111-1111-1111-1111-111111111111", user_id: "22222222-2222-2222-2222-222222222222" }];
    const res = new EventEmitter(); res.statusCode = status; res.setEncoding = () => {};
    process.nextTick(() => { cb(res); res.emit("data", Buffer.from(JSON.stringify(data))); res.emit("end"); });
  };
  return req;
};
global.fetch = async (url, init = {}) => {
  sent.push({ url: String(url), headers: init.headers, body: init.body, redirect: init.redirect });
  return { status: 202, ok: true, json: async () => ({}), text: async () => "" };
};
const blobs = require.resolve("@netlify/blobs");
const mem = new Map();
require.cache[blobs] = { id: blobs, filename: blobs, loaded: true, exports: { getStore: () => ({
  get: async (k) => mem.get(k) ?? null, set: async (k, v) => mem.set(k, v), setJSON: async (k, v) => mem.set(k, v), delete: async (k) => mem.delete(k),
}) } };

const fn = (n) => require("../netlify/functions/" + n).handler;
const HOSTS = ["smartstagepro.com", "www.smartstagepro.com", "deploy-preview-1--smart-stage-pro.netlify.app"];
const L = "11111111-1111-1111-1111-111111111111";
let PNG;
const ev = (host, body, query = {}) => ({ httpMethod: "POST", headers: { host, authorization: "Bearer t" }, queryStringParameters: query, body: JSON.stringify(body) });

function reelBody() {
  const SLOTS = require("../netlify/functions/lib/reel-slots.json");
  const lengthSec = Number(Object.keys(SLOTS.ranges)[0]);
  const n = [].concat(SLOTS.ranges[lengthSec])[0];
  return { listingId: L, lengthSec, event: Object.keys(SLOTS.events)[0],
    photos: Array.from({ length: n }, (_, i) => ({ id: "p" + i, url: "https://example.com/" + i + ".jpg" })) };
}
const CASES = [
  ["declutter-prompt", () => ({ imageBase64: PNG, mimeType: "image/png" }), {}, "declutter-prompt-background"],
  ["group-spatial-read", () => ({ mode: "spatial", images: [{ base64: PNG, mimeType: "image/png" }] }), {}, "group-spatial-read-background"],
  ["reel-plan", () => reelBody(), {}, "reel-plan-background"],
  ["video-job", () => ({ userId: "22222222-2222-2222-2222-222222222222", frames: [{ imageUrl: "https://example.com/a.jpg" }] }), { action: "autoSelect" }, "autoSelect-background"],
];

test.before(async () => {
  PNG = (await require("sharp")({ create: { width: 8, height: 8, channels: 3, background: "#888" } }).png().toBuffer()).toString("base64");
});

for (const host of HOSTS) {
  for (const [name, body, query, target] of CASES) {
    test(`${name} -> ${target} is accepted when called on ${host}`, async () => {
      sent.length = 0;
      const r = await fn(name)(ev(host, body(), query), {});
      assert.ok([200, 202].includes(r.statusCode), r.statusCode + " " + r.body);
      const d = sent.find((s) => s.url.endsWith("/" + target));
      assert.ok(d, "nothing dispatched");
      const { isInternal } = require("../netlify/functions/lib/guard");
      assert.ok(isInternal({ headers: d.headers }), "no valid server key on the dispatch to " + d.url);
      const bg = await fn(target)({ httpMethod: "POST", headers: d.headers, queryStringParameters: {}, body: String(d.body) }, {});
      assert.ok(!bg || ![401, 403].includes(bg.statusCode), "background refused: " + (bg && bg.body));
    });
  }
}

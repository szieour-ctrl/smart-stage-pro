// Phase 0a v3: clean-copy scoping, internal-key destinations, shared listing folders, and the authorised paths that must keep working.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const https = require("https");
const { EventEmitter } = require("events");

Object.assign(process.env, { SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc", INTERNAL_API_KEY: "int-key",
  PLATFORM_ADMIN_USER_IDS: "admin-1", S3_BUCKET_NAME: "bkt", S3_REGION: "us-west-1", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" });

const url = (k) => `https://bkt.s3.us-west-1.amazonaws.com/${k}`;
const JOHN = "listings/eq-loop/finals/kitchen-01.jpg", DEMO = "listings/eq-loop/finals/kitchen-02.jpg";
const db = {
  listings: [
    { id: "L-john", user_id: "john", project_id: "pj", slug: "eq-loop", team_id: null, brokerage_id: null },
    { id: "L-demo", user_id: "demo", project_id: "pd", slug: "eq-loop", team_id: null, brokerage_id: null },
    { id: "L-solo", user_id: "john", project_id: "ps", slug: "solo-st", team_id: null, brokerage_id: null },
  ],
  prospects: [{ user_id: "john", project_id: "pr", slug: "pro-slug" }],
  users: [{ id: "john", role: "individual_agent" }, { id: "demo", role: "individual_agent" }],
  staged_images: [
    { id: "s-john", listing_id: "L-john", cloudinary_staged_url: url(JOHN), cloudinary_original_url: null, clean_s3_key: "clean/john.jpg", badge_type: "digitally_enhanced" },
    { id: "s-demo", listing_id: "L-demo", cloudinary_staged_url: url("x/same.jpg"), clean_s3_key: "clean/demo.jpg", badge_type: "digitally_enhanced" },
    { id: "s-john2", listing_id: "L-john", cloudinary_staged_url: url("x/same.jpg"), clean_s3_key: "clean/john2.jpg", badge_type: "digitally_enhanced" },
  ],
  media_assets: [
    { id: "a-john", listing_slug: "eq-loop", s3_key: JOHN, thumbnail_key: null, owner_user_id: "john", image_type: "final", room: "Kitchen" },
    { id: "a-demo", listing_slug: "eq-loop", s3_key: DEMO, thumbnail_key: null, owner_user_id: "demo", image_type: "final", room: "Kitchen" },
  ],
};
const calls = [];
function match(row, key, expr) {
  const v = String(row[key]);
  if (expr.startsWith("eq.")) return v === expr.slice(3);
  if (expr.startsWith("in.(")) return expr.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, "")).includes(v);
  if (expr.startsWith("like.")) return v.startsWith(expr.slice(5).replace(/\*$/, ""));
  return true;
}
https.request = (opts, cb) => {
  const req = new EventEmitter(); let sent = "";
  req.write = (d) => { sent += d; }; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = () => {
    const u = new URL("https://x" + opts.path); const table = u.pathname.split("/").pop(); const method = opts.method || "GET";
    calls.push({ method, table, query: decodeURIComponent(u.search), body: sent ? JSON.parse(sent) : null });
    let status = 200, data = [];
    if (u.pathname === "/auth/v1/user") {
      const id = String(opts.headers.Authorization).slice(7); status = db.users.some((x) => x.id === id) ? 200 : 401; data = status === 200 ? { id } : {};
    } else {
      data = (db[table] || []).filter((row) => [...u.searchParams].every(([k, v]) => ["select", "limit", "order", "or"].includes(k) || match(row, k, v)));
      const or = u.searchParams.get("or");
      if (or && or.startsWith("(s3_key.eq.")) { const k = or.match(/s3_key\.eq\."([^"]+)"/)[1]; data = data.filter((r) => r.s3_key === k || r.thumbnail_key === k); }
    }
    const res = new EventEmitter(); res.statusCode = status; res.setEncoding = () => {};
    process.nextTick(() => { cb(res); res.emit("data", Buffer.from(JSON.stringify(data))); res.emit("end"); });
  };
  return req;
};

const fn = (n) => require("../netlify/functions/" + n).handler;
const post = (token, body) => ({ httpMethod: "POST", headers: { authorization: "Bearer " + token }, queryStringParameters: {}, body: JSON.stringify(body) });
const patches = () => calls.filter((c) => c.method === "PATCH");
const PID_KEY = "smart-stage-video-clean/ps/1700000000000-0123456789ab.jpg";

test("clean-copy link writes only the rows of the caller's own project listing, by id", async () => {
  db.staged_images.push({ id: "s-solo", listing_id: "L-solo", cloudinary_staged_url: url("x/shared-url.jpg") },
    { id: "s-other", listing_id: "L-demo", cloudinary_staged_url: url("x/shared-url.jpg") });
  calls.length = 0;
  const r = await fn("upload-clean-copy")(post("john", { action: "link", projectId: "ps", stagedUrl: url("x/shared-url.jpg"), cleanKey: PID_KEY, badgeType: "digitally_enhanced" }));
  assert.ok([200, 400].includes(r.statusCode), r.body);
  if (r.statusCode === 400) return assert.fail("badge type rejected: " + r.body);
  assert.strictEqual(patches().length, 1);
  assert.match(patches()[0].query, /id=in\.\(s-solo\)&listing_id=eq\.L-solo/);
});

test("clean-copy link refuses another account's project and a key this function did not issue", async () => {
  calls.length = 0;
  const other = await fn("upload-clean-copy")(post("demo", { action: "link", projectId: "ps", stagedUrl: url(JOHN), cleanKey: PID_KEY, badgeType: "digitally_enhanced" }));
  assert.strictEqual(other.statusCode, 403);
  const odd = await fn("upload-clean-copy")(post("john", { action: "link", projectId: "ps", stagedUrl: url(JOHN), cleanKey: "smart-stage-video-clean/ps/../pd/x.jpg", badgeType: "digitally_enhanced" }));
  assert.strictEqual(odd.statusCode, 400);
  assert.strictEqual(patches().length, 0);
});

test("clean-copy retrieval reads only the job's listing and never picks between disagreeing rows", async () => {
  const get = require("../netlify/functions/video-job")._getCleanCopyInfo;
  const same = url("x/same.jpg");
  assert.strictEqual((await get([{ image_url: url(JOHN) }], "L-demo")).size, 0, "a photo from another listing gets no clean copy");
  assert.strictEqual((await get([{ image_url: url(JOHN) }])).size, 0, "no listing, nothing");
  db.staged_images.push({ id: "s-dup", listing_id: "L-john", cloudinary_staged_url: same, clean_s3_key: "clean/different.jpg", badge_type: "digitally_enhanced" });
  assert.strictEqual((await get([{ image_url: same }], "L-john")).size, 0, "two rows that disagree");
  db.staged_images.pop();
  assert.strictEqual((await get([{ image_url: url("uploads/external.jpg") }], "L-john")).get(url("uploads/external.jpg")).badgeType, "none");
  assert.strictEqual((await get([{ image_url: url(JOHN) }], "L-john")).get(url(JOHN)).badgeType, "digitally_enhanced", "the owner still gets the clean copy");
});

test("the internal key goes only to approved destinations", () => {
  const { internalKey } = require("../netlify/functions/lib/internal-call-lib");
  const env = { INTERNAL_API_KEY: "k", URL: "https://smartstagepro.com" };
  for (const ok of ["https://smartstagepro.com/.netlify/functions/x", "https://www.smartstagepro.com/a", "https://deploy-preview-4--smart-stage-pro.netlify.app/a"]) assert.strictEqual(internalKey(ok, env), "k", ok);
  for (const no of ["https://evil.example/a", "https://smartstagepro.com.evil.example/a", "http://smartstagepro.com/a", "https://smartstagepro.com:8443/a",
    "https://a@smartstagepro.com/a", "https://x--smart-stage-pro.netlify.app.evil.example/a", "https://other-site.netlify.app/a", "http://localhost:8888/a", "undefined/a", "https://undefined/a"]) assert.strictEqual(internalKey(no, env), "", no);
  assert.strictEqual(internalKey("http://localhost:8888/a", { ...env, NETLIFY_DEV: "true" }), "k");
});

test("every function that sends the internal key uses the approved-destination check and refuses redirects", () => {
  const root = path.join(__dirname, "..", "netlify", "functions");
  const files = [root, path.join(root, "lib")].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith(".js")).map((f) => path.join(d, f)));
  for (const f of files) {
    const lines = fs.readFileSync(f, "utf8").split("\n");
    lines.forEach((l, i) => {
      if (l.trim().startsWith("//") || !/x-internal-key"\]?\s*[:=]/.test(l)) return;
      assert.match(l, /internalKey\(/, `${path.basename(f)}:${i + 1}`);
      const around = lines.slice(Math.max(0, i - 6), i + 1).join("\n");   // https.request never follows redirects; fetch does unless told not to
      if (/\bfetch\(/.test(around)) assert.match(around, /redirect: "error"/, `${path.basename(f)}:${i + 1}`);
    });
  }
});

test("shared folder: each account sees only its own photos; an unshared folder is unchanged", async () => {
  const see = async (who, slug) => {
    const r = await fn("media-gallery")({ httpMethod: "GET", headers: { authorization: "Bearer " + who }, queryStringParameters: { action: "assets", slug } });
    return JSON.parse(r.body).assets.map((a) => a.assetId);
  };
  assert.deepStrictEqual(await see("john", "eq-loop"), ["a-john"]);
  assert.deepStrictEqual(await see("demo", "eq-loop"), ["a-demo"]);
  db.media_assets.push({ id: "a-solo", listing_slug: "solo-st", s3_key: "listings/solo-st/finals/a.jpg", owner_user_id: null, image_type: "final" });
  assert.deepStrictEqual(await see("john", "solo-st"), ["a-solo"]);
});

test("shared folder: an account cannot hide or rewrite the other's file", async () => {
  const { mayActOnKey } = require("../netlify/functions/lib/asset-scope");
  assert.strictEqual(await mayActOnKey("demo", JOHN), false);
  assert.strictEqual(await mayActOnKey("john", JOHN), true);
  assert.strictEqual(await mayActOnKey("john", DEMO), false);
  assert.strictEqual(await mayActOnKey("demo", DEMO), true);
  assert.strictEqual(await mayActOnKey("demo", "smart-stage-finals/ps/a.jpg"), false);
  assert.strictEqual(await mayActOnKey("john", "smart-stage-finals/ps/a.jpg"), true);
  assert.strictEqual(await mayActOnKey("demo", "staging-prospects/pro-slug/a.jpg"), false);
  assert.strictEqual(await mayActOnKey("demo", "hero-finals/john/a.jpg"), false);
});

test("a browser-supplied image reference never grants ownership in a shared folder", async () => {
  const { mayActOnKey, visibleSlugRows } = require("../netlify/functions/lib/asset-scope");
  const { assertStagedUrls } = require("../netlify/functions/lib/guard");
  const OLD = "listings/eq-loop/finals/old-unattributed.jpg";
  db.media_assets.push({ id: "a-old", listing_slug: "eq-loop", s3_key: OLD, thumbnail_key: null, owner_user_id: null });
  db.staged_images.push({ id: "s-inject", listing_id: "L-demo", cloudinary_staged_url: url(JOHN), cloudinary_original_url: url(OLD) },
    { id: "s-old", listing_id: "L-demo", cloudinary_staged_url: url(OLD) });
  try {
    assert.strictEqual(await mayActOnKey("demo", JOHN), false);
    assert.strictEqual(await mayActOnKey("demo", OLD), false);
    assert.strictEqual(await mayActOnKey("john", OLD), false, "unattributed: nobody but an administrator");
    assert.strictEqual(await mayActOnKey("admin-1", OLD), true);
    assert.deepStrictEqual((await visibleSlugRows("demo", "eq-loop", db.media_assets)).map((a) => a.id), ["a-demo"]);
    await assert.rejects(assertStagedUrls("demo", [url(JOHN)]), /access/);
    await assertStagedUrls("john", [url(JOHN)]);
  } finally {
    db.media_assets.pop(); db.staged_images.splice(-2, 2);
  }
});

test("a listing without a slug never takes one another account holds", async () => {
  const { uniqueSlug } = require("../netlify/functions/lib/asset-scope");
  assert.strictEqual(await uniqueSlug("solo-st", "demo"), "solo-st-2");
  assert.strictEqual(await uniqueSlug("solo-st", "john"), "solo-st");
});

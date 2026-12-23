// Phase 0a: unauthenticated, owner and cross-account requests against the real handlers.
// Every outbound call is faked and recorded, so a refused request can be shown to have written, charged and started nothing.
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");

Object.assign(process.env, { SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc", INTERNAL_API_KEY: "int-key",
  PLATFORM_ADMIN_USER_IDS: "admin-1", S3_BUCKET_NAME: "bkt", S3_REGION: "us-west-1" });

const USERS = { "t-owner": "owner-1", "t-other": "other-1", "t-admin": "admin-1", "t-lead": "lead-1" };
const calls = [];
https.request = (opts, cb) => {
  const req = new EventEmitter();
  req.write = () => {}; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = () => {
    const path = opts.path || opts.pathname || "";
    calls.push({ method: opts.method || "GET", host: opts.hostname, path });
    let status = 200, data = [];
    const u = new URL("https://x" + path), eq = (k) => (u.searchParams.get(k) || "").replace(/^eq\./, "");
    const listing = { id: "list-1", user_id: "owner-1", team_id: "team-1", brokerage_id: "brk-1" };
    if (path.startsWith("/auth/v1/user")) {
      const id = USERS[String(opts.headers.Authorization).slice(7)];
      status = id ? 200 : 401; data = id ? { id } : { msg: "bad token" };
    } else if (path.startsWith("/rest/v1/listings")) {
      data = eq("id") === "list-1" || eq("project_id") === "proj-1" || eq("slug") === "slug-1" ? [listing] : [];
    } else if (path.startsWith("/rest/v1/prospects")) {
      data = eq("project_id") === "pros-1" ? [{ user_id: "owner-1" }] : [];
    } else if (path.startsWith("/rest/v1/staged_images")) {
      data = decodeURIComponent(path).includes("/slug-1/") ? [{ cloudinary_staged_url: "https://bkt.s3.us-west-1.amazonaws.com/listings/slug-1/a.jpg", listing_id: "list-1" }] : [];
    } else if (path.startsWith("/rest/v1/video_jobs")) {
      data = eq("id") === "job-1" ? [{ user_id: "owner-1", listing_id: "list-1" }] : [];
    } else if (path.startsWith("/rest/v1/users")) {
      data = eq("id") === "lead-1" ? [{ role: "team_lead", team_id: "team-1" }] : [{ role: "agent" }];
    }
    const res = new EventEmitter(); res.statusCode = status; res.setEncoding = () => {};
    process.nextTick(() => { cb(res); res.emit("data", JSON.stringify(data)); res.emit("end"); });
  };
  return req;
};
global.fetch = async (url) => { calls.push({ method: "FETCH", path: String(url) }); throw new Error("fetch not expected"); };
const blobs = require.resolve("@netlify/blobs");
require.cache[blobs] = { id: blobs, filename: blobs, loaded: true, exports: { getStore: () => ({
  get: async (k) => (k === "pid_old-1" ? JSON.stringify({ userId: "owner-1" }) : null),
  set: async (k) => calls.push({ method: "BLOB-WRITE", path: k }), setJSON: async (k) => calls.push({ method: "BLOB-WRITE", path: k }),
}) } };

const guard = require("../netlify/functions/lib/guard");
const fn = (n) => require("../netlify/functions/" + n).handler;
const ev = ({ token, body = {}, query = {}, headers = {}, method = "POST" } = {}) => ({
  httpMethod: method, headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers },
  queryStringParameters: query, body: JSON.stringify(body),
});
const sideEffects = () => calls.filter((c) => !(c.method === "GET" && c.host === "sb.test"));
async function refused(name, event, status) {
  calls.length = 0;
  const r = await fn(name)(event, {});
  assert.strictEqual(r.statusCode, status, `${name} ${JSON.stringify(event.queryStringParameters)} -> ${r.statusCode} ${r.body}`);
  assert.deepStrictEqual(sideEffects(), [], `${name} had side effects`);
}

const PROTECTED = ["project-manage", "marketing-manage", "upload-original", "upload-staged", "generate-thumbnail", "write-prospect-meta",
  "video-job", "analyze-room", "analyze-open-plan-zones", "declutter-prompt", "declutter-enhance-prompt", "elaborate-refine-note",
  "extract-staging-dna", "stage-vacant-prompt", "stage-replicate", "stage-image-start", "stage-image", "remove-objects",
  "generate-staging-prompt", "exterior-enhancement-prompt", "validate-hero-shot", "detect-hero-shots", "group-spatial-read",
  "smart-correct-batch-dispatch", "generate-sbs", "ab723-composite", "crop-and-upscale-image", "property-search",
  "upload-clean-copy"];
const RETIRED = ["haiku-planner-test", "zillow-scan-test", "save-staged-image", "backfill-listings"];   // released separately: 403 for everyone but administrators
const INTERNAL = ["autoSelect-background", "declutter-prompt-background", "group-spatial-read-background", "reel-plan-background"];

test("no token, or a bad token, is refused everywhere with no side effects", async () => {
  for (const n of [...PROTECTED, ...INTERNAL]) {
    await refused(n, ev({ body: { userId: "owner-1", projectId: "proj-1" }, query: { action: "create" } }), 401);
    calls.length = 0;
    const r = await fn(n)(ev({ token: "nonsense" }), {});
    assert.strictEqual(r.statusCode, 401, n);
    assert.ok(calls.every((c) => c.method === "GET"), n);
  }
});

test("retired tools refuse callers without an administrator token, with no side effects", async () => {
  for (const n of RETIRED) {
    await refused(n, ev({ body: { userId: "owner-1" }, query: { action: "create" } }), 403);
    assert.strictEqual((await fn(n)(ev({ token: "nonsense" }), {})).statusCode, 403, n);
  }
});

test("background functions refuse signed-in users and a wrong server key", async () => {
  for (const n of INTERNAL) {
    await refused(n, ev({ token: "t-owner" }), 401);
    await refused(n, ev({ headers: { "x-internal-key": "wrong" } }), 401);
  }
});

test("claiming another subscriber's id is refused everywhere", async () => {
  for (const n of PROTECTED) {
    await refused(n, ev({ token: "t-other", body: { userId: "owner-1" } }), 403);
    await refused(n, ev({ token: "t-other", query: { userId: "owner-1" } }), 403);
  }
});

test("another subscriber's project, listing, slug and video job are refused", async () => {
  const b = (extra) => ({ token: "t-other", body: { userId: "other-1", ...extra } });
  for (const projectId of ["proj-1", "pros-1", "old-1", "nope"]) {
    await refused("project-manage", ev({ ...b({ projectId }), query: { action: "add-image" } }), 403);
    await refused("upload-staged", ev(b({ projectId })), 403);
    await refused("upload-original", ev(b({ projectId })), 403);
    await refused("video-job", ev({ ...b({ projectId }), query: { action: "create" } }), 403);
  }
  await refused("upload-original", ev(b({ listingId: "list-1" })), 403);
  await refused("generate-thumbnail", ev(b({ sourceUrl: "https://bkt.s3.us-west-1.amazonaws.com/listings/slug-1/a.jpg" })), 403);
  await refused("generate-thumbnail", ev(b({ sourceUrl: "http://169.254.169.254/latest" })), 403);
  await refused("write-prospect-meta", ev(b({ slug: "slug-1" })), 403);
  await refused("video-job", ev({ ...b({ listingId: "list-1" }), query: { action: "create" } }), 403);
  await refused("video-job", ev({ token: "t-other", query: { action: "frames", listingId: "list-1" } }), 403);
  await refused("video-job", ev({ token: "t-other", query: { action: "status", jobId: "job-1" } }), 403);
  for (const action of ["regenerate", "download", "quote"]) await refused("video-job", ev({ ...b({ jobId: "job-1" }), query: { action } }), 403);
  await refused("video-job", ev({ token: "t-other", query: { action: "balance", userId: "other-1", listingId: "list-1" } }), 403);
});

test("another subscriber's staged photo can't be used, relinked or reached by naming your own listing", async () => {
  const theirs = "https://bkt.s3.us-west-1.amazonaws.com/listings/slug-1/a.jpg";
  const b = (extra) => ({ token: "t-other", body: { userId: "other-1", ...extra } });
  for (const action of ["create", "regenerate"]) await refused("video-job", ev({ ...b({ frames: [{ imageUrl: theirs }] }), query: { action } }), 403);
  await refused("upload-clean-copy", ev(b({ action: "link", stagedUrl: theirs, cleanKey: "x", badgeType: "none" })), 403);
  await refused("upload-clean-copy", ev(b({ action: "presign", projectId: "proj-1" })), 403);
  for (const up of ["/../", "/%2e%2e/", "/.%2E/"]) {
    await refused("generate-thumbnail", ev(b({ sourceUrl: "https://bkt.s3.us-west-1.amazonaws.com/smart-stage" + up + "listings/x/a.jpg" })), 403);
  }
  calls.length = 0;
  await guard.assertStagedUrls("owner-1", [theirs, "https://elsewhere.test/own-upload.jpg"]);
  // A request body naming a listing you own must not cover for another listing in the address.
  const q = await fn("video-job")(ev({ token: "t-owner", body: { listingId: "list-1" }, query: { action: "frames", listingId: "not-mine" } }), {});
  assert.strictEqual(q.statusCode, 403);
});

test("retired write tools are closed to ordinary subscribers", async () => {
  for (const n of ["save-staged-image", "backfill-listings"]) await refused(n, ev({ token: "t-owner", body: { creditsUsed: -100 } }), 403);
});

test("video actions that need a subscriber id refuse a request without one", async () => {
  for (const action of ["create", "regenerate", "download", "quote"]) await refused("video-job", ev({ token: "t-other", query: { action } }), 403);
  for (const action of ["balance", "pending"]) await refused("video-job", ev({ token: "t-other", query: { action } }), 403);
});

test("owner, team lead, platform admin and our own servers reach the handler", async () => {
  const seen = [];
  const wrapped = guard.protect(async () => { seen.push(1); return { statusCode: 200 }; }, {
    check: async ({ userId, body }) => {
      if (body.projectId) await guard.assertProjectId(userId, body.projectId);
      if (body.listingId) await guard.assertListingId(userId, body.listingId);
      if (body.jobId) await guard.assertVideoJob(userId, body.jobId);
    },
  });
  const ok = async (event) => assert.strictEqual((await wrapped(event, {})).statusCode, 200);
  for (const projectId of ["proj-1", "pros-1", "old-1"]) { await ok(ev({ token: "t-owner", body: { projectId } })); await ok(ev({ token: "t-admin", body: { projectId } })); }
  await ok(ev({ token: "t-lead", body: { listingId: "list-1" } }));
  await ok(ev({ token: "t-owner", body: { jobId: "job-1" } }));
  await ok(ev({ headers: { "x-internal-key": "int-key" } }));
  await ok(ev({ method: "OPTIONS" }));
  assert.strictEqual(seen.length, 10);
});

test("a failed ownership lookup refuses the request", async () => {
  const wrapped = guard.protect(async () => ({ statusCode: 200 }), { check: async () => { throw new Error("db down"); } });
  assert.strictEqual((await wrapped(ev({ token: "t-owner" }), {})).statusCode, 503);
});

test("every protected endpoint lets the owner (or the admin, for admin tools) past the gate", async () => {
  const body = { userId: "owner-1", projectId: "proj-1", listingId: "list-1" };
  for (const n of PROTECTED) {
    const admin = ["haiku-planner-test", "zillow-scan-test", "save-staged-image", "backfill-listings"].includes(n);
    const r = await fn(n)(ev({ token: admin ? "t-admin" : "t-owner", body: admin ? {} : body }), {});
    const code = (() => { try { return JSON.parse(r.body).code; } catch { return null; } })();
    assert.ok(![401, 503].includes(r.statusCode) && code !== "FORBIDDEN", `${n} -> ${r.statusCode} ${r.body}`);
  }
});

// A failed re-render gives back what that attempt charged, not every AI Motion Image ever charged on the video (demo).
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");

const state = { job: null, billed: 0, framesFail: false, refunds: [], patches: [], email: "demo@smartstagepro.com" };
const server = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.url.startsWith("/auth/v1/admin/users/")) return send(200, { email: state.email, app_metadata: { ux001: state.email.startsWith("demo") } });
    if (req.url.startsWith("/rest/v1/video_job_frames")) return state.framesFail ? send(500, { message: "down" }) : send(200, Array.from({ length: state.billed }, (_, i) => ({ sequence_order: i })));
    if (req.url.startsWith("/rest/v1/video_jobs")) {
      if (req.method === "GET") return send(200, [state.job]);
      const p = JSON.parse(body); state.patches.push(p); Object.assign(state.job, p); return send(200, [state.job]);
    }
    if (req.url.startsWith("/.netlify/functions/debit-credit")) { state.refunds.push(JSON.parse(body).cost); return send(200, {}); }
    send(404, {});
  });
});
let handler;
test.before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: "k", SITE_URL: url, WEBHOOK_SECRET: "s", INTERNAL_API_KEY: "i" });
  // The app calls itself over https; the stand-in is plain http.
  require("https").request = (o, cb) => http.request({ ...o, port: server.address().port }, cb);
  ({ handler } = require("../netlify/functions/video-notify"));
});
test.after(() => server.close());

async function fail(setup) {
  Object.assign(state, { billed: 0, framesFail: false, refunds: [], patches: [], email: "demo@smartstagepro.com" }, setup);
  state.job = { id: "j", user_id: "u", status: "processing", listing_id: "l", ...setup.job };
  const out = await handler({ httpMethod: "POST", headers: { "x-webhook-secret": "s" }, body: JSON.stringify({ jobId: "j", status: "failed", error: "x" }) });
  return out.statusCode;
}

test("a failed re-render refunds its own charges and leaves the earlier ones charged", async () => {
  await fail({ billed: 1, job: { kling_images_charged: 20, narration_images_charged: 3 } });
  assert.deepStrictEqual(state.refunds, [8]);
  assert.strictEqual(state.job.kling_images_charged, 15);
});

test("a failed re-render that charged nothing new refunds nothing", async () => {
  await fail({ billed: 0, job: { kling_images_charged: 10, narration_images_charged: 0 } });
  assert.deepStrictEqual(state.refunds, []);
});

test("a failed first render refunds everything it charged, as before", async () => {
  await fail({ billed: 2, job: { kling_images_charged: 10, narration_images_charged: 3 } });
  assert.deepStrictEqual(state.refunds, [13]);
});

test("if the attempt's frames cannot be read, the job still fails and is refunded as before", async () => {
  await fail({ framesFail: true, job: { kling_images_charged: 10 } });
  assert.deepStrictEqual([state.job.status, state.refunds], ["failed", [10]]);
});

test("other accounts are refunded as they are today", async () => {
  await fail({ email: "agent@example.com", billed: 1, job: { kling_images_charged: 20, narration_images_charged: 3 } });
  assert.deepStrictEqual(state.refunds, [23]);
});

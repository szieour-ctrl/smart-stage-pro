// The four retired tools answer only to a signed-in platform administrator, and a refusal touches nothing.
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");
Object.assign(process.env, { SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc", PLATFORM_ADMIN_USER_IDS: "admin-1" });
const calls = [];
https.request = (opts, cb) => {
  const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = () => {
    calls.push({ path: opts.path, method: opts.method || "GET" });
    const t = String(opts.headers.Authorization || "").slice(7);
    const res = new EventEmitter(); res.statusCode = t === "admin" || t === "user" ? 200 : 401;
    process.nextTick(() => { cb(res); res.emit("data", JSON.stringify(res.statusCode === 200 ? { id: t === "admin" ? "admin-1" : "user-1" } : {})); res.emit("end"); });
  };
  return req;
};
const NAMES = ["save-staged-image", "backfill-listings", "haiku-planner-test", "zillow-scan-test"];

test("anonymous, bad-token and ordinary callers are refused; only the sign-in check runs", async () => {
  for (const n of NAMES) for (const token of [null, "junk", "user"]) for (const httpMethod of ["POST", "GET"]) {
    calls.length = 0;
    const r = await require("../netlify/functions/" + n).handler({ httpMethod, headers: token ? { authorization: "Bearer " + token } : {}, queryStringParameters: { url: "x" }, body: JSON.stringify({ creditsUsed: -100 }) });
    assert.strictEqual(r.statusCode, 403, `${n} ${token} ${httpMethod}`);
    assert.ok(calls.every((c) => c.path === "/auth/v1/user"), n);
  }
});

test("an administrator still reaches the tool", async () => {
  for (const n of NAMES) {
    const r = await require("../netlify/functions/" + n).handler({ httpMethod: "OPTIONS", headers: {} });
    assert.notStrictEqual(r.statusCode, 403, n);
    const a = await require("../netlify/functions/" + n).handler({ httpMethod: "PUT", headers: { authorization: "Bearer admin" }, queryStringParameters: {}, body: "{}" });
    assert.notStrictEqual(a.statusCode, 403, n);
  }
});

// Staging input and room rules (admin trial first, all users from Dec 14, 2026).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const crypto = require("crypto");
const { EventEmitter } = require("events");
const sharp = require("sharp");

Object.assign(process.env, {
  SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k",
  PLATFORM_ADMIN_USER_IDS: "admin-1", INTERNAL_API_KEY: "shared",
});
const { handler } = require("../netlify/functions/stage-openai");

async function run({ user, kind, statuses = [202], blur = 1.2 }) {
  const sent = [];
  const real = https.request;
  https.request = (options, cb) => {
    const req = new EventEmitter();
    let body = Buffer.alloc(0);
    req.write = (b) => { body = Buffer.concat([body, Buffer.from(b)]); };
    req.setTimeout = () => {};
    req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const res = new EventEmitter();
      const auth = options.path === "/auth/v1/user";
      res.statusCode = auth ? 200 : statuses[Math.min(sent.length, statuses.length - 1)];
      if (!auth) sent.push(body);
      cb(res);
      if (auth) res.emit("data", JSON.stringify({ id: user }));
      res.emit("end");
    });
    return req;
  };
  try {
    // Random noise compresses badly, so this exercises the step-down.
    const image = await sharp(crypto.randomBytes(1536 * 1024 * 3), { raw: { width: 1536, height: 1024, channels: 3 } })
      .blur(blur).jpeg({ quality: 92 }).toBuffer();
    const out = await handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({
      imageBase64: image.toString("base64"), mimeType: "image/jpeg", stagingPrompt: "Stage it.".repeat(1500), ctx: { kind },
    }) });
    const jobs = await Promise.all(sent.map(async (b) => {
      const p = JSON.parse(b);
      const meta = await sharp(Buffer.from(p.imageBase64, "base64")).metadata();
      return { bytes: b.length, width: meta.width, prompt: p.stagingPrompt };
    }));
    return { status: out.statusCode, jobs };
  } finally { https.request = real; }
}

test("admin staging sends a larger image under 240KB with the wall-controls rule", async () => {
  const { status, jobs } = await run({ user: "admin-1", kind: "stage" });
  assert.strictEqual(status, 200);
  assert.strictEqual(jobs.length, 1);
  assert.ok(jobs[0].width > 768, `width ${jobs[0].width}`);
  assert.ok(jobs[0].bytes <= 240000, `bytes ${jobs[0].bytes}`);
  assert.match(jobs[0].prompt, /WALL CONTROLS:/);
  assert.match(jobs[0].prompt, /must sit fully above light switches, thermostats and outlets/);
  assert.match(jobs[0].prompt, /A mounted TV covers any outlet box behind it/);
});

test("subscribers get the same larger image and room rules", async () => {
  const { jobs } = await run({ user: "someone-else", kind: "stage" });
  assert.ok(jobs[0].width > 768);
  assert.match(jobs[0].prompt, /WALL CONTROLS:/);
  assert.match(jobs[0].prompt, /A mounted TV covers/);
});

test("non-staging jobs keep the 768px input and get no room rule", async () => {
  const { jobs } = await run({ user: "someone-else", kind: "preset" });
  assert.strictEqual(jobs[0].width, 768);
  assert.doesNotMatch(jobs[0].prompt, /WALL CONTROLS:/);
});

test("admin revision gets the larger image but not the vacant-staging rule", async () => {
  const { jobs } = await run({ user: "admin-1", kind: "iterate" });
  assert.ok(jobs[0].width > 768);
  assert.doesNotMatch(jobs[0].prompt, /WALL CONTROLS:/);
});

test("a failed 1536px hand-off retries at 1152px", async () => {
  const { status, jobs } = await run({ user: "admin-1", kind: "stage", statuses: [500, 202], blur: 3 });
  assert.strictEqual(status, 200);
  assert.strictEqual(jobs.length, 2);
  assert.ok(jobs[1].width <= 1152 && jobs[1].width > 768, `width ${jobs[1].width}`);
  assert.ok(jobs[1].width < jobs[0].width);
});

test("if both larger hand-offs fail it uses the standard 768px input", async () => {
  const { status, jobs } = await run({ user: "admin-1", kind: "stage", statuses: [500, 500, 202], blur: 3 });
  assert.strictEqual(status, 200);
  assert.strictEqual(jobs.length, 3);
  assert.strictEqual(jobs[2].width, 768);
});

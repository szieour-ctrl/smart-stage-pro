// Dec 14, 2026: admin-only Hero Shot trial — Flare at high complexity, input up to 1536px.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");
const sharp = require("sharp");

Object.assign(process.env, {
  SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k",
  PLATFORM_ADMIN_USER_IDS: "admin-1", INTERNAL_API_KEY: "shared",
});
const { handler } = require("../netlify/functions/stage-openai");
const { imageSettingsFor } = require("../netlify/functions/lib/image-model");

async function run({ user, inputDim, width = 1100, statuses = [202] }) {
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
      if (!auth) sent.push({ path: options.path, body });
      cb(res);
      if (auth) res.emit("data", JSON.stringify({ id: user }));
      res.emit("end");
    });
    return req;
  };
  try {
    const image = await sharp({ create: { width, height: Math.round(width * 2 / 3), channels: 3, background: "#678" } }).jpeg().toBuffer();
    const out = await handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({
      imageBase64: image.toString("base64"), mimeType: "image/jpeg", stagingPrompt: "Render the crop.", ctx: { kind: "hero", inputDim },
    }) });
    const jobs = await Promise.all(sent.map(async (s) => {
      const p = JSON.parse(s.body);
      const meta = await sharp(Buffer.from(p.imageBase64, "base64")).metadata();
      return { path: s.path, width: meta.width, prompt: p.stagingPrompt };
    }));
    return { jobs, body: JSON.parse(out.body) };
  } finally { https.request = real; }
}

test("admin Hero Shots use Flare high; everyone else is unchanged", () => {
  const env = { PLATFORM_ADMIN_USER_IDS: "admin-1", STAGE_IMAGE_COMPLEXITY: "low" };
  const job = { kind: "hero", userId: "admin-1", authed: true, internal: true };
  assert.deepStrictEqual(imageSettingsFor(job, env), { model: "gpt-image-2.6-flare", complexity: "high" });
  for (const other of [{ ...job, userId: "someone" }, { ...job, internal: false }, { ...job, authed: false }]) {
    assert.deepStrictEqual(imageSettingsFor(other, env), { model: "gpt-image-2", complexity: null });
  }
});

test("admin Hero Shots send the crop at its own size, without the staging rules", async () => {
  const { jobs, body } = await run({ user: "admin-1" });
  assert.strictEqual(jobs[0].width, 1100);
  assert.strictEqual(body.inputDim, 1100);
  assert.match(jobs[0].path, /hero-openai-background/);
  assert.strictEqual(jobs[0].prompt.includes("WALL CONTROLS"), false);
});

test("admin can compare at 768 or 1024", async () => {
  assert.strictEqual((await run({ user: "admin-1", inputDim: 768 })).jobs[0].width, 768);
  assert.strictEqual((await run({ user: "admin-1", inputDim: 1024 })).jobs[0].width, 1024);
});

test("subscribers keep the 768px Hero Shot input", async () => {
  const { jobs, body } = await run({ user: "someone-else", inputDim: 1024 });
  assert.strictEqual(jobs[0].width, 768);
  assert.strictEqual(body.inputDim, 768);
});

test("a failed large hand-off falls back to 768px", async () => {
  const { jobs, body } = await run({ user: "admin-1", statuses: [500, 500, 202] });
  assert.strictEqual(jobs[jobs.length - 1].width, 768);
  assert.strictEqual(body.inputDim, 768);
});

// Dec 17, 2026 — reproduce the administrator-only `oversized_image` refusal safely and document recovery. No paid call is made: the Anthropic
// endpoint is stubbed, and it answers the way the real API does when the request asks for an error instead of a silent resize.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");
const sharp = require("sharp");
Object.assign(process.env, { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", PLATFORM_ADMIN_USER_IDS: "admin-1", ANTHROPIC_API_KEY: "x" });
const { _detectCore } = require("../netlify/functions/detect-hero-shots");
const LIMIT = 1568; // long edge above which the API resizes (or, with oversized_image:"error", refuses)

async function jpeg(w, h) { return (await sharp({ create: { width: w, height: h, channels: 3, background: "#789" } }).jpeg({ quality: 40 }).toBuffer()).toString("base64"); }
async function withStub(fn) {
  const real = https.request, seen = [];
  https.request = (options, cb) => {
    const req = new EventEmitter(); let body = "";
    req.write = (b) => { body += Buffer.from(b).toString(); }; req.setTimeout = () => {}; req.destroy = () => {};
    req.end = () => setImmediate(async () => {
      const p = JSON.parse(body), img = p.messages[0].content[0];
      const meta = await sharp(Buffer.from(img.source.data, "base64")).metadata();
      seen.push({ strict: img.oversized_image, w: meta.width, h: meta.height });
      const res = new EventEmitter(); res.headers = {};
      if (img.oversized_image === "error" && Math.max(meta.width, meta.height) > LIMIT) {
        res.statusCode = 400;
        cb(res); res.emit("data", Buffer.from(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `messages.0.content.0.image: image dimensions exceed the limit (${meta.width}x${meta.height}); oversized_image is set to error` } })));
      } else {
        res.statusCode = 200; cb(res);
        res.emit("data", Buffer.from(JSON.stringify({ model: "m", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: JSON.stringify({ room_type: "dining", hero_shots: [] }) }] })));
      }
      res.emit("end");
    });
    return req;
  };
  try { return await fn(seen); } finally { https.request = real; }
}

test("administrator with the strict-image switch on: an oversized photo is refused, not silently resized", async () => {
  const big = await jpeg(2400, 1600);
  await withStub(async (seen) => {
    await assert.rejects(() => _detectCore({ imageBase64: big, mimeType: "image/jpeg", width: 2400, height: 1600, strictImage: true }, "x", true, { engine: true }), /oversized_image|dimensions exceed|400/i);
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].strict, "error");
  });
});

test("recovery 1: the calibrated 1536px detector copy passes the same switch (the normal path never trips it)", async () => {
  const ok = await jpeg(1536, 1024);
  await withStub(async (seen) => {
    const r = await _detectCore({ imageBase64: ok, mimeType: "image/jpeg", width: 1536, height: 1024, strictImage: true }, "x", true, { engine: true });
    assert.ok(r);
    assert.strictEqual(seen[0].strict, "error");
    assert.strictEqual(seen.length, 1, "one request, no retry of a rejected identical input");
  });
});

test("recovery 2: switching the strict flag off lets the API resize; a subscriber never sends the flag at all", async () => {
  const big = await jpeg(2400, 1600);
  await withStub(async (seen) => {
    await _detectCore({ imageBase64: big, mimeType: "image/jpeg", width: 2400, height: 1600, strictImage: false }, "x", true, { engine: true });
    await _detectCore({ imageBase64: big, mimeType: "image/jpeg", width: 2400, height: 1600, strictImage: true }, "x", false, { engine: true }); // not an administrator
    assert.deepStrictEqual(seen.map(s => s.strict), [undefined, undefined]);
  });
});

// Dec 14, 2026: Hero Shot photographic style (Editorial Depth of Field), platform admins only.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const https = require("https");
const { EventEmitter } = require("events");
const sharp = require("sharp");

Object.assign(process.env, {
  SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k",
  PLATFORM_ADMIN_USER_IDS: "admin-1", INTERNAL_API_KEY: "shared",
});
const { handler } = require("../netlify/functions/stage-openai");
const { EDITORIAL_DOF, withEditorialDof, cleanStyleAdvice } = require("../netlify/functions/lib/hero-style");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const refine = fs.readFileSync(path.join(__dirname, "../hero-refine.js"), "utf8");
const detect = fs.readFileSync(path.join(__dirname, "../netlify/functions/detect-hero-shots.js"), "utf8");

async function run({ user, ctx, dryRun }) {
  const sent = [];
  const real = https.request;
  https.request = (options, cb) => {
    const req = new EventEmitter();
    let body = Buffer.alloc(0);
    req.write = (b) => { body = Buffer.concat([body, Buffer.from(b)]); };
    req.setTimeout = () => {}; req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const res = new EventEmitter();
      const auth = options.path === "/auth/v1/user";
      res.statusCode = auth ? 200 : 202;
      if (!auth) sent.push(JSON.parse(body));
      cb(res);
      if (auth) res.emit("data", JSON.stringify({ id: user }));
      res.emit("end");
    });
    return req;
  };
  try {
    const image = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#678" } }).jpeg().toBuffer();
    const out = await handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify(
      dryRun ? { dryRun: true, ctx } : { imageBase64: image.toString("base64"), mimeType: "image/jpeg", stagingPrompt: "Render the crop.", ctx }) });
    return { prompt: sent[0] && sent[0].stagingPrompt, body: JSON.parse(out.body) };
  } finally { https.request = real; }
}

test("the style block carries the approved wording", () => {
  assert.match(EDITORIAL_DOF, /^EDITORIAL REAL ESTATE PHOTOGRAPHY — DEPTH OF FIELD/);
  assert.match(EDITORIAL_DOF, /f\/5\.6–f\/8/);
  assert.match(EDITORIAL_DOF, /Avoid pronounced bokeh, portrait-style blur/);
  assert.match(EDITORIAL_DOF, /sole focal point\.$/);
});

test("focal wording is added only when given, and is trimmed", () => {
  assert.doesNotMatch(withEditorialDof("P", null), /Featured area/);
  const t = withEditorialDof("P", { primary: "Dining table and chairs", secondary: "Living room and yard" });
  assert.match(t, /Featured area \(keep sharp\): Dining table and chairs\./);
  assert.match(t, /Beyond it \(gently soft\): Living room and yard\./);
  assert.ok(withEditorialDof("P", { primary: "x".repeat(900) }).length < 2200);
});

test("Vision advice is cleaned: unknown values fall back to standard", () => {
  assert.strictEqual(cleanStyleAdvice({}).recommended_photographic_style, "standard");
  assert.strictEqual(cleanStyleAdvice({ recommended_photographic_style: "bokeh" }).recommended_photographic_style, "standard");
  const a = cleanStyleAdvice({ recommended_photographic_style: "editorial_dof", primary_focal_area: " Dining  set ", recommendation_reason: "r" });
  assert.deepStrictEqual([a.recommended_photographic_style, a.primary_focal_area, a.secondary_background], ["editorial_dof", "Dining set", null]);
});

test("the existing Vision request carries the new fields, with no second call", () => {
  for (const f of ["recommended_photographic_style", "primary_focal_area", "secondary_background", "recommendation_reason"]) assert.ok(detect.includes(f), f);
  assert.strictEqual((detect.match(/api\.anthropic\.com/g) || []).length, 1);
  assert.match(detect, /max_tokens: 4000/);
});

test("admin Hero Shot with the style gets the block and focal wording", async () => {
  const { prompt } = await run({ user: "admin-1", ctx: { kind: "hero", heroStyle: "editorial_dof", heroFocal: { primary: "Dining set", secondary: "Yard" } } });
  assert.match(prompt, /EDITORIAL REAL ESTATE PHOTOGRAPHY/);
  assert.match(prompt, /Featured area \(keep sharp\): Dining set\./);
});

test("everyone else, and every other kind of job, is unchanged", async () => {
  assert.doesNotMatch((await run({ user: "someone", ctx: { kind: "hero", heroStyle: "editorial_dof" } })).prompt, /EDITORIAL REAL ESTATE/);
  assert.doesNotMatch((await run({ user: "admin-1", ctx: { kind: "hero" } })).prompt, /EDITORIAL REAL ESTATE/);
  assert.doesNotMatch((await run({ user: "admin-1", ctx: { kind: "preset", heroStyle: "editorial_dof" } })).prompt, /EDITORIAL REAL ESTATE/);
  assert.doesNotMatch((await run({ user: "admin-1", ctx: { kind: "stage", heroStyle: "editorial_dof" } })).prompt, /EDITORIAL REAL ESTATE/);
});

test("the dry run reports who is an admin and starts no job", async () => {
  assert.strictEqual((await run({ user: "admin-1", ctx: { kind: "hero" }, dryRun: true })).body.admin, true);
  assert.strictEqual((await run({ user: "someone", ctx: { kind: "hero" }, dryRun: true })).body.admin, false);
});

test("page: Standard is the default, the style is admin-only, and Generate Final is untouched", () => {
  assert.match(html, /value="standard" \$\{on \? '' : 'checked'\}/);
  assert.match(html, /if \(!_heroAdminFlagValue\) return '';/);
  assert.match(html, /✦ AI Recommended/);
  assert.match(html, /styleChoice: _heroAdminFlagValue/);
  assert.match(refine, /Editorial Depth of Field/);
  const a = html.indexOf("async function generateHeroShotFinal"), b = html.indexOf("\n}\n", a);
  assert.doesNotMatch(html.slice(a, b), /photoStyle|heroStyle/);
});

test("Depth of Field rides on the one-line Hero prompt: the server adds its block, nothing else is sent", () => {
  assert.match(html, /const groundedPrompt = 'Duplicate this image exactly\.';/);
  assert.match(html, /if \(dofOn\) \{ heroCtx\.heroStyle = 'editorial_dof'/);
});

test("Depth of Field prompt does not carry 'Duplicate this image exactly.'", () => {
  const { withEditorialDof, EDITORIAL_DOF } = require("../netlify/functions/lib/hero-style");
  const out = withEditorialDof("Duplicate this image exactly.", { primary: "island", secondary: "living room" });
  assert.doesNotMatch(out, /Duplicate this image exactly/);
  assert.ok(out.startsWith(EDITORIAL_DOF));
  assert.match(out, /Featured area \(keep sharp\): island\. Beyond it \(gently soft\): living room\./);
});

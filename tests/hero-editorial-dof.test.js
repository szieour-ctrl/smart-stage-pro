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
const { STANDARD_PROMPT, editorialDofPrompt, heroPromptFor, cleanStyleAdvice } = require("../netlify/functions/lib/hero-style");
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
      res.headers = { 'content-range': '0-0/0' };
      // Dec 17, 2026: the paid-render check reads this user's Hero Shot debits. The test user has paid for a batch of four.
      if (/^\/rest\/v1\/rpc\//.test(options.path)) { res.statusCode = 200; cb(res); res.emit('data', JSON.stringify({ ok: true })); res.emit('end'); return; } // Dec 17, 2026: the order server authorises this render
      if (/^\/rest\/v1\//.test(options.path)) { res.statusCode = 200; cb(res); res.emit('end'); return; }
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
      dryRun ? { dryRun: true, ctx } : { imageBase64: image.toString("base64"), mimeType: "image/jpeg", stagingPrompt: "Render the crop.", ctx: Object.assign({ heroOrder: { cropId: "c1", attempt: 1 } }, ctx) }) });
    return { prompt: sent[0] && sent[0].stagingPrompt, body: JSON.parse(out.body) };
  } finally { https.request = real; }
}

test("Standard and Editorial DOF prompts are exactly the approved wording", () => {
  assert.ok(STANDARD_PROMPT.startsWith("Reproduce the supplied photograph exactly.\n\nPreserve the original framing, camera perspective,"));
  assert.ok(STANDARD_PROMPT.endsWith("Maintain natural photographic sharpness and detail."));
  assert.doesNotMatch(STANDARD_PROMPT, /AB 723|PRIMARY ROLE|Featured area/);
  const d = editorialDofPrompt(null);
  assert.ok(d.startsWith("Reproduce the supplied photograph exactly, changing\nonly the photographic depth of field."));
  // Dec 16, 2026 (Sam): Editorial Depth of Field preset replaced; the foreground instruction is gone.
  assert.match(d, /Establish the plane of focus on the featured area,/);
  assert.match(d, /Do not shift focus to a closer object simply because\nit occupies the foreground\./);
  assert.match(d, /Avoid pronounced blur, exaggerated bokeh, artificial\nblur boundaries, miniature effects and isolated object focus\./);
  assert.doesNotMatch(d, /including its foreground furnishings and accessories|Apply subtle, progressive optical softness only\nto the more distant background/);
  assert.ok(d.endsWith("Do not force a visible blur effect."));
  assert.doesNotMatch(d, /Duplicate|Featured area:|Background:/);
  assert.strictEqual(heroPromptFor("standard"), STANDARD_PROMPT);
  assert.strictEqual(heroPromptFor(undefined, { primary: "x" }), STANDARD_PROMPT);
});

test("focal lines are added only when Vision's descriptions are still reliable, and are trimmed", () => {
  assert.doesNotMatch(editorialDofPrompt(null), /Featured area/);
  const t = editorialDofPrompt({ primary: "Dining table and chairs", secondary: "Living room and yard" });
  assert.match(t, /\nFeatured area: Dining table and chairs\nBackground: Living room and yard\n\nEstablish the plane of focus on the featured area,/);
  // focal ordering: the descriptions sit after the preserve-everything block and before the focus instructions
  assert.ok(t.indexOf("Do not zoom, crop or recompose.") < t.indexOf("Featured area:") && t.indexOf("Background:") < t.indexOf("Establish the plane of focus"));
  assert.doesNotMatch(editorialDofPrompt({ secondary: "Yard only" }), /Featured area:|Background:/); // no valid primary: neither line
  assert.ok(editorialDofPrompt({ primary: "x".repeat(900) }).includes("Featured area: " + "x".repeat(160) + "\n") && !editorialDofPrompt({ primary: "x".repeat(900) }).includes("x".repeat(161)));
});

test("Vision advice is cleaned: unknown values fall back to standard", () => {
  assert.strictEqual(cleanStyleAdvice({}).recommended_photographic_style, "standard");
  assert.strictEqual(cleanStyleAdvice({ recommended_photographic_style: "bokeh" }).recommended_photographic_style, "standard");
  const a = cleanStyleAdvice({ recommended_photographic_style: "editorial_dof", primary_focal_area: " Dining  set ", recommendation_reason: "r" });
  assert.deepStrictEqual([a.recommended_photographic_style, a.primary_focal_area, a.secondary_background], ["editorial_dof", "Dining set", null]);
});

test("the existing Vision request carries the new fields, with no second call", () => {
  for (const f of ["recommended_style", "primary_focal_area", "secondary_background"]) assert.ok(detect.includes(f), f);
  assert.strictEqual((detect.match(/api\.anthropic\.com/g) || []).length, 1);
  assert.match(detect, /max_tokens: styleAdvice \? 4000 : 3000/);
  assert.match(detect, /\(styleAdvice \? \(/); // style fields are asked for the administrator only
});

test("admin Hero Shot with the style gets the block and focal wording", async () => {
  const { prompt } = await run({ user: "admin-1", ctx: { kind: "hero", heroStyle: "editorial_dof", heroFocal: { primary: "Dining set", secondary: "Yard" } } });
  assert.match(prompt, /changing\s+only the photographic depth of field/);
  assert.match(prompt, /Featured area: Dining set\nBackground: Yard/);
  assert.doesNotMatch(prompt, /Render the crop|Duplicate this image/);
});

test("every signed-in subscriber gets the calibrated style prompts (Dec 17, 2026); every other kind of job is unchanged", async () => {
  assert.match((await run({ user: "someone", ctx: { kind: "hero", heroStyle: "editorial_dof" } })).prompt, /changing\s+only the photographic depth of field/);
  assert.doesNotMatch((await run({ user: "admin-1", ctx: { kind: "hero" } })).prompt, /changing\s+only the photographic depth of field/);
  assert.doesNotMatch((await run({ user: "admin-1", ctx: { kind: "preset", heroStyle: "editorial_dof" } })).prompt, /changing\s+only the photographic depth of field/);
  assert.doesNotMatch((await run({ user: "admin-1", ctx: { kind: "stage", heroStyle: "editorial_dof" } })).prompt, /changing\s+only the photographic depth of field/);
});

test("the dry run reports who is an admin and starts no job", async () => {
  assert.strictEqual((await run({ user: "admin-1", ctx: { kind: "hero" }, dryRun: true })).body.admin, true);
  assert.strictEqual((await run({ user: "someone", ctx: { kind: "hero" }, dryRun: true })).body.admin, false);
});

test("page: Standard is the default for the administrator, every subscriber chooses a style, and Generate Final never sees one", () => {
  assert.match(html, /function heroStyleValue\(v\) \{ return HERO_STYLE_INFO\[v\] \? v : 'standard'; \}/); // anything unknown is Standard
  assert.match(html, /\$\{cur === v \? 'checked' : ''\}/);
  assert.match(html, /✦ AI Recommended/);
  assert.match(html, /styleChoice: \{ value: heroStyleValue/);
  assert.match(refine, /Editorial Depth of Field/);
  const a = html.indexOf("async function generateHeroShotFinal"), b = html.indexOf("\n}\n", a);
  assert.doesNotMatch(html.slice(a, b), /photoStyle|heroStyle/);
});

test("a subscriber gets the calibrated prompt, not the one the page sends; only the administrator is told the outgoing text", async () => {
  const sub = await run({ user: "someone", ctx: { kind: "hero", heroStyle: "editorial_dof" } });
  assert.doesNotMatch(sub.prompt, /Render the crop\./);
  assert.match(sub.prompt, /changing\s+only the photographic depth of field/);
  assert.strictEqual(sub.body.heroPrompt, undefined);
  const adm = (await run({ user: "admin-1", ctx: { kind: "hero" } })).prompt;
  assert.strictEqual(adm, STANDARD_PROMPT);
  assert.doesNotMatch(adm, /Render the crop|television/i);
});

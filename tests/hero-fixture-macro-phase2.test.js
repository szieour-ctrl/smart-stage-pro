// Phase 2 (Dec 16, 2026, Sam): Hero Fixture Macro as a third photographic style, Vision recommendation of all three,
// and administrator evaluation of the same crop under each. Standard, Editorial DOF, composition, credits and subscribers unchanged.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const { EventEmitter } = require("events");
const { execSync } = require("child_process");
const sharp = require("sharp");

Object.assign(process.env, {
  SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k",
  PLATFORM_ADMIN_USER_IDS: "admin-1", INTERNAL_API_KEY: "shared",
});
const { handler } = require("../netlify/functions/stage-openai");
const hs = require("../netlify/functions/lib/hero-style");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const refine = fs.readFileSync(path.join(__dirname, "../hero-refine.js"), "utf8");
const detect = fs.readFileSync(path.join(__dirname, "../netlify/functions/detect-hero-shots.js"), "utf8");
const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");

async function run({ user, ctx }) {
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
      { imageBase64: image.toString("base64"), mimeType: "image/jpeg", stagingPrompt: "Render the crop.", ctx: Object.assign({ heroOrder: { cropId: "c1", attempt: 1 } }, ctx) }) });
    return { prompt: sent[0] && sent[0].stagingPrompt, body: JSON.parse(out.body) };
  } finally { https.request = real; }
}

// The prompt exactly as Sam wrote it, with the one substitution.
const MACRO = (subject) => `Reproduce the supplied photograph exactly, changing only
the photographic depth of field.

Keep the complete featured fixture or architectural
detail sharply focused, preserving its existing shape,
dimensions, materials, finishes and visible components.

Apply pronounced, natural photographic depth of field
with smooth, progressive optical softness in front of
and behind the featured subject where spatial
separation exists.

Maintain enough recognizable surrounding context to
establish the fixture's location within the property.

Preserve the original framing, camera perspective,
architecture, furnishings, lighting and exterior views.

Do not add, remove, replace, reposition or redesign
anything. Do not reconstruct missing or cropped
components. Do not zoom, crop or recompose.

Avoid artificial blur boundaries, excessive bokeh,
miniature effects and distortion.

${subject ? `Featured subject: ${subject}\n\n` : ""}Keep the entire visible featured subject sharp.
Do not force blur where no meaningful depth
separation exists.`;

test("Standard and Editorial DOF prompts are byte-for-byte the Phase 1e wording (pinned by hash)", () => {
  assert.strictEqual(sha(hs.STANDARD_PROMPT), "623bca5352fa5d6e4de99fb35a2cf95596c9a55beac233436622ce674549d818");
  assert.strictEqual(sha(hs.editorialDofPrompt(null)), "e63a1539eb2853139d518bba69643987b895fa541e557e1aea3092cc365dccce");
  assert.strictEqual(sha(hs.editorialDofPrompt({ primary: "A table", secondary: "A room" })), "0e4cf41d524072d5e61c7597814638bcf9b1da3f52ba7a4549ad90dd4256a39b");
});

test("Hero Fixture Macro prompt is exactly the specified text; the featured subject line is the only variable part", () => {
  const subject = "Brushed-nickel ceiling fan with five wood blades and frosted light bowl";
  assert.strictEqual(hs.heroPromptFor("fixture_macro", { primary: subject }), MACRO(subject));
  // no reliable description: the line is left out and nothing else changes
  assert.strictEqual(hs.heroPromptFor("fixture_macro", null), MACRO(""));
  assert.strictEqual(hs.heroPromptFor("fixture_macro", { primary: "   " }), MACRO(""));
  assert.doesNotMatch(hs.heroPromptFor("fixture_macro", null), /<primary_focal_area>|Featured subject/);
  assert.deepStrictEqual(hs.STYLES, ["standard", "editorial_dof", "fixture_macro"]);
  // the other two styles are not affected by a focal description meant for Macro
  assert.strictEqual(hs.heroPromptFor("standard", { primary: subject }), hs.STANDARD_PROMPT);
});

test("recommended_style supports all three values; unknown or missing becomes standard; the older field name still reads", () => {
  for (const v of hs.STYLES) assert.strictEqual(hs.cleanStyleAdvice({ recommended_style: v }).recommended_photographic_style, v);
  assert.strictEqual(hs.cleanStyleAdvice({ recommended_style: "macro" }).recommended_photographic_style, "standard");
  assert.strictEqual(hs.cleanStyleAdvice({}).recommended_photographic_style, "standard");
  assert.strictEqual(hs.cleanStyleAdvice({ recommended_photographic_style: "fixture_macro" }).recommended_photographic_style, "fixture_macro");
});

test("Vision: the existing single call carries the guidance table and all three values; no new call", () => {
  assert.strictEqual((detect.match(/api\.anthropic\.com/g) || []).length, 1, "still one Vision request site");
  assert.match(detect, /"standard" \| "editorial_dof" \| "fixture_macro"/);
  for (const t of ["Open-plan overview, window wall, built-in cabinetry: standard", "Living room seating arrangement, dining table and chairs, kitchen island: editorial_dof",
    "Individual pendant light, faucet and hardware, ceiling fan, chandelier, fireplace surround detail, appliance detail, decorative centerpiece: fixture_macro"]) assert.ok(detect.includes(t), t);
  assert.match(detect, /These are guidelines; the actual subject, its visibility, the composition and the spatial separation/);
  assert.match(detect, /For fixture_macro it must name the complete fixture including its visible components/);
});

test("server: the administrator gets the Macro prompt and the exact outgoing text; a subscriber gets the same prompt without the outgoing text", async () => {
  const focal = { primary: "Pendant light with brushed-metal dome shade", secondary: "kitchen" };
  const adm = await run({ user: "admin-1", ctx: { kind: "hero", heroStyle: "fixture_macro", heroFocal: focal } });
  assert.strictEqual(adm.prompt, MACRO(focal.primary));
  assert.strictEqual(adm.body.heroPrompt, adm.prompt, "the response carries exactly what was sent");
  const none = await run({ user: "admin-1", ctx: { kind: "hero", heroStyle: "fixture_macro" } });
  assert.strictEqual(none.prompt, MACRO(""));
  const std = await run({ user: "admin-1", ctx: { kind: "hero" } });
  assert.strictEqual(std.prompt, hs.STANDARD_PROMPT);
  const edt = await run({ user: "admin-1", ctx: { kind: "hero", heroStyle: "editorial_dof", heroFocal: focal } });
  assert.strictEqual(edt.prompt, hs.editorialDofPrompt(focal));
  const odd = await run({ user: "admin-1", ctx: { kind: "hero", heroStyle: "something_else" } });
  assert.strictEqual(odd.prompt, hs.STANDARD_PROMPT, "an unknown style is Standard");
  const sub = await run({ user: "someone", ctx: { kind: "hero", heroStyle: "fixture_macro", heroFocal: focal } });
  assert.strictEqual(sub.prompt, MACRO(focal.primary), "Dec 17, 2026: the subscriber gets the same calibrated prompt");
  assert.strictEqual(sub.body.heroPrompt, undefined, "only the administrator is told the prompt");
});

test("page: three styles for every subscriber, typed subject wins and a stale description is omitted", () => {
  assert.match(html, /const HERO_STYLE_KEYS = \['standard', 'editorial_dof', 'fixture_macro'\];/);
  assert.match(html, /label: 'Macro Depth of Field', desc: 'Isolate a distinctive subject, fixture or architectural detail with pronounced photographic depth of field and softly rendered surroundings\.'/);
  assert.match(html, /function heroStyleValue\(v\) \{ return HERO_STYLE_INFO\[v\] \? v : 'standard'; \}/);
  assert.match(html, /const styleName = heroStyleValue\(shot\.photoStyle\);/);
  assert.match(html, /function heroMacroFocal\(shot\) \{\s*const typed = String\(shot\.featuredSubject \|\| ''\)\.trim\(\);\s*return typed \? \{ primary: typed, secondary: '' \} : heroFocalFor\(shot\);/);
  assert.match(html, /Vision\\'s description is left out/);
  // Vision's wording is still sent only while the crop holds its subject box
  assert.match(html, /!HeroFraming\.contains\(shot\.capture, f\.vision\.subject, f\.imageW, f\.imageH\)\) return null;/);
  assert.match(html, /else if \(styleName === 'fixture_macro'\) \{ heroCtx\.heroStyle = 'fixture_macro'; const fo = heroMacroFocal\(shot\)/);
  // Generate Final never sees a style
  const a = html.indexOf("async function generateHeroShotFinal"), b = html.indexOf("\n}\n", a);
  assert.doesNotMatch(html.slice(a, b), /photoStyle|heroStyle|fixture_macro/);
});

test("page: the evaluation renders the same crop under each style and keeps every draft", () => {
  const a = html.indexOf("function heroAdminTreatments("), b = html.indexOf("\n}\n", a);
  const fn = html.slice(a, b);
  assert.match(fn, /evalAll \? \[chosen, \.\.\.HERO_STYLE_KEYS\.filter\(k => k !== chosen\)\] : \[chosen\]/);
  assert.match(fn, /\? s\.id : \+\+nextId/, "a shot that already has a draft is rendered under a new number");
  assert.match(fn, /treatmentOf: s\.treatmentOf \|\| s\.id/);
  assert.match(html, /id="hero-eval-all"/);
  assert.match(html, /heroAdminTreatments\(roomId, selectedShots, evalAll\)/);
  // each treatment is cut from the confirmed crop of the source photograph, never from a generated draft
  const g = html.indexOf("async function generateDraftCollage("), h = html.indexOf("\nasync function validateHeroDraft", g);
  const gen = html.slice(g, h);
  assert.match(gen, /batchCrops\[cropKey\] = await cropHeroCapture\(sourceClean, shot\.capture\);/);
  assert.match(gen, /const cropKey = \(shot\.treatmentOf \|\| shot\.id\) \+ ':' \+ JSON\.stringify\(shot\.capture\);/);
  assert.match(gen, /const cropBase64 = batchCrops\[cropKey\];/);
  assert.doesNotMatch(gen, /cropHeroCapture\((?!sourceClean)/);
  assert.match(gen, /identicalToFirstTreatment: shot\.expectedCropHash \? \(!!cropId && cropId\.hash === shot\.expectedCropHash\) : true/);
  assert.doesNotMatch(gen, /draftBase64\s*[,)]\s*shot\.capture/);
  // the preview's "render the other styles" button starts from the stored source photograph and the same capture box
  assert.match(html, /generateDraftCollage\(roomId, shot\.sourceClean, missing\.map\(k => \(\{ \.\.\.base, framing: \{ \.\.\.shot\.framing \}, id: \+\+nextId, photoStyle: k, treatmentOf: shot\.treatmentOf \|\| shot\.id, expectedCropHash: \(rec && rec\.sourceCrop && rec\.sourceCrop\.hash\) \|\| null \}\)\)\);/);
  // administrator redrafts are kept too
  assert.match(html, /administrator drafts are kept: this one gets its own number/);
});

test("evaluation JSON keeps every earlier field and adds the Phase 2 ones", () => {
  for (const k of ["generated:", "shot:", "source:", "detector:", "detectorImage:", "nativeCrop:", "submittedToRenderer:", "output:", "photographicStyle: styleName", "framing:"]) assert.ok(html.includes(k), k);
  for (const k of ["selectedStyle: styleName", "visionRecommendedStyle:", "primaryFocalArea: shot.primary_focal_area", "secondaryBackground: shot.secondary_background",
    "featuredSubjectTyped:", "focalDescriptionSent:", "outgoingPrompt: result.heroPrompt", "sourceCrop: { hash: cropId ? cropId.hash : null, algorithm: 'sha256'"]) assert.ok(html.includes(k), k);
  assert.match(html, /const \{ jobId, inputDim, submitted, heroPrompt \} = await startRes\.json\(\);/);
  assert.match(html, /return \{ watermarked, clean: result\.stagedBase64, inputDim, submitted, heroPrompt, jobId \};/);
  assert.match(html, /crypto\.subtle\.digest\('SHA-256', bytes\)/);
  assert.match(html, /Download all treatment records \(JSON\)/);
});

test("Refine offers all three styles with a featured-subject field and passes it back", () => {
  for (const v of ["standard", "editorial_dof", "fixture_macro"]) assert.ok(refine.includes('value="' + v + '"'), v);
  assert.match(refine, /<b>Macro Depth of Field<\/b>/);
  assert.match(refine, /Featured subject \(Macro Depth of Field\)/);
  assert.match(refine, /opts\.onConfirm\(box, style, subject\)/);
  assert.match(refine, /opts\.styleChoice\.recommended === true \? 'editorial_dof' : opts\.styleChoice\.recommended/);
});

test("nothing outside the Phase 2 scope changed", () => {
  const diff = execSync("git diff --name-only main...HEAD; git diff --name-only; git ls-files --others --exclude-standard", { cwd: path.join(__dirname, ".."), encoding: "utf8" }).split("\n").filter(Boolean);
  for (const f of ["hero-framing.js", "hero-detector-input.js", "netlify/functions/stage-openai-background.js", "netlify/functions/check-openai.js"]) assert.ok(!diff.includes(f), f + " not changed");
  // Dec 17, 2026: netlify.toml now carries the reviewed hero-reconcile schedule (checked in hero-reconcile.test.js); the subscriber release adds files on purpose; the scope guard keeps only the protected files above.
  const framing = require("../hero-framing");
  assert.deepStrictEqual(framing.VERSION.containment, { subject: 0.8, captureInside: 0.7, captureIou: 0.4 });
});

test("behavior: treatments keep earlier drafts and share one source; a stale or typed subject follows the rule", () => {
  const vm = require("vm");
  const grab = (start, end) => { const a = html.indexOf(start); return html.slice(a, html.indexOf(end, a)); };
  const code = [grab("const HERO_STYLE_KEYS", "async function heroSha256"), grab("function heroFocalFor(shot)", "function heroImageSize"), grab("function heroAdminTreatments(", "\n}\n") + "\n}\n"].join("\n");
  const room = { id: "r1", heroDetailShots: { 1: { draftBase64: "x" }, 2: { status: "draft_processing" } } };
  const ctx = { HeroFraming: require("../hero-framing"), _heroAdminFlagValue: true, SESSION: { rooms: [room] }, Math, Object, String };
  vm.createContext(ctx);
  vm.runInContext(code + ";globalThis.api={heroMacroFocal,heroMacroNote,heroAdminTreatments};", ctx);
  const A = ctx.api;
  const label = (o) => o.map(s => `${s.id}:${s.photoStyle}:${s.treatmentOf}`).join(" ");
  const shots = [{ id: 1, photoStyle: "fixture_macro", framing: {} }, { id: 2, photoStyle: "standard", framing: {} }, { id: 3, framing: {} }];
  assert.strictEqual(label(A.heroAdminTreatments("r1", shots, true)), "4:fixture_macro:1 5:standard:1 6:editorial_dof:1 2:standard:2 7:editorial_dof:2 8:fixture_macro:2 3:standard:3 9:editorial_dof:3 10:fixture_macro:3");
  assert.strictEqual(label(A.heroAdminTreatments("r1", shots, false)), "4:fixture_macro:1 2:standard:2 3:standard:3");
  const fr = { imageW: 3000, imageH: 2000, vision: { subject: { x: 0.5, y: 0.0, w: 0.3, h: 0.3 } } };
  const inside = { capture: { x: 0.4, y: 0, w: 0.5, h: 0.5 }, framing: fr, primary_focal_area: "Ceiling fan with blades" };
  const moved = { capture: { x: 0, y: 0.6, w: 0.4, h: 0.3 }, framing: fr, primary_focal_area: "Ceiling fan with blades" };
  assert.strictEqual(A.heroMacroFocal(inside).primary, "Ceiling fan with blades");
  assert.strictEqual(A.heroMacroFocal(moved), null, "a description that no longer fits the crop is not sent");
  assert.match(A.heroMacroNote({ ...moved, photoStyle: "fixture_macro" }), /no longer matches/);
  assert.strictEqual(A.heroMacroFocal({ ...moved, featuredSubject: "Pendant fixture" }).primary, "Pendant fixture");
});

test("Macro Depth of Field rename is display-only: stable fixture_macro id, no old label left in the UI, historical keys kept", () => {
  assert.doesNotMatch(html, /Hero Fixture Macro['<(]|Featured subject \(Hero Fixture Macro\)|future Fixture Macro/);
  assert.doesNotMatch(refine, /Hero Fixture Macro/);
  assert.match(html, /Featured subject \(Macro Depth of Field\)/);
  assert.match(refine, /value="fixture_macro"/);
  assert.match(html, /const HERO_STYLE_KEYS = \['standard', 'editorial_dof', 'fixture_macro'\];/);
  // stored drafts and exports keep their keys
  for (const k of ["selectedStyle", "visionRecommendedStyle", "primaryFocalArea", "secondaryBackground", "outgoingPrompt", "sourceCrop"]) assert.ok(html.includes(k), k);
  assert.deepStrictEqual(hs.STYLES, ["standard", "editorial_dof", "fixture_macro"]);
});

test("all three treatments of a crop are cut once, so their source crop hashes are identical", () => {
  assert.match(html, /batchCrops/);
  assert.match(html, /\(shot\.treatmentOf \|\| shot\.id\) \+ ':' \+ JSON\.stringify\(/);
  assert.match(html, /identicalToFirstTreatment/);
});

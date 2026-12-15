// Dec 15, 2026: camera-ready photos go straight to Presets, no Smart Correct.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const grab = (name) => { const a = html.indexOf("function " + name); return html.slice(a, html.indexOf("\n}\n", a)); };

test("a room can be built from the uploaded photo when Smart Correct never ran", () => {
  const f = grab("getOrCreateCorrectedOnlyRoom");
  assert.match(f, /correctedBase64: orig\.base64/);
  assert.match(f, /if \(!roomOpt\) return null;/);
  assert.match(f, /roomName: \(roomOpt && roomOpt\.label\) \|\| orig\.name/);
  assert.match(f, /decor8Type: roomOpt \? roomOpt\.decor8Type : null/);
});

test("Use As-Is never touches Smart Correct or its charge", () => {
  for (const n of ["openUseAsIsPicker", "launchUseAsIs"]) {
    const f = grab(n);
    assert.doesNotMatch(f, /runSmartCorrectBatch|commitSmartCorrectCharge|quoteSmartCorrectCharge|smart-correct-batch/);
  }
});

test("the upload page offers the button and the launch pulls photos out of staging", () => {
  assert.match(html, /onclick="openUseAsIsPicker\(\)"/);
  const f = grab("launchUseAsIs");
  assert.match(f, /excludedFromStaging = true/);
  assert.doesNotMatch(f, /openLightboxRefine/); // lands on the Room Queue, not inside Presets
  assert.match(f, /Label each selected photo with its room first/);
});

test("Smart Correct launch still needs a finished result", () => {
  assert.match(grab("launchSmartCorrectPresetSelection"), /getOrCreateCorrectedOnlyRoom\(imageId\)/);
});

test("Camera Ready cards: badge, no staging revision, next-step buttons, no empty Final", () => {
  assert.match(html, /label: 'Camera Ready'/);
  assert.match(html, /label: 'Digitally Enhanced'/);
  assert.match(html, /openCameraReadyPresets\('\$\{room\.id\}','interior'\)/);
  assert.match(html, /openCameraReadyPresets\('\$\{room\.id\}','exterior'\)/);
  assert.match(html, /const iterHtml=room\.correctedOnly\?nextStepHtml/);
  assert.match(html, /!\(room\.correctedOnly&&!room\.presetCleanBase64&&!room\.finalBase64\)/);
  assert.match(html, /_lbRefineTab = room\.correctedOnly \? 'presets'/);
});

test("a crop the person refined wins over the AI description of the original box", () => {
  assert.match(html, /const userAdjusted = !!\(shot\.framing\?\.userCapture \|\| shot\.framing\?\.userConfirmed\);/);
  assert.match(html, /The person chose this exact crop\. Render exactly/);
  assert.match(html, /Do not zoom in, re-frame, crop tighter/);
});

test("an expired sign-in is caught while the person works, and a draft batch will not run without one", () => {
  assert.match(html, /function sessionWatchTick/);
  assert.match(html, /session-expired-banner/);
  assert.match(html, /startSessionWatch\(\);/);
  const f = grab("generateDraftCollage");
  assert.match(f, /if \(!_sbUser\?\.id\) \{\s*showSessionBanner\(\);/);
});

test("Use this framing always means render exactly this crop", () => {
  assert.match(html, /shot\.framing\.userConfirmed = true;/);
  assert.match(html, /shot\.framing\?\.userCapture \|\| shot\.framing\?\.userConfirmed/);
});

test("admin-only minimal Hero prompt: short header, long header stays the default", () => {
  const bg = fs.readFileSync(path.join(__dirname, "../netlify/functions/hero-openai-background.js"), "utf8");
  const so = fs.readFileSync(path.join(__dirname, "../netlify/functions/stage-openai.js"), "utf8");
  assert.match(bg, /HERO_MINIMAL_MARKER/);
  assert.match(bg, /Duplicate this photograph exactly/);
  assert.match(bg, /: HERO_HEADER \+ prompt/);
  assert.match(so, /ctx\.heroPrompt === "minimal" && isPlatformAdmin\(userId\)/);
  assert.match(so, /\(heroMinimal \? "\[\[HERO_MINIMAL\]\]" : ""\)/);
  assert.match(html, /get\('heroPrompt'\) === 'minimal'/);
});

test("Selector button and dialog read Preview & Refine Composition", () => {
  assert.match(html, /hero-refine-btn[^>]*>Preview &amp; Refine Composition<\/button>/);
  const hr = fs.readFileSync(path.join(__dirname, "../hero-refine.js"), "utf8");
  assert.match(hr, /hr-head">Preview &amp; Refine Composition</);
});

test("detector pixel boxes: admin-only, converted to fractions, fractions left alone", () => {
  const d = require("../netlify/functions/detect-hero-shots");
  const out = d._pixelsToFractions([
    { subject_bbox: { x1: 200, y1: 100, x2: 600, y2: 400 }, context_bbox: { x1: 100, y1: 50, x2: 700, y2: 500 }, focal_point: { x: 400, y: 250 } },
    { subject_bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.3 }, focal_point: { x: 0.5, y: 0.5 } },
  ], 800, 500);
  assert.deepStrictEqual(out[0].subject_bbox, { x: 0.25, y: 0.2, w: 0.5, h: 0.6 });
  assert.deepStrictEqual(out[0].focal_point, { x: 0.5, y: 0.5 });
  assert.deepStrictEqual(out[1].subject_bbox, { x: 0.1, y: 0.2, w: 0.3, h: 0.3 });
  const src = fs.readFileSync(path.join(__dirname, "../netlify/functions/detect-hero-shots.js"), "utf8");
  assert.match(src, /pixelBoxes && await callerIsAdmin\(event\)/);
  assert.match(html, /get\('heroDetect'\) === 'pixels'/);
});

test("Use As-Is picker: separate Interior and Exterior drop-downs, Open Plan label, either one counts", () => {
  assert.match(html, /class="uai-room"[^>]*>\$\{interiorOptionsHtml\}/);
  assert.match(html, /class="uai-ext"[^>]*>\$\{exteriorOptionsHtml\}/);
  assert.match(html, /Open Plan \(Kitchen \/ Dining \/ Living\) \|\| greatroom/);
  assert.match(html, /\.uai-room\[data-id="\$\{id\}"\]`\)\?\.value \|\| document\.querySelector\(`#use-as-is-modal \.uai-ext/);
});

test("?heroDebug=1 shows the exact crop sent to the model", () => {
  assert.match(html, /sentCropBase64: cropBase64/);
  assert.match(html, /get\('heroDebug'\) === '1'/);
});

test("admin-only Hero render-quality comparison (?heroQuality=)", () => {
  const so = fs.readFileSync(path.join(__dirname, "../netlify/functions/stage-openai.js"), "utf8");
  assert.match(so, /ctx\.heroQuality === "medium" \|\| ctx\.heroQuality === "high"\) && isPlatformAdmin\(userId\)\) \? ctx\.heroQuality : QUALITY/);
  assert.match(html, /heroCtx\.heroQuality = askedQuality/);
});

// Hero Shots must work from the clean working image, never an SSP-branded or watermarked asset. Behaviour (with the resolved source reported
// for each scenario) is proven in the browser run rel2_source.py; these guards stop the fallback from coming back.
"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const idx = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const body = (name) => { const a = idx.indexOf(name); assert.ok(a > -1, name); return idx.slice(a, a + 6000); };
test("one resolver orders preset > staged clean > decluttered clean > original upload, and never returns a branded asset", () => {
  const fn = idx.slice(idx.indexOf("function resolveHeroSource"), idx.indexOf("const HERO_SOURCE_RECOVERY"));
  assert.ok(fn.indexOf("presetCleanBase64") < fn.indexOf("stagedCleanBase64") && fn.indexOf("stagedCleanBase64") < fn.indexOf("declutteredCleanBase64") && fn.indexOf("declutteredCleanBase64") < fn.indexOf("orig.base64"));
  assert.ok(!/\.stagedBase64|finalBase64|heroDetailShots/.test(fn.replace(/\/\/.*$/gm, "")), "no branded field is read");
});
test("the Hero Shots entry, preset and final paths no longer fall back to room.stagedBase64", () => {
  const hero = body("async function _openHeroShotMapModalInner").slice(0, 1200);
  assert.match(hero, /resolveHeroSource\(room\)/); assert.ok(!/room\.stagedBase64/.test(hero));
  const fin = body("async function generateFinal(roomId,enhId)");
  assert.match(fin, /resolveHeroSource\(room\)\.base64/); assert.ok(!/room\.stagedBase64\)/.test(fin.slice(0, 2500)), "final upscale source");
  assert.match(idx, /HERO_SOURCE_RECOVERY = 'The clean working photo for this room is not available/);
});
test("generating or downloading a final never writes the clean working source", () => {
  const start = idx.indexOf("async function generateFinal(roomId,enhId)"), end = idx.indexOf("function resetFinal(roomId,enhId)");
  const fin = idx.slice(start, end);
  assert.ok(!/room\.(stagedBase64|stagedCleanBase64|presetCleanBase64|declutteredCleanBase64)\s*=[^=]/.test(fin), "generateFinal");
  const hero = idx.slice(idx.indexOf("async function generateHeroShotFinal"), idx.indexOf("async function generateHeroShotFinal") + 9000);
  assert.ok(!/room\.(stagedBase64|stagedCleanBase64|presetCleanBase64)\s*=[^=]/.test(hero), "generateHeroShotFinal");
});
test("detection, composition, rendering and the quality check all read the one resolved source", () => {
  const open = body("async function _openHeroShotMapModalInner");
  assert.ok((open.match(/sourceClean/g) || []).length >= 8 && !/room\.presetCleanBase64 \|\|/.test(open));
  assert.match(idx, /room\.heroDetailShots\[s\.id\] = \{ \.\.\.shot, sourceClean,/);
  assert.match(idx, /batchCrops\[cropKey\] = await cropHeroCapture\(sourceClean, shot\.capture\)/);
});
test("an uploaded SSP final keeps its embedded disclosure; a clean copy is only offered on an exact match and only once per room", () => {
  const f = idx.slice(idx.indexOf("async function offerVerifiedCleanForUpload"), idx.indexOf("function heroSourceInfo"));
  assert.match(f, /cleanMatchChecked/); assert.match(f, /action: 'match'/); assert.match(f, /window\.confirm/); assert.match(f, /inheritedDisclosure/);
  assert.ok(!/detect-hero-shots|validate-hero-shot|stage-openai|remove|inpaint/i.test(f), "no AI or watermark-removal call");
});

// Hero Shots must work from the clean working image, never an SSP-branded or watermarked asset. Behaviour (with the resolved source reported
// for each scenario) is proven in the browser run rel2_source.py; these guards stop the fallback from coming back.
"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const idx = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const body = (name) => { const a = idx.indexOf(name); assert.ok(a > -1, name); return idx.slice(a, a + 6000); };
test("the resolver follows the workflow table: preset > Camera Ready original > clean staged; an active preset with no clean draft STOPS", () => {
  const fn = idx.slice(idx.indexOf("function resolveHeroSource"), idx.indexOf("const HERO_SOURCE_RECOVERY")).replace(/\/\/.*$/gm, "");
  assert.ok(fn.indexOf("presetCleanBase64") < fn.indexOf("preset_missing") && fn.indexOf("preset_missing") < fn.indexOf("correctedOnly") && fn.indexOf("correctedOnly") < fn.indexOf("resolveCleanDraft"));
  assert.match(fn, /original_upload/); assert.match(fn, /return \{ base64: null, tier: null, reason: 'preset_missing' \}/);
  assert.ok(!/\.stagedBase64|finalBase64|heroDetailShots/.test(fn), "no branded field is read");
  const cd = idx.slice(idx.indexOf("function resolveCleanDraft"), idx.indexOf("function resolveHeroSource")).replace(/\/\/.*$/gm, "");
  assert.ok(!/\.stagedBase64|finalBase64|heroDetailShots/.test(cd));
});
test("the Hero Shots entry, preset and final paths no longer fall back to room.stagedBase64", () => {
  const hero = body("async function _openHeroShotMapModalInner").slice(0, 1200);
  assert.match(hero, /resolveHeroSource\(room\)/); assert.ok(!/room\.stagedBase64/.test(hero));
  const fin = body("async function generateFinal(roomId,enhId)");
  assert.match(fin, /resolveCleanDraft\(room\)\.base64/); assert.ok(!/room\.stagedBase64\)/.test(fin.slice(0, 2500)), "final upscale source");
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
test("historical image matching is gone: no clean-copy offer, lookup or fingerprint search", () => {
  assert.ok(!/offerVerifiedCleanForUpload|inheritedDisclosure|clean-match|cleanMatch/.test(idx));
  assert.ok(!fs.existsSync(path.join(__dirname, "..", "netlify", "functions", "lib", "clean-match.js")));
  const up = fs.readFileSync(path.join(__dirname, "..", "netlify", "functions", "upload-clean-copy.js"), "utf8");
  assert.ok(!/action === .match.|GetObjectCommand|clean-match/.test(up));
});

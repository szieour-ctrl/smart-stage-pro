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
  assert.match(f, /if \(!kind\) return null;/);
  assert.match(f, /decor8Type: kind === 'exterior' \? 'back_patio' : null/);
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
  assert.match(f, /openLightboxRefine\(firstRoomId, 'presets'\)/);
});

test("Smart Correct launch still needs a finished result", () => {
  assert.match(grab("launchSmartCorrectPresetSelection"), /getOrCreateCorrectedOnlyRoom\(imageId\)/);
});

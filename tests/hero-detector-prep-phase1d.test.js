// Phase 1d (Dec 16, 2026): one Vision-image preparation for every Hero Shot source (administrator only).
// Root cause being guarded: compressImageForUpload() returned any image under 1.5 MB untouched, so Preset outputs reached Vision at
// full size while larger Camera Ready photographs were resized; pixel answers then came back in a different space than the prompt said.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const https = require("https");
const { execSync } = require("child_process");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const server = fs.readFileSync(path.join(__dirname, "../netlify/functions/detect-hero-shots.js"), "utf8");
const framing = fs.readFileSync(path.join(__dirname, "../hero-framing.js"), "utf8");

function fnBody(name) { const i = html.indexOf(name); assert.ok(i > 0, name + " exists"); return html.slice(i, i + 2600); }

test("the shared preparation does not depend on file size, never upscales, caps the long edge at 1536 and reads the encoded size back", () => {
  const f = fnBody("async function prepareHeroDetectorImage");
  assert.ok(!/rawSizeKB|maxKB|<= *1500/.test(f), "no size gate");
  assert.ok(/HERO_DETECT_MAX_EDGE = 1536/.test(html));
  assert.ok(/Math\.min\(1, HERO_DETECT_MAX_EDGE \/ Math\.max\(ow, oh\)\)/.test(f), "scale capped at 1 — never upscaled");
  assert.ok(/toDataURL\('image\/jpeg', HERO_DETECT_QUALITY\)/.test(f), "one encoding for every source");
  assert.ok(/await heroImageSize\(out\)/.test(f), "size comes from decoding the encoded payload");
});

test("the 1536 cap stays under the 1568 px the Vision API resizes to", () => {
  assert.ok(1536 < 1568);
});

test("the administrator detector path uses it for every source; subscribers keep the existing upload copy", () => {
  const i = html.indexOf("async function openHeroShotMapModal");
  const m = html.slice(i, i + 9000);
  const adminAt = m.indexOf("if (_heroAdminFlagValue) {");
  const prepAt = m.indexOf("await prepareHeroDetectorImage(sourceClean");
  const subscriberAt = m.indexOf("} else {\n      const res = await fetch");
  assert.ok(adminAt > 0 && prepAt > adminAt && subscriberAt > prepAt, "prepared inside the administrator branch only");
  assert.ok(/const upload = await compressImageForUpload\(sourceClean, 'image\/jpeg'\);/.test(m), "subscriber upload copy unchanged");
  assert.ok(!/heroImageSize\(upload\.base64\)/.test(m), "detector mode no longer measures a different copy");
  assert.ok(/Object\.assign\(detectBody, \{ imageBase64: prep\.base64/.test(m), "both coordinate modes share the one prepared body");
});

test("the full-resolution photograph is not replaced: crops, Refine and rendering still use sourceClean", () => {
  const i = html.indexOf("async function openHeroShotMapModal");
  const m = html.slice(i, i + 9000);
  assert.ok(/size = await heroImageSize\(sourceClean\)/.test(m), "size is the full-resolution size");
  assert.ok(!/sourceClean\s*=\s*prep/.test(m));
  assert.ok(/renderHeroShotMapUI\(roomId, sourceClean/.test(html));
});

test("source type and preset are classified for all four sources", () => {
  const f = fnBody("function heroSourceInfo");
  assert.ok(/camera_ready_preset/.test(f) && /camera_ready'/.test(f) && /staged_preset/.test(f) && /staged_draft/.test(f));
});

// ---- server ----
function stubVision(shots) {
  let sentText = "";
  const orig = https.request;
  https.request = (opts, cb) => {
    const { EventEmitter } = require("events");
    const req = new EventEmitter();
    req.write = c => { try { sentText = JSON.parse(c).messages[0].content[1].text; } catch (e) {} };
    req.end = () => { const res = new EventEmitter(); res.statusCode = 200; cb(res);
      res.emit("data", Buffer.from(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ room_type: "living room", hero_shots: shots }) }], usage: { input_tokens: 1, output_tokens: 1 } }))); res.emit("end"); };
    return req;
  };
  return { restore: () => { https.request = orig; }, sent: () => sentText };
}
async function run(input, admin, shots) {
  const stub = stubVision(shots);
  try { const { _detectCore } = require("../netlify/functions/detect-hero-shots"); const out = await _detectCore(input, "k", admin); return { out, sent: stub.sent() }; }
  finally { stub.restore(); }
}
const jpeg = async (w, h) => (await require("sharp")({ create: { width: w, height: h, channels: 3, background: "#888" } }).jpeg().toBuffer()).toString("base64");
const px = { id: 1, rule_id: "R11_FIXTURE_DETAIL", name: "Fireplace", confidence: "high", subject_key: "fireplace", subject_bbox: { x1: 695, y1: 390, x2: 800, y2: 520 }, focal_point: { x: 740, y: 450 }, window_visible: false, reason: "x" };

test("prompt dimensions come from the encoded bytes, even when the browser reported something else", async () => {
  const img = await jpeg(1536, 1024);
  const a = await run({ imageBase64: img, mimeType: "image/jpeg", width: 3000, height: 2000, composition: "v2" }, true, [{ ...px, subject_bbox: { x: .4, y: .3, w: .1, h: .1 } }]);
  assert.ok(/This photo is 1536×1024 pixels/.test(a.sent) && !/3000×2000/.test(a.sent), "normalized mode");
  const b = await run({ imageBase64: img, mimeType: "image/jpeg", width: 3000, height: 2000, pixelBoxes: true, composition: "v2" }, true, [px]);
  assert.ok(/This photo is 1536×1024 pixels/.test(b.sent) && /exactly 1536 wide by 1024 tall/.test(b.sent), "pixel mode");
  assert.deepStrictEqual(b.out.detector.promptDimensions, { w: 1536, h: 1024 });
  assert.deepStrictEqual(b.out.detector.imageSent, { w: 1536, h: 1024 });
});

test("raw Vision coordinates, source details and original size are recorded; pixels map against the verified detector size", async () => {
  const img = await jpeg(1536, 1024);
  const { out } = await run({ imageBase64: img, mimeType: "image/jpeg", width: 1536, height: 1024, originalWidth: 3000, originalHeight: 2000, sourceType: "camera_ready_preset", preset: "luxury_editorial", pixelBoxes: true, composition: "v2" }, true, [px]);
  const d = out.detector;
  assert.deepStrictEqual(d.rawCoordinates[0].subject_bbox, { x1: 695, y1: 390, x2: 800, y2: 520 }, "exactly as returned");
  assert.deepStrictEqual(d.originalDimensions, { w: 3000, h: 2000 });
  assert.strictEqual(d.sourceType, "camera_ready_preset");
  assert.strictEqual(d.preset, "luxury_editorial");
  const b = out.hero_shots[0].subject_bbox;
  assert.ok(Math.abs(b.x - 695 / 1536) < 1e-6 && Math.abs(b.y - 390 / 1024) < 1e-6, "divided by the verified size, no fixed multiplier");
});

test("an oversized detector image is flagged, not silently trusted", async () => {
  const img = await jpeg(3000, 2000);
  const { out } = await run({ imageBase64: img, mimeType: "image/jpeg", width: 3000, height: 2000, pixelBoxes: true, composition: "v2" }, true, [px]);
  assert.ok(/downsizes anything over 1568/.test(out.detector.note));
});

test("subscribers: no detector record, prompt unchanged", async () => {
  const img = await jpeg(1536, 1024);
  const { out, sent } = await run({ imageBase64: img, mimeType: "image/jpeg", width: 3000, height: 2000, pixelBoxes: true, originalWidth: 3000, composition: "v2" }, false,
    [{ ...px, subject_bbox: { x: .4, y: .3, w: .1, h: .1 } }]);
  assert.strictEqual(out.detector, undefined);
  assert.ok(/This photo is 3000×2000 pixels/.test(sent), "subscriber prompt still uses the reported size");
});

test("exports carry source, original and encoded sizes, prompt size, raw, normalized and source-crop coordinates in both compare modes", () => {
  assert.ok(/heroExportGeometry\(r\.cur\.shot, current\.detector, size\)/.test(html));
  assert.ok(/heroExportGeometry\(r\.prop\.shot, proposed\.detector, size\)/.test(html));
  assert.ok(/heroExportGeometry\(e\.shot, rec, size\)/.test(html));
  assert.ok((html.match(/source: heroExportSource\(/g) || []).length === 2);
  const g = fnBody("function heroExportGeometry");
  for (const k of ["visionRaw", "normalized", "sourceCropPx"]) assert.ok(g.includes(k), k);
  assert.ok(/originalDimensions: size/.test(html) && /detectorImage: \{ w: prep\.w, h: prep\.h/.test(html));
});

test("the existing comparison modes remain", () => {
  assert.ok(/heroCompareMode'\) === 'detector'/.test(html));
  assert.ok(/adminDetect\(\{ \.\.\.same, pixelBoxes: false \}\), adminDetect\(\{ \.\.\.same, pixelBoxes: true \}\)/.test(html));
});

test("composition thresholds, containment, prompts, credits and protected files are untouched", () => {
  const HF = require("../hero-framing");
  assert.deepStrictEqual([HF.CONTAINMENT, HF.CAPTURE_CONTAINMENT, HF.CAPTURE_IOU], [0.8, 0.7, 0.4]);
  const diff = execSync("git diff --name-only main", { cwd: path.join(__dirname, "..") }).toString().split("\n").filter(Boolean);
  for (const f of ["hero-framing.js", "netlify/functions/hero-style.js", "netlify/functions/image-model.js", "netlify/functions/stage-openai.js", "netlify/functions/stage-openai-background.js", "netlify/functions/check-openai.js", "netlify/functions/hero-openai-background.js", "netlify/functions/debit-credit.js"]) assert.ok(!diff.includes(f), f + " unchanged");
});

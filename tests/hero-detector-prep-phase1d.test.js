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
  assert.ok(/HeroDetectorInput\.fit\(ow, oh\)/.test(f), "size comes from the model's limits");
  assert.ok(/<script src="\/hero-detector-input\.js">/.test(html));
  assert.ok(/toDataURL\('image\/jpeg', HERO_DETECT_QUALITY\)/.test(f), "one encoding for every source");
  assert.ok(/await heroImageSize\(out\)/.test(f), "size comes from decoding the encoded payload");
});

const D = require("../hero-detector-input");
test("the detection model is claude-sonnet-4-6, unchanged, and it is the standard tier", () => {
  assert.strictEqual(D.MODEL, "claude-sonnet-4-6");
  assert.ok(/model: HeroDetectorInput\.MODEL/.test(server) && !/model: "claude/.test(server));
  assert.strictEqual(D.tierFor(D.MODEL).name, "standard");
  assert.strictEqual(D.tierFor("claude-opus-4-7").name, "high-resolution");
  assert.strictEqual(D.tierFor("claude-sonnet-5-5").name, "high-resolution");
  assert.strictEqual(D.tierFor("claude-haiku-4-5-20251001").name, "standard");
});
test("visual tokens: 1536x1024 is 2,035 (over the 1,568 budget); 1344x896 is 1,536", () => {
  assert.strictEqual(D.visualTokens(1536, 1024), 2035);
  assert.strictEqual(D.visualTokens(1344, 896), 1536);
  assert.strictEqual(D.withinLimits(1536, 1024, D.TIERS.standard), false);
});
test("fit(): both limits met for every aspect ratio, ratio kept, never upscaled", () => {
  const sizes = [[3000,2000],[3000,2003],[4000,3000],[3000,3000],[2000,3000],[3024,4032],[6000,1500],[1500,6000],[5000,5000],[1200,800],[640,480],[1568,1568],[8000,2000]];
  for (const [ow, oh] of sizes) {
    const { w, h } = D.fit(ow, oh);
    assert.ok(D.withinLimits(w, h, D.TIERS.standard), ow + "x" + oh + " -> " + w + "x" + h + " must be inside both limits");
    assert.ok(w <= ow && h <= oh, "never upscaled");
    assert.ok(Math.abs(w / h - ow / oh) / (ow / oh) < 0.03, "aspect ratio kept (" + ow + "x" + oh + ")");
  }
  assert.deepStrictEqual(D.fit(3000, 2000), { w: 1344, h: 896 });
  assert.deepStrictEqual(D.fit(1200, 800), { w: 1200, h: 800 }, "already inside both limits: unchanged");
  assert.deepStrictEqual(D.fit(3000, 2000, "claude-opus-4-7"), { w: 1536, h: 1024 }, "high-resolution tier keeps the 1536 cap");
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

test("the resolution record: model, tier, limits, visual tokens; an over-limit image is flagged, not silently trusted", async () => {
  const ok = await run({ imageBase64: await jpeg(1344, 896), mimeType: "image/jpeg", width: 1344, height: 896, composition: "v2" }, true, [{ ...px, subject_bbox: { x: .4, y: .3, w: .1, h: .1 } }]);
  const r = ok.out.detector.resolution;
  assert.strictEqual(r.model, "claude-sonnet-4-6");
  assert.strictEqual(r.tier, "standard");
  assert.strictEqual(r.maxLongEdge, 1568); assert.strictEqual(r.maxVisualTokens, 1568);
  assert.strictEqual(r.visualTokens, 1536); assert.strictEqual(r.withinLimits, true);
  assert.strictEqual(r.oversizedImage, "default (silent resize)");
  // 1536x1024 passes a long-edge check but is 2,035 tokens
  const big = await run({ imageBase64: await jpeg(1536, 1024), mimeType: "image/jpeg", width: 1536, height: 1024, pixelBoxes: true, composition: "v2" }, true, [px]);
  assert.strictEqual(big.out.detector.resolution.visualTokens, 2035);
  assert.strictEqual(big.out.detector.resolution.wouldBeResizedByApi, true);
  assert.ok(/exceeds the Vision size limits/.test(big.out.detector.note));
  const img = await jpeg(3000, 2000);
  const { out } = await run({ imageBase64: img, mimeType: "image/jpeg", width: 3000, height: 2000, pixelBoxes: true, composition: "v2" }, true, [px]);
  assert.ok(/exceeds the Vision size limits/.test(out.detector.note));
});

test("oversized_image: 'error' is opt-in for the administrator only (?heroStrictImage=1), sent on the image block, never to subscribers", async () => {
  const bodies = [];
  const orig = https.request;
  const { EventEmitter } = require("events");
  https.request = (o, cb) => { const req = new EventEmitter(); req.write = c => bodies.push(JSON.parse(c)); req.end = () => { const res = new EventEmitter(); res.statusCode = 200; cb(res); res.emit("data", Buffer.from(JSON.stringify({ model: "claude-sonnet-4-6", content: [{ type: "text", text: JSON.stringify({ room_type: "x", hero_shots: [] }) }] }))); res.emit("end"); }; return req; };
  try {
    const { _detectCore } = require("../netlify/functions/detect-hero-shots");
    const img = await jpeg(1344, 896);
    await _detectCore({ imageBase64: img, mimeType: "image/jpeg", width: 1344, height: 896, composition: "v2", strictImage: true }, "k", true);
    await _detectCore({ imageBase64: img, mimeType: "image/jpeg", width: 1344, height: 896, composition: "v2" }, "k", true);
    await _detectCore({ imageBase64: img, mimeType: "image/jpeg", width: 1344, height: 896, strictImage: true }, "k", false);
  } finally { https.request = orig; }
  const blk = i => bodies[i].messages[0].content[0];
  assert.strictEqual(blk(0).oversized_image, "error");
  assert.strictEqual(blk(1).oversized_image, undefined, "off by default");
  assert.strictEqual(blk(2).oversized_image, undefined, "subscribers never");
  assert.ok(bodies.every(b => b.model === "claude-sonnet-4-6"), "model unchanged");
  assert.ok(/strictImage: qs\.get\('heroStrictImage'\) === '1'/.test(html));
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

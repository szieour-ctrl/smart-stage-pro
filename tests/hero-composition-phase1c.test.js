// Phase 1c (Dec 16, 2026): comparison row matching, subject containment, diagnostic flags, detector-mode record.
// Administrator-only composition experiment. Nothing here changes a prompt, a credit, a subscriber path or a threshold.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const https = require("https");
const { execSync } = require("child_process");
const HF = require("../hero-framing");
const W = 3000, H = 2000;
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const framing = fs.readFileSync(path.join(__dirname, "../hero-framing.js"), "utf8");

// ---------- 1. row matching ----------
const item = (key, rule, box, frame) => ({ subject_key: key, rule_id: rule, subject_bbox: box, frame: frame || box });

test("rows pair by subject identity and overlap; the same rule alone does not pair unrelated subjects", () => {
  const fan = { x: 0.60, y: 0.05, w: 0.12, h: 0.12 }, fanOff = { x: 0.62, y: 0.06, w: 0.12, h: 0.12 };
  const fire = { x: 0.05, y: 0.30, w: 0.20, h: 0.40 }, fireP = { x: 0.06, y: 0.31, w: 0.19, h: 0.38 };
  const cur = [item("fireplace", "R11_FIXTURE_DETAIL", fire), item("ceiling-fan", "R11_FIXTURE_DETAIL", fan)];
  // proposed lists the fan first: pairing must still go fireplace-fireplace, fan-fan (both are R11)
  const prop = [item("ceiling-fan", "R11_FIXTURE_DETAIL", fanOff), item("fireplace", "R11_FIXTURE_DETAIL", fireP)];
  const m = HF.matchSubjects(cur, prop);
  assert.deepStrictEqual(m.pairs.map(p => [p.ci, p.pi]).sort(), [[0, 1], [1, 0]]);
  assert.strictEqual(m.onlyCur.length + m.onlyProp.length, 0);
});

test("a subject with no counterpart gets its own row, even when another shot shares its rule", () => {
  const cur = [item("ceiling-fan", "R11_FIXTURE_DETAIL", { x: 0.1, y: 0.05, w: 0.1, h: 0.1 })];
  const prop = [item("fireplace", "R11_FIXTURE_DETAIL", { x: 0.7, y: 0.5, w: 0.2, h: 0.3 })];
  const m = HF.matchSubjects(cur, prop);
  assert.strictEqual(m.pairs.length, 0);
  assert.deepStrictEqual(m.onlyCur, [0]);
  assert.deepStrictEqual(m.onlyProp, [0]);
});

test("the same subject with an offset box still pairs when the frames overlap; rule is only a fallback", () => {
  const a = item("ceiling-fan", "R11_FIXTURE_DETAIL", { x: 0.6, y: 0.05, w: 0.1, h: 0.1 }, { x: 0.5, y: 0.0, w: 0.3, h: 0.2 });
  const b = item("ceiling-fan", "R11_FIXTURE_DETAIL", { x: 0.72, y: 0.05, w: 0.1, h: 0.1 }, { x: 0.55, y: 0.0, w: 0.3, h: 0.2 });
  assert.strictEqual(HF.matchSubjects([a], [b]).pairs[0].basis, "same subject, partly overlapping");
  const r1 = item("lamp", "R11_FIXTURE_DETAIL", { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, { x: 0.05, y: 0.05, w: 0.3, h: 0.2 });
  const r2 = item("pendant", "R11_FIXTURE_DETAIL", { x: 0.3, y: 0.1, w: 0.1, h: 0.1 }, { x: 0.1, y: 0.05, w: 0.3, h: 0.2 });
  assert.strictEqual(HF.matchSubjects([r1], [r2]).pairs[0].basis, "same rule, partly overlapping");
});

test("the compare sheet uses matchSubjects and records how each row was matched", () => {
  assert.ok(/HeroFraming\.matchSubjects\(/.test(html));
  assert.ok(/matchedBy: r\.matchedBy/.test(html));
  assert.ok(!/return !!a\.rule_id && a\.rule_id === b\.rule_id/.test(html), "the old rule-first matcher is gone");
});

// ---------- 2. containment ----------
const shot = (id, name, rule, subject, extra) => ({ id, name, rule_id: rule, subject_key: name.toLowerCase().replace(/\W+/g, "-"), subject_bbox: subject, confidence: "high", ...extra });

test("a built-in wall that largely contains the fireplace is the same composition: the weaker is demoted to Available, not excluded", () => {
  const fireplace = shot(2, "Built-in Fireplace", "R11_FIXTURE_DETAIL", { x: 0.07, y: 0.22, w: 0.17, h: 0.36 }, { subject_fill: 0.8 });
  const cabinetry = shot(3, "Rich Wood Built-In Cabinetry", "R10_MATERIAL_FINISH_DETAIL", { x: 0.04, y: 0.16, w: 0.23, h: 0.46 }, { subject_fill: 0.5 });
  const plan = HF.planComposition([fireplace, cabinetry], 4096, 2731);
  const byId = Object.fromEntries(plan.all.map(s => [s.id, s]));
  assert.strictEqual(plan.excluded.length, 0, "nothing is eliminated");
  const tiers = [byId[2].tier, byId[3].tier].sort();
  assert.deepStrictEqual(tiers, ["available", "recommended"]);
  const demoted = plan.all.find(s => s.tier === "available"), kept = plan.all.find(s => s.tier === "recommended");
  assert.ok(demoted.reasons.some(r => /same composition as shot/.test(r)));
  assert.strictEqual(demoted.containment.role, "demoted");
  assert.strictEqual(kept.containment.role, "kept");
  // the stronger composition is the one kept
  assert.ok(HF.strength(kept.metrics) >= HF.strength(demoted.metrics));
});

test("a distinct feature that merely sits inside a larger one is NOT demoted (its capture is its own, much tighter photograph)", () => {
  const room = shot(1, "Living Room Seating", "R08_FURNITURE_GROUPING_HERO", { x: 0.30, y: 0.15, w: 0.50, h: 0.60 });
  const fan = shot(2, "Ceiling Fan Detail", "R11_FIXTURE_DETAIL", { x: 0.50, y: 0.16, w: 0.08, h: 0.08 });
  assert.ok(HF.overlap(room.subject_bbox, fan.subject_bbox).bInA >= 0.8, "the fan box is inside the room box");
  const plan = HF.planComposition([room, fan], 4096, 2731);
  assert.strictEqual(plan.excluded.length, 0);
  assert.ok(plan.all.every(s => !s.containment), "no containment verdict for either");
  assert.ok(plan.all.every(s => !s.reasons.some(r => /same composition/.test(r))));
  assert.strictEqual(plan.all.find(s => s.id === 2).tier, "recommended");
});

test("containment needs 80% of the smaller subject inside the larger", () => {
  assert.strictEqual(HF.CONTAINMENT, 0.8);
  const big = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };
  const a = { id: 1, subject_bbox: big, capture: { x: 0.05, y: 0.05, w: 0.5, h: 0.5 } };
  const half = { id: 2, subject_bbox: { x: 0.4, y: 0.1, w: 0.2, h: 0.2 }, capture: { x: 0.3, y: 0.05, w: 0.4, h: 0.4 } }; // 50% inside
  const inside = { id: 3, subject_bbox: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 }, capture: { x: 0.1, y: 0.1, w: 0.4, h: 0.4 } };
  const closeUp = { id: 4, subject_bbox: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 }, capture: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 } }; // inside, but a far tighter frame
  assert.strictEqual(HF.containment(a, half), null);
  assert.ok(HF.containment(a, inside));
  assert.strictEqual(HF.containment(a, inside).innerId, 3);
  assert.strictEqual(HF.containment(a, closeUp), null, "a close-up inside a wide frame is a different photograph");
});

// ---------- 3. diagnostic flags ----------
const codes = f => f.map(x => x.code);

test("small subject flag, with Vision's own uncertainty cues listed", () => {
  const s = { rule_id: "R11_FIXTURE_DETAIL", subject_bbox: { x: 0.70, y: 0.30, w: 0.06, h: 0.06 }, focal_point: { x: 0.5, y: 0.5 }, confidence: "medium", capture: { x: 0.6, y: 0.2, w: 0.3, h: 0.3 }, metrics: { capturePx: { w: 1200, h: 800 } } };
  const f = HF.diagnosticFlags(s).find(x => x.code === "SMALL_SUBJECT");
  assert.ok(f);
  assert.ok(/focal point lies outside/.test(f.detail) && /confidence medium/.test(f.detail));
});

test("fixture clipped by the source photograph", () => {
  const s = { rule_id: "R11_FIXTURE_DETAIL", subject_bbox: { x: 0.0, y: 0.1, w: 0.1, h: 0.3 }, capture: { x: 0, y: 0, w: 0.4, h: 0.5 }, metrics: { capturePx: { w: 1200, h: 800 } } };
  assert.ok(codes(HF.diagnosticFlags(s)).includes("CLIPPED_BY_SOURCE"));
  assert.ok(!codes(HF.diagnosticFlags({ ...s, rule_id: "R02_OPEN_PLAN_LIFESTYLE_HERO" })).includes("CLIPPED_BY_SOURCE"), "only fixtures");
});

test("subject against the capture boundary, and cut by it", () => {
  const cap = { x: 0.2, y: 0.2, w: 0.5, h: 0.4 };
  const near = { subject_bbox: { x: 0.205, y: 0.3, w: 0.2, h: 0.2 }, capture: cap, metrics: { capturePx: { w: 1500, h: 1000 } } };
  assert.ok(/within 2%/.test(HF.diagnosticFlags(near).find(x => x.code === "AT_CAPTURE_EDGE").detail));
  const cut = { ...near, subject_bbox: { x: 0.15, y: 0.3, w: 0.2, h: 0.2 } };
  assert.ok(/cut by the left edge/.test(HF.diagnosticFlags(cut).find(x => x.code === "AT_CAPTURE_EDGE").detail));
  const clear = { ...near, subject_bbox: { x: 0.35, y: 0.3, w: 0.2, h: 0.2 } };
  assert.ok(!codes(HF.diagnosticFlags(clear)).includes("AT_CAPTURE_EDGE"));
});

test("insufficient native crop resolution", () => {
  const s = { subject_bbox: { x: 0.3, y: 0.3, w: 0.3, h: 0.3 }, capture: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, metrics: { capturePx: { w: 846, h: 564 } } };
  assert.ok(codes(HF.diagnosticFlags(s)).includes("LOW_NATIVE_RES"));
  assert.ok(!codes(HF.diagnosticFlags({ ...s, metrics: { capturePx: { w: 1400, h: 933 } } })).includes("LOW_NATIVE_RES"));
});

test("flags are information only: they never change a tier, a gate or a recommendation, and there is no blanket small-subject rule", () => {
  const body = framing.slice(framing.indexOf("function planComposition"), framing.indexOf("// ---- Phase 1c"));
  assert.ok(!/diagnosticFlags/.test(body), "planComposition does not read the flags");
  const fan = { id: 1, rule_id: "R11_FIXTURE_DETAIL", subject_key: "ceiling-fan", subject_bbox: { x: 0.5, y: 0.1, w: 0.08, h: 0.08 }, confidence: "medium" };
  const plan = HF.planComposition([fan], 4096, 2731);
  assert.ok(HF.diagnosticFlags(plan.all[0]).length > 0);
  assert.strictEqual(plan.all[0].tier, "recommended", "a flagged small fixture keeps its recommendation");
});

test("the comparison shows the flags and the JSON export carries them", () => {
  assert.ok(/flagsHtml\(r\.cur\.flags\)/.test(html) && /flagsHtml\(r\.prop\.flags\)/.test(html));
  assert.ok(/flags: r\.cur\.flags/.test(html) && /flags: r\.prop\.flags/.test(html));
});

// ---------- 4. detector mode ----------
function stubVision(answerShots) {
  let sentText = "";
  const orig = https.request;
  https.request = (opts, cb) => {
    const { EventEmitter } = require("events");
    const req = new EventEmitter();
    req.write = chunk => { try { sentText = JSON.parse(chunk).messages[0].content[1].text; } catch (e) {} };
    req.end = () => {
      const res = new EventEmitter(); res.statusCode = 200;
      cb(res);
      res.emit("data", Buffer.from(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ room_type: "living room", hero_shots: answerShots }) }], usage: { input_tokens: 1, output_tokens: 1 } })));
      res.emit("end");
    };
    return req;
  };
  return { restore: () => { https.request = orig; }, sent: () => sentText };
}
async function runDetect(input, admin, shotsAnswer) {
  const stub = stubVision(shotsAnswer);
  try {
    const { _detectCore } = require("../netlify/functions/detect-hero-shots");
    const out = await _detectCore(input, "test-key", admin);
    return { out, sent: stub.sent() };
  } finally { stub.restore(); }
}
async function jpeg(w, h) { return (await require("sharp")({ create: { width: w, height: h, channels: 3, background: "#888" } }).jpeg().toBuffer()).toString("base64"); }
const pxShot = { id: 1, rule_id: "R11_FIXTURE_DETAIL", name: "Ceiling Fan", confidence: "high", subject_key: "ceiling-fan", subject_bbox: { x1: 300, y1: 40, x2: 450, y2: 120 }, focal_point: { x: 375, y: 80 }, window_visible: false, reason: "fan" };

test("pixel mode is really used for the proposed detection and recorded in the result", async () => {
  const img = await jpeg(1536, 1024);
  const { out, sent } = await runDetect({ imageBase64: img, mimeType: "image/jpeg", width: 3000, height: 2000, pixelBoxes: true, composition: "v2" }, true, [pxShot]);
  assert.strictEqual(out.detector.requested, "pixels");
  assert.strictEqual(out.detector.used, "pixels");
  assert.strictEqual(out.detector.prompt, "v2");
  assert.deepStrictEqual(out.detector.imageSent, { w: 1536, h: 1024 });
  assert.strictEqual(out.detector.boxesAnsweredInPixels, 1);
  assert.ok(/x1/.test(sent) && /PIXELS/.test(sent), "the prompt asks for pixel corners");
  const b = out.hero_shots[0].subject_bbox;
  assert.ok(Math.abs(b.x - 300 / 1536) < 1e-6 && Math.abs(b.w - 150 / 1536) < 1e-6, "converted to fractions of the image sent");
});

test("the pixel-mode prompt gives ONE image size: the copy actually sent, not the original's", async () => {
  const img = await jpeg(1536, 1024);
  const { sent } = await runDetect({ imageBase64: img, mimeType: "image/jpeg", width: 3000, height: 2000, pixelBoxes: true, composition: "v2" }, true, [pxShot]);
  assert.ok(/This photo is 1536×1024 pixels/.test(sent));
  assert.ok(!/3000×2000/.test(sent), "the original's size is not mentioned");
});

test("normalized detection is recorded as normalized, and a model that answers in fractions is reported", async () => {
  const img = await jpeg(1536, 1024);
  const frac = { ...pxShot, subject_bbox: { x: 0.2, y: 0.04, w: 0.1, h: 0.08 } };
  const a = await runDetect({ imageBase64: img, mimeType: "image/jpeg", width: 1536, height: 1024, composition: "v2" }, true, [frac]);
  assert.strictEqual(a.out.detector.requested, "normalized");
  assert.strictEqual(a.out.detector.used, "normalized");
  assert.ok(/x1/.test(a.sent) === false);
  const b = await runDetect({ imageBase64: img, mimeType: "image/jpeg", width: 1536, height: 1024, pixelBoxes: true, composition: "v2" }, true, [frac]);
  assert.strictEqual(b.out.detector.requested, "pixels");
  assert.strictEqual(b.out.detector.used, "normalized");
  assert.ok(/answered in fractions/.test(b.out.detector.note));
});

test("subscribers: no detector record and no pixel mode", async () => {
  const img = await jpeg(1536, 1024);
  const frac = { ...pxShot, subject_bbox: { x: 0.2, y: 0.04, w: 0.1, h: 0.08 } };
  const { out, sent } = await runDetect({ imageBase64: img, mimeType: "image/jpeg", width: 1536, height: 1024, pixelBoxes: true, composition: "v2" }, false, [frac]);
  assert.strictEqual(out.detector, undefined);
  assert.strictEqual(out.composition, "v1");
  assert.ok(!/PIXELS/.test(sent));
});

test("?heroCompare=1&heroDetect=pixels: pixel mode goes to the proposed detection only, and the export records the mode", () => {
  assert.ok(/adminDetect\(\{ \.\.\.detectBody, pixelBoxes: false \}\), adminDetect\(\{ \.\.\.detectBody, composition: 'v2' \}\)/.test(html));
  assert.ok(/detector: det/.test(html), "JSON export carries the detector record");
  assert.ok(/Pixel mode was requested but the proposed detection did NOT use pixel coordinates/.test(html), "a visible warning if it did not");
  const bg = fs.readFileSync(path.join(__dirname, "../netlify/functions/detect-hero-shots-background.js"), "utf8");
  const fn = fs.readFileSync(path.join(__dirname, "../netlify/functions/detect-hero-shots.js"), "utf8");
  assert.ok(/pixelBoxes: !!input\.pixelBoxes/.test(fn), "the flag reaches the background job");
  assert.ok(/_detectCore\(input, apiKey, true\)/.test(bg));
});

// ---------- 5. nothing else moved ----------
test("prompts, Flare, presets, credits, watermark handling and thresholds are untouched", () => {
  let diff = "";
  try { diff = execSync("git diff --name-only origin/main", { cwd: path.join(__dirname, ".."), encoding: "utf8" }); } catch (e) { return; }
  // Phase 2 (Dec 16) intentionally changes hero-style.js and stage-openai.js; the prompts are pinned by hash in hero-fixture-macro-phase2.test.js.
  for (const f of ["stage-openai-background.js", "check-openai.js", "image-model.js", "hero-openai-background.js", "debit-credit.js"]) {
    assert.ok(!diff.split("\n").some(l => l.endsWith("/" + f)), f + " must not change");
  }
  assert.strictEqual(HF.PROFILES.environmental.maxSourceUse, 0.65);
  assert.strictEqual(HF.PROFILES.grouping.minProminence, 0.25);
  assert.strictEqual(HF.PROFILES.feature.minCapturePx, 700);
  assert.strictEqual(HF.PROFILES.macro.enabled, false);
});

// ---------- 6. replay of the recorded exports (regression fixtures; no Vision call) ----------
const FIX = path.join(__dirname, "fixtures/hero-compare");
const fixture = n => JSON.parse(fs.readFileSync(path.join(FIX, `Hero-composition-compare-2026-12-16-${n}.json`), "utf8"));
const recorded = j => j.rows.filter(r => r.proposed && r.proposed.status !== "Excluded").map(r => { const p = r.proposed;
  return { id: p.id, name: p.name, tier: /^Rec/.test(p.status) ? "recommended" : "available", subject_bbox: p.metrics.visionSubject, capture: p.box, metrics: p.metrics, reasons: [] }; });

test("replay: the recorded Built-in Fireplace / Rich Wood Cabinetry pair reproduces the hand-calculated figures", () => {
  const items = recorded(fixture("16-44"));
  const fire = items.find(i => i.id === 2), cab = items.find(i => i.id === 3);
  const so = HF.overlap(fire.subject_bbox, cab.subject_bbox), co = HF.overlap(fire.capture, cab.capture);
  assert.ok(Math.abs(so.aInB - 0.857) < 0.001, "subject containment 85.7%");
  assert.ok(Math.abs(co.aInB - 0.747) < 0.001, "capture containment 74.7%");
  assert.ok(Math.abs(co.iou - 0.419) < 0.001, "capture IoU 41.9%");
});

test("approved containment thresholds: subject >= 80%, capture containment >= 70%, capture IoU >= 40%, all three required", () => {
  assert.strictEqual(HF.CONTAINMENT, 0.8);
  assert.strictEqual(HF.CAPTURE_CONTAINMENT, 0.7);
  assert.strictEqual(HF.CAPTURE_IOU, 0.4);
  const mk = (id, sub, cap) => ({ id, subject_bbox: sub, capture: cap });
  const big = mk(1, { x: 0.1, y: 0.1, w: 0.4, h: 0.4 }, { x: 0.1, y: 0.1, w: 0.5, h: 0.5 });
  const inner = (cap) => mk(2, { x: 0.2, y: 0.2, w: 0.2, h: 0.2 }, cap);
  assert.ok(HF.containment(big, inner({ x: 0.15, y: 0.15, w: 0.4, h: 0.4 })), "all three pass");
  assert.strictEqual(HF.containment(big, mk(2, { x: 0.4, y: 0.1, w: 0.2, h: 0.2 }, { x: 0.15, y: 0.15, w: 0.4, h: 0.4 })), null, "subject containment 50% fails");
  assert.strictEqual(HF.containment(big, inner({ x: 0.45, y: 0.15, w: 0.4, h: 0.4 })), null, "capture containment below 70% fails");
  assert.strictEqual(HF.containment(big, inner({ x: 0.2, y: 0.2, w: 0.2, h: 0.2 })), null, "IoU below 40% fails (a close-up inside a wide frame)");
});

test("replay of the three recorded exports: the fireplace/cabinetry duplication is resolved and nothing else changes", () => {
  const before = {}, after = {};
  for (const n of ["16-41", "16-44", "16-45"]) {
    const items = recorded(fixture(n));
    const out = HF.applyContainment(items);
    before[n] = items.map(s => s.id + ":" + s.tier);
    after[n] = out.map(s => s.id + ":" + s.tier);
  }
  // the known miss, now caught: the stronger composition (Cabinetry) stays recommended, the Fireplace moves to Available
  const fire = HF.applyContainment(recorded(fixture("16-44")));
  const f = fire.find(s => s.id === 2), c = fire.find(s => s.id === 3);
  assert.ok(HF.strength(c.metrics) > HF.strength(f.metrics), "the existing strength comparison decides");
  assert.strictEqual(f.tier, "available");
  assert.strictEqual(f.containment.role, "demoted");
  assert.ok(f.reasons.some(r => /same composition as shot 3/.test(r)));
  assert.strictEqual(c.tier, "recommended");
  assert.strictEqual(c.containment.role, "kept");
  // every other recommendation in all three exports is exactly as recorded
  assert.deepStrictEqual(after["16-41"], before["16-41"]);
  assert.deepStrictEqual(after["16-45"], before["16-45"]);
  assert.deepStrictEqual(after["16-44"], before["16-44"].map(x => x === "2:recommended" ? "2:available" : x));
  // demoted, not excluded, and still open to manual selection: it stays in the plan's `all` list with its own capture
  assert.ok(f.capture && f.capture.w > 0);
});

// ---------- 7. detector comparison mode ----------
test("?heroCompare=1&heroCompareMode=detector runs one pipeline twice, differing only in the coordinate representation", () => {
  assert.ok(/qs\.get\('heroCompareMode'\) === 'detector'/.test(html));
  assert.ok(/adminDetect\(\{ \.\.\.same, pixelBoxes: false \}\), adminDetect\(\{ \.\.\.same, pixelBoxes: true \}\)/.test(html));
  // Phase 1d: the size now comes from the one shared preparation (detectBody carries the prepared image and its verified size).
  assert.ok(/const same = \{ \.\.\.detectBody, composition: 'v2' \}/.test(html), "same source, same size, same Phase 1c pipeline");
  assert.ok(/showHeroDetectorCompare : showHeroCompare/.test(html), "the existing comparison is still the default");
  // inside the administrator branch only
  const i = html.indexOf("heroCompareMode"), a = html.indexOf("if (_heroAdminFlagValue) {"), b = html.indexOf("} else {\n      const res = await fetch('/.netlify/functions/detect-hero-shots'");
  assert.ok(a > 0 && i > a && i < b, "subscribers never reach it");
});

test("the detector comparison shows crops, subject boxes, capture size, visual prominence, flags and status, and exports them", () => {
  const fn = html.slice(html.indexOf("async function showHeroDetectorCompare"), html.indexOf("// Keeps what Vision saw"));
  for (const needle of ["picture(e)", "Vision subject box", "capturePx", "visualProminence", "flagsHtml(e.flags)", "e.status", "Hero-detector-compare-", "mode: 'detector'", "detector: det", "HeroFraming.planComposition", "HeroFraming.matchSubjects"]) assert.ok(fn.includes(needle), needle);
  assert.ok(!/fetch\(/.test(fn), "no network call, so no generation and no credit");
  assert.ok(/did NOT use pixel coordinates/.test(fn) && /different Vision prompts/.test(fn));
});

test("both detector sides get the same Vision instructions except the coordinate lines", async () => {
  const img = await jpeg(1536, 1024);
  const frac = { ...pxShot, subject_bbox: { x: 0.2, y: 0.04, w: 0.1, h: 0.08 } };
  const base = { imageBase64: img, mimeType: "image/jpeg", width: 1536, height: 1024, composition: "v2" };
  const n = await runDetect({ ...base, pixelBoxes: false }, true, [frac]);
  const p = await runDetect({ ...base, pixelBoxes: true }, true, [pxShot]);
  const strip = t => t.split("\n").filter(l => !/"subject_bbox":|"focal_point":/.test(l)).join("\n").replace(/All coordinates are[^]*?(?=Only suggest a shot)/, "");
  assert.notStrictEqual(n.sent, p.sent);
  assert.strictEqual(strip(n.sent), strip(p.sent), "identical apart from the coordinate representation");
  assert.strictEqual(n.out.composition, "v2"); assert.strictEqual(p.out.composition, "v2");
});

test("the four diagnostic thresholds are unchanged", () => {
  assert.deepStrictEqual(HF.DIAG, { smallSubjectArea: 0.06, sourceEdge: 0.01, captureEdge: 0.02, nativeWidthPx: 1000 });
});

// ---------- 8. exports carry what is needed to reproduce a capture ----------
test("exports record Vision's focal point and boxes, the framing profile, the algorithm version and the detector input size", async () => {
  assert.ok(/function heroExportRepro/.test(html));
  const fn = html.slice(html.indexOf("function heroExportRepro"), html.indexOf("async function showHeroCompare"));
  for (const k of ["focal_point", "subject_bbox", "context_bbox", "subject_fill", "framingProfile", "params: HeroFraming.PROFILES"]) assert.ok(fn.includes(k), k);
  assert.ok((html.match(/\.\.\.heroExportRepro\(/g) || []).length >= 3, "used by both comparison views");
  assert.ok((html.match(/algorithm: heroExportAlgorithm\(\)/g) || []).length === 2, "both exports carry the algorithm version");
  assert.deepStrictEqual(Object.keys(HF.VERSION).sort(), ["composition", "containment", "phase"]);
  assert.strictEqual(HF.VERSION.phase, "1c");
  // detector input dimensions are recorded for normalized detections too
  const img = await jpeg(1536, 1024);
  const frac = { ...pxShot, subject_bbox: { x: 0.2, y: 0.04, w: 0.1, h: 0.08 } };
  const { out } = await runDetect({ imageBase64: img, mimeType: "image/jpeg", width: 1536, height: 1024, composition: "v2" }, true, [frac]);
  assert.deepStrictEqual(out.detector.imageSent, { w: 1536, h: 1024 });
  assert.strictEqual(out.detector.used, "normalized");
  const sub = await runDetect({ imageBase64: img, mimeType: "image/jpeg", width: 1536, height: 1024 }, false, [frac]);
  assert.strictEqual(sub.out.detector, undefined, "subscribers get no detector record");
});

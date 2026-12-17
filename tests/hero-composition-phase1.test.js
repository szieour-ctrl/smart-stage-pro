const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const HF = require("../hero-framing");
const W = 4096, H = 2731;
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const det = fs.readFileSync(path.join(__dirname, "../netlify/functions/detect-hero-shots.js"), "utf8");

test("legacy framing is unchanged when no profile is asked for", () => {
  const shot = { subject_bbox: { x: 0.3, y: 0.4, w: 0.2, h: 0.2 }, context_bbox: { x: 0.2, y: 0.3, w: 0.5, h: 0.5 } };
  assert.deepStrictEqual(HF.computeCapture(shot, W, H).box, HF.computeCapture(shot, W, H, "legacy").box);
  assert.strictEqual(HF.PROFILES.legacy.pad, 0.06);
  assert.strictEqual(HF.PROFILES.legacy.minWidth, 0.28);
  assert.strictEqual(HF.PROFILES.legacy.widen, 1.5);
});

test("categories come from the matched rule; macro is reserved and never selected", () => {
  assert.strictEqual(HF.categoryFor({ rule_id: "R02_OPEN_PLAN_LIFESTYLE_HERO" }), "environmental");
  assert.strictEqual(HF.categoryFor({ rule_id: "R08_FURNITURE_GROUPING_HERO" }), "grouping");
  assert.strictEqual(HF.categoryFor({ rule_id: "R09_DINING_TABLE_HERO" }), "grouping");
  assert.strictEqual(HF.categoryFor({ rule_id: "R06_SINK_HERO" }), "feature");
  assert.strictEqual(HF.categoryFor({ rule_id: "R11_FIXTURE_DETAIL", category: "macro" }), "feature");
  assert.strictEqual(HF.PROFILES.macro.enabled, false);
});

test("feature profile frames a small subject tighter than legacy, and ignores context", () => {
  const small = { rule_id: "R06_SINK_HERO", subject_bbox: { x: 0.4, y: 0.4, w: 0.1, h: 0.07 } };
  const legacy = HF.computeCapture(small, W, H, "legacy");
  const feature = HF.computeCapture(small, W, H, "feature");
  assert.ok(feature.box.w < legacy.box.w);
  assert.ok(feature.subjectFits);
  assert.ok(feature.metrics.subjectAreaShare > legacy.metrics.subjectAreaShare);
  const withContext = { rule_id: "R04_ISLAND_HERO", subject_bbox: { x: 0.3, y: 0.4, w: 0.25, h: 0.25 }, context_bbox: { x: 0.25, y: 0.35, w: 0.35, h: 0.35 } };
  const noContext = { ...withContext, context_bbox: undefined };
  assert.deepStrictEqual(HF.computeCapture(withContext, W, H, "feature").box, HF.computeCapture(noContext, W, H, "feature").box);
});

test("metrics record Vision's boxes, the capture, prominence and source use", () => {
  const shot = { subject_bbox: { x: 0.3, y: 0.4, w: 0.2, h: 0.2 }, context_bbox: { x: 0.2, y: 0.3, w: 0.4, h: 0.4 } };
  const m = HF.computeCapture(shot, W, H, "feature").metrics;
  for (const k of ["visionSubject", "visionContext", "finalCapture", "capturePx", "subjectAreaShare", "subjectWidthShare", "sourceUsedPct"]) assert.ok(k in m, k);
  assert.ok(Math.abs(m.visionContext.w - 0.4) < 1e-9 && Math.abs(m.visionContext.x - 0.2) < 1e-9);
});

test("grouping profile (R08, R09): 22% minimum width, 25% minimum prominence", () => {
  assert.strictEqual(HF.PROFILES.grouping.minWidth, 0.22);
  assert.strictEqual(HF.PROFILES.grouping.minProminence, 0.25);
});

test("the dining set from the comparison survives the gate and is recommended", () => {
  const dining = { id: 5, rule_id: "R09_DINING_TABLE_HERO", subject_key: "dining", subject_bbox: { x: 0.19, y: 0.5, w: 0.17, h: 0.14 } };
  const plan = HF.planComposition([dining], 4096, 2730);
  assert.strictEqual(plan.recommended.length, 1);
  assert.ok(plan.recommended[0].metrics.subjectAreaShare >= 0.25);
  assert.ok(plan.recommended[0].metrics.capturePx.w >= 880);
});

test("a full-room capture that is effectively the source is excluded outright", () => {
  const plan = HF.planComposition([{ id: 1, rule_id: "R02_OPEN_PLAN_LIFESTYLE_HERO", subject_bbox: { x: 0.05, y: 0.1, w: 0.9, h: 0.85 } }], 4096, 2730);
  assert.strictEqual(plan.all.length, 0);
  assert.match(plan.excluded[0].reasons.join(" "), /effectively the original/);
});

test("marginal shots stay available (shown, not preselected); only near-identical repeats are excluded", () => {
  // large environmental shot: over the 80% limit but under 90% of the source -> available, with its reason
  const wide = { id: 1, rule_id: "R02_OPEN_PLAN_LIFESTYLE_HERO", subject_bbox: { x: 0.1, y: 0.1, w: 0.8, h: 0.7 } };
  const p1 = HF.planComposition([wide], 4096, 2730);
  const marginal = [...p1.available, ...p1.excluded][0];
  assert.ok(p1.available.length + p1.excluded.length === 1);
  const a = { id: 1, rule_id: "R04_ISLAND_HERO", subject_key: "island", subject_bbox: { x: 0.3, y: 0.45, w: 0.4, h: 0.35 } };
  const b = { id: 2, rule_id: "R04_ISLAND_HERO", subject_key: "island", subject_bbox: { x: 0.31, y: 0.45, w: 0.4, h: 0.35 } };
  const p2 = HF.planComposition([a, b], 4096, 2730);
  assert.strictEqual(p2.all.length, 1);
  assert.match(p2.excluded[0].reasons[0], /near-identical to shot \d, which is the stronger composition/);
  // a shot that only misses the prominence bar is kept as available, with the reason
  const faint = { id: 3, rule_id: "R05_RANGE_HOOD_HERO", subject_bbox: { x: 0.0, y: 0.1, w: 0.12, h: 0.6 } };
  const p3 = HF.planComposition([faint], 4096, 2730);
  const f = [...p3.available, ...p3.recommended][0];
  assert.ok(f && f.tier === "available" && f.reasons.length > 0);
  assert.strictEqual(p3.recommended.length, 0);
  assert.strictEqual(HF.planComposition([], 4096, 2730).all.length, 0);
});

test("the sink and faucet candidate is kept, with its pixel minimum unchanged, and labelled a possible future Macro shot", () => {
  const sink = { id: 7, rule_id: "R06_SINK_HERO", subject_key: "sink", subject_bbox: { x: 0.357, y: 0.51, w: 0.085, h: 0.083 } };
  const plan = HF.planComposition([sink], 4096, 2730);
  assert.strictEqual(plan.all.length, 1);
  assert.strictEqual(plan.all[0].tier, "recommended");
  assert.strictEqual(plan.all[0].macroCandidate, true);
  assert.strictEqual(HF.PROFILES.feature.minCapturePx, 700);
  assert.strictEqual(HF.PROFILES.macro.enabled, false);
});

test("Vision's v2 instructions: smallest complete box, no context box, no minimum of three, no near-duplicate of the source", () => {
  assert.match(det, /SMALLEST complete box around the primary subject/);
  assert.match(det, /There is NO minimum/);
  assert.match(det, /substantially repeats the photograph you were given/);
  assert.match(det, /\(v2 \? "" : '      "context_bbox"/);
  // subscribers' prompt is untouched
  assert.match(det, /Suggest between 3 and 8 hero shots/);
});

test("v2 is administrator only (Phase 1e: the administrator's Selector uses it unless ?heroComposition=v1)", () => {
  assert.match(det, /const v2 = !!\(engine && composition === "v2"\)/);
  assert.match(html, /qs\.get\('heroComposition'\) === 'v1' \? undefined : 'v2'/);
  assert.match(html, /qs\.get\('heroCompare'\) === '1'/);
  // compare view: one row per subject with the current and proposed crop side by side, rejected ones included
  assert.match(html, /One row per subject/);
  assert.match(html, /\.\.\.plan\.excluded\.map\(d => \(\{ shot: d\.shot, status: 'Excluded'/);
  // only the recommended tier is preselected in v2
  assert.match(html, /s\.tier === 'recommended' && s\.confidence !== 'low'/);
  // the compare view generates nothing
  const fn = html.slice(html.indexOf("async function showHeroCompare"), html.indexOf("// Keeps what Vision saw"));
  assert.doesNotMatch(fn, /callStageAPI|debit-credit|stage-openai/);
});

test("prompts, Flare settings and credits are untouched by Phase 1", () => {
  const hs = fs.readFileSync(path.join(__dirname, "../netlify/functions/lib/hero-style.js"), "utf8");
  assert.match(hs, /Reproduce the supplied photograph exactly/);
  const diff = require("child_process").execSync("git diff --name-only main", { cwd: path.join(__dirname, "..") }).toString();
  // Phase 2 (Dec 16) intentionally changes hero-style.js and stage-openai.js; the prompts themselves are pinned by hash in hero-fixture-macro-phase2.test.js.
// Dec 17, 2026: the subscriber release intentionally changes the Hero renderer, the detector, the credit debit and the image model; this guard now covers the files it still protects.
  for (const f of ["stage-openai-background.js", "check-openai.js"]) assert.ok(!diff.includes(f), f);
});

test("environmental shots are capped at 65% of the source, and only one overview is recommended", () => {
  assert.strictEqual(HF.PROFILES.environmental.maxSourceUse, 0.65);
  const wide = { id: 1, rule_id: "R02_OPEN_PLAN_LIFESTYLE_HERO", subject_key: "open-plan", subject_bbox: { x: 0.1, y: 0.15, w: 0.72, h: 0.7 } };
  const p = HF.planComposition([wide], 4096, 2730);
  assert.strictEqual(p.recommended.length, 0);
  // two distinct overviews that each pass: only the stronger is recommended
  const a = { id: 1, rule_id: "R01_ROOM_MASTER_HERO", subject_key: "kitchen-zone", subject_bbox: { x: 0.02, y: 0.3, w: 0.5, h: 0.6 } };
  const b = { id: 2, rule_id: "R02_OPEN_PLAN_LIFESTYLE_HERO", subject_key: "living-zone", subject_bbox: { x: 0.5, y: 0.2, w: 0.48, h: 0.55 } };
  const q = HF.planComposition([a, b], 4096, 2730);
  assert.ok(q.recommended.filter(s => s.category === "environmental").length <= 1);
  if (q.all.length === 2) assert.ok(q.available.some(s => /only one overview/.test(s.reasons.join(" "))));
});

test("the stronger of two near-identical shots is kept, whatever order Vision gave them", () => {
  const weak = { id: 1, rule_id: "R04_ISLAND_HERO", subject_key: "island", subject_bbox: { x: 0.2, y: 0.3, w: 0.5, h: 0.6 }, subject_fill: 0.3 };
  const strong = { id: 2, rule_id: "R04_ISLAND_HERO", subject_key: "island", subject_bbox: { x: 0.21, y: 0.3, w: 0.5, h: 0.6 }, subject_fill: 0.9 };
  const p = HF.planComposition([weak, strong], 4096, 2730);
  assert.deepStrictEqual(p.all.map(s => s.id), [2]);
  assert.match(p.excluded[0].reasons[0], /near-identical to shot 2/);
});

test("two different subjects with the same frame are reframed tighter before either is dropped", () => {
  // two small subjects close together: at the default padding and minimum width they give the same frame
  const a = { id: 1, rule_id: "R06_SINK_HERO", subject_key: "sink", subject_bbox: { x: 0.40, y: 0.45, w: 0.05, h: 0.04 } };
  const b = { id: 2, rule_id: "R11_FIXTURE_DETAIL", subject_key: "faucet", subject_bbox: { x: 0.415, y: 0.45, w: 0.05, h: 0.04 } };
  const before = HF.overlap(HF.computeCapture(a, 4096, 2730, "feature").box, HF.computeCapture(b, 4096, 2730, "feature").box).iou;
  const p = HF.planComposition([a, b], 4096, 2730);
  assert.ok(before >= 0.8, "setup: same frame by default (" + before + ")");
  assert.strictEqual(p.all.length, 2);
  assert.ok(p.all.every(x => x.reframed), "both reframed tighter, neither dropped");
  assert.strictEqual(p.excluded.length, 0);
  const tight = HF.computeCapture(a, 4096, 2730, "feature", true).box;
  assert.ok(tight.w < HF.computeCapture(a, 4096, 2730, "feature").box.w);
});

test("visual prominence = box prominence x subject_fill, and it can fail a shot the box alone would pass", () => {
  const dining = { id: 5, rule_id: "R09_DINING_TABLE_HERO", subject_key: "dining", subject_bbox: { x: 0.19, y: 0.5, w: 0.17, h: 0.14 }, subject_fill: 0.25 };
  const m = HF.computeCapture(dining, 4096, 2730, "grouping").metrics;
  assert.ok(m.subjectAreaShare >= 0.25);
  assert.ok(Math.abs(m.visualProminence - m.subjectAreaShare * 0.25) < 0.002);
  const p = HF.planComposition([dining], 4096, 2730);
  assert.strictEqual(p.recommended.length, 0);
  assert.match(p.available[0].reasons.join(" "), /subject itself fills only/);
  // no fill reported -> the box measure alone decides, as before
  const noFill = HF.computeCapture({ ...dining, subject_fill: undefined }, 4096, 2730, "grouping").metrics;
  assert.strictEqual(noFill.visualProminence, null);
});

test("Vision v2: individual architectural features and a subject_fill estimate; no extra API call", () => {
  assert.match(det, /FEATURE IDENTIFICATION/);
  assert.match(det, /smallest COMPLETE architectural component/);
  assert.match(det, /subject_fill: your honest estimate/);
  assert.match(det, /"subject_fill": <0-1>/);
  assert.strictEqual((det.match(/callClaudeVision\(/g) || []).length, 2); // definition + the one call in detectCore
});

test("the compare sheet can be downloaded as a PNG and its numbers as JSON, entirely in the browser", () => {
  const fn = html.slice(html.indexOf("async function showHeroCompare"), html.indexOf("// Keeps what Vision saw"));
  assert.match(fn, /Download sheet \(PNG\)/);
  assert.match(fn, /Download data \(JSON\)/);
  assert.match(fn, /Hero-composition-compare-\$\{stamp\}\.png/);
  assert.match(fn, /canvas\.toBlob/);
  assert.doesNotMatch(fn, /fetch\(|callStageAPI|debit-credit|stage-openai/);
});

// Room Reveal eligibility (Dec 21, 2026): a verified disclosure pair is not a motion pair.
"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const me = require("../netlify/functions/lib/motion-eligibility");
const { stagedFramesFrom } = require("../netlify/functions/lib/listing-frames");
const auto = require("../netlify/functions/autoSelect");
const ORIG = "https://b.s3.us-east-2.amazonaws.com/listings/2525-demo-st/originals/kitchen-aaaaaaaaaaaa.jpg";
const hero = (treatment) => ({ id: "h", isHeroShot: true, treatment, originalUrl: ORIG, beforeUrl: ORIG, isBeforeAfter: true, useRevealEffect: true, revealPreset: "classic_reveal", endMotion: "push_in" });
const ordinary = { id: "o", isHeroShot: false, treatment: "virtually_staged", originalUrl: "https://x/orig.jpg", beforeUrl: "https://x/orig.jpg", isBeforeAfter: true, useRevealEffect: true, revealPreset: "classic_reveal" };

for (const src of ["camera_ready", "virtually_staged"]) {
  test(`Hero Shot with a verified ${src} disclosure original: no Room Reveal, no pair indicator, Ken Burns movement kept`, () => {
    const h = hero(src);
    assert.ok(me.revealIneligible(h)); assert.strictEqual(me.pairAvailable(h), false); assert.strictEqual(me.motionBeforeUrl(h), null);
    const [o] = me.stripRevealIneligible([h]);
    assert.deepStrictEqual([o.isBeforeAfter, o.beforeUrl, o.useRevealEffect, o.revealPreset, o.endMotion], [false, null, false, null, null]);
    const e = me.coercePlanEntry({ frameId: "h", structure: "room_reveal", revealPreset: "luxury_drift", revealEngine: "ltx", revealEndMotion: "drift", engine: "ltx", motionPreset: "slow_orbit", reasoning: "r" }, h);
    assert.deepStrictEqual([e.structure, e.engine, e.revealPreset, e.revealEngine, e.revealEndMotion, e.klingMotionPreset], ["standalone", "ken_burns", null, null, null, null]);
    const kb = me.coercePlanEntry({ frameId: "h", structure: "standalone", engine: "ken_burns", motionPreset: "push_in" }, h); assert.strictEqual(kb.motionPreset, "push_in");   // an existing Ken Burns pick is kept
  });
}
test("ordinary Vacant-to-Staged pairs keep Room Reveal everywhere (nothing is changed for them)", () => {
  assert.strictEqual(me.revealIneligible(ordinary), false); assert.strictEqual(me.pairAvailable(ordinary), true); assert.strictEqual(me.motionBeforeUrl(ordinary), "https://x/orig.jpg");
  assert.strictEqual(me.stripRevealIneligible([ordinary])[0], ordinary);
  const e = { frameId: "o", structure: "room_reveal", revealPreset: "classic_reveal", revealEngine: "ken_burns", engine: "ken_burns" }; assert.strictEqual(me.coercePlanEntry(e, ordinary), e);
});
test("AI Recomposed (e.g. ADV-002 9:16): no Room Reveal; its other motion choices are not altered", () => {
  const r = { id: "r", treatment: "ai_recomposed", originalUrl: ORIG, beforeUrl: ORIG, isBeforeAfter: true, useRevealEffect: true, revealPreset: "classic_reveal", useAiMotion: true };
  assert.ok(me.revealIneligible(r)); assert.strictEqual(me.pairAvailable(r), false);
  const [o] = me.stripRevealIneligible([r]); assert.deepStrictEqual([o.useRevealEffect, o.isBeforeAfter, o.beforeUrl, o.useAiMotion], [false, false, null, true]);
  const ai = me.coercePlanEntry({ frameId: "r", structure: "standalone", engine: "ltx", motionPreset: "gentle_push" }, r); assert.strictEqual(ai.engine, "ltx");
  assert.strictEqual(me.coercePlanEntry({ frameId: "r", structure: "room_reveal", revealPreset: "classic_reveal" }, r).structure, "standalone");
});
test("lineage and disclosure data are untouched: the Hero frame still carries its verified original for the Compliance Page", () => {
  const row = { id: "h", mode: "vacant_stage", room_type: "Cooktop", cloudinary_original_url: ORIG, cloudinary_staged_url: "https://x/f.jpg", is_hero_shot: true, created_at: "t" };
  assert.strictEqual(stagedFramesFrom([row], new Set())[0].originalUrl, ORIG);
  for (const f of ["compliance-page.js", "lib/disclosure-original.js", "lib/listing-frames.js"]) assert.ok(!/motion-eligibility/.test(fs.readFileSync(path.join(__dirname, "..", "netlify/functions", f), "utf8")), f + " is not touched by motion rules");
});
test("Vision server path: a reveal returned for a Hero Shot is replaced by a standalone Ken Burns entry; the prompt never advertises a pair for it", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "netlify/functions/autoSelect.js"), "utf8");
  assert.match(src, /frame\.beforeImageUrl && !motionElig\.revealIneligible\(frame\)/);
  assert.match(src, /coercePlanEntry\(entry, frameForPlan\.get\(entry\.frameId\)\)/);
  assert.match(src, /entry\.structure === "room_reveal" && !motionElig\.revealIneligible\(frame\)/);
});
test("server job paths and the Reel path use the same rule", () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, "..", "netlify/functions", f), "utf8");
  assert.strictEqual((r("video-job.js").match(/stripRevealIneligible\(heroKenBurnsOnly\(/g) || []).length, 4); // quote, create, regenerate, demo voice check
  assert.match(r("reel-render.js"), /revealIneligible\(r\)/);
});
test("picker and manual controls: Pair-available badge and Room Reveal toggles refuse Hero Shots and AI Recomposed", () => {
  const h = fs.readFileSync(path.join(__dirname, "..", "build-video-demo.html"), "utf8");
  assert.match(h, /hasPair: !!f\.originalUrl && !f\.isHeroShot && !f\.isAiRecomposed/);
  assert.match(h, /function toggleBeforeAfter\(id, checked\) \{\n  const f = frames\.find\(x => x\.id === id\);\n  if \(checked && \(f\.isHeroShot/);
  assert.match(h, /function setMotionType\(id, useReveal\) \{\n  const f = frames\.find\(x => x\.id === id\);\n  if \(useReveal && \(f\.isHeroShot/);
  const m = h.match(/\.\.\.galleryStagedFrames\.map\(f => \(\{ \.\.\.f, hasPair: ([^}]*?) \}\)\)/); const fn = new vm.Script(`(f) => ${m[1].split(" })), //")[0]}`).runInContext(vm.createContext({}));
  assert.strictEqual(fn({ originalUrl: "u", isHeroShot: true }), false); assert.strictEqual(fn({ originalUrl: "u", isHeroShot: false }), true); assert.strictEqual(fn({ originalUrl: null }), false);
});
test("behaviour: enforceAutoSelectionRules and applyAutoSelectionPlan never leave a Hero Shot or AI Recomposed photo as a reveal; ordinary pair stays", () => {
  const frames = [{ frameId: "a", userProvidedRoomLabel: "Hall" }, { frameId: "h", isHeroShot: true, parentRoomLabel: "Kitchen", beforeImageUrl: ORIG }, { frameId: "o", beforeImageUrl: "https://x/o.jpg", userProvidedRoomLabel: "Den" }, { frameId: "r", treatment: "ai_recomposed", userProvidedRoomLabel: "Den" }, { frameId: "z", userProvidedRoomLabel: "Yard" }];
  const rev = (id) => ({ frameId: id, roomType: id, roomGroup: id, groupOrder: 0, structure: "room_reveal", revealPreset: "classic_reveal", revealEngine: "ken_burns", engine: "ken_burns", motionPreset: null, klingMotionPreset: null, confidence: "high", reasoning: "" });
  const plan = auto.enforceAutoSelectionRules(["a", "h", "o", "r", "z"].map((id) => id === "a" || id === "z" ? { ...rev(id), structure: "standalone", revealPreset: null } : rev(id)), frames, { narrationEnabled: false, hasExteriorEnhancement: false });
  const by = Object.fromEntries(plan.map((e) => [e.frameId, e]));
  assert.strictEqual(by.h.structure, "standalone"); assert.strictEqual(by.r.structure, "standalone"); assert.strictEqual(by.o.structure, "room_reveal");
  const local = frames.map((f) => ({ ...f, isBeforeAfter: true, beforeUrl: ORIG }));
  const applied = Object.fromEntries(auto.applyAutoSelectionPlan(local, [{ ...rev("h"), structure: "room_reveal" }, rev("o")]).map((f) => [f.frameId, f]));
  assert.ok(!applied.h.useRevealEffect); assert.strictEqual(applied.o.useRevealEffect, true);
});

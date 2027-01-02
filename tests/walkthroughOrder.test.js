// Open Plan walkthrough order (demo, Jan 1, 2027), on the 2525 Demo St photos. No model is called: the entries stand in for
// what Vision is asked to return.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { applyWalkthrough, zonesIn, frameNote } = require("../netlify/functions/lib/walkthrough-order");
const writer = require("../netlify/functions/lib/script-writer");

const OPEN = "Open Plan";
const F = (frameId, userProvidedRoomLabel, extra = {}) => ({ frameId, userProvidedRoomLabel, ...extra });
const hero = (id, label, parentPhotoId) => F(id, label, { isHeroShot: true, ...(parentPhotoId ? { parentPhotoId } : {}) });
const frames = [F("front", "Exterior Front"), F("op1", OPEN), F("op2", OPEN), F("bar", OPEN, { isHeroShot: true, parentPhotoId: "op1" }),
  F("op3", OPEN), F("kitchen", "Kitchen"), hero("cooktop", "Kitchen — Cooktop", "kitchen"), F("dining", "Dining Zone (Informal / Breakfast Nook)"),
  hero("door", "Dining — Sliding Door"), F("mud", "Mud Room"), F("suite", "Primary Suite / Bedroom"), F("yard", "Backyard")];
const E = (frameId, roomGroup, extra = {}) => ({ frameId, roomGroup, roomType: roomGroup, partOfOpenPlan: null, heroParentId: null, ...extra });
const vision = () => [E("front", "Front"), E("op1", "Open Plan"), E("op2", "Open Plan"), E("bar", "Open Plan"), E("op3", "Open Plan"),
  E("kitchen", "Kitchen", { partOfOpenPlan: "op1" }), E("cooktop", "Kitchen", { heroParentId: "kitchen" }),
  E("dining", "Dining", { partOfOpenPlan: "op3" }), E("door", "Dining", { heroParentId: "dining" }), E("mud", "Mud Room"), E("suite", "Suite"), E("yard", "Yard")];
const ids = (p) => p.map((e) => e.frameId);

test("Demo St runs as Sam laid it out", () => {
  const out = applyWalkthrough(vision(), frames);
  assert.deepStrictEqual(ids(out), ["front", "op1", "bar", "kitchen", "cooktop", "op2", "op3", "dining", "door", "mud", "suite", "yard"]);
  assert.deepStrictEqual(ids(out.filter((e) => e.openPlanTour)), ["op1", "bar", "kitchen", "cooktop", "op2", "op3", "dining", "door"]);
  assert.deepStrictEqual(out.map((e) => e.position), out.map((_, i) => i + 1));
});

test("the recorded source photo beats what Vision matched", () => {
  const plan = vision(); plan[3].heroParentId = "op3";
  assert.strictEqual(ids(applyWalkthrough(plan, frames))[2], "bar");
});

test("a separate room, a bedroom and the first and last photos stay where they are", () => {
  const plan = vision();
  plan[7].partOfOpenPlan = null;                  // dining judged a separate room
  plan[10].partOfOpenPlan = "op1";                // a bedroom is never part of the open plan
  const out = ids(applyWalkthrough(plan, frames));
  assert.strictEqual(out[0], "front");
  assert.strictEqual(out.at(-1), "yard");
  assert.deepStrictEqual(out.slice(-5), ["dining", "door", "mud", "suite", "yard"]);
});

test("with no Open Plan photo the order is unchanged", () => {
  const plain = [E("front", "Front"), E("kitchen", "Kitchen"), E("mud", "Mud"), E("yard", "Yard")];
  assert.deepStrictEqual(ids(applyWalkthrough(plain, frames)), ids(plain));
  assert.ok(!applyWalkthrough(plain, frames).some((e) => e.openPlanTour));
});

test("the script writer treats the walkthrough as one group", () => {
  const out = applyWalkthrough(vision(), frames);
  const label = new Map(frames.map((f) => [f.frameId, f]));
  const scenes = writer.cleanScenes(out.map((e) => ({ url: e.frameId, seconds: 6, room: label.get(e.frameId).userProvidedRoomLabel,
    hero: !!label.get(e.frameId).isHeroShot, tour: !!e.openPlanTour })));
  const groups = writer.plan(scenes);
  assert.deepStrictEqual(groups.map((g) => g.images.length), [1, 8, 1, 1, 1]);
});

test("zones are read from the saved name and told to Vision", () => {
  assert.deepStrictEqual(zonesIn("Open Plan (Dining / Living)"), ["dining", "living"]);
  assert.deepStrictEqual(zonesIn("Kitchen"), []);
  assert.match(frameNote(F("x", "Open Plan (Kitchen / Dining)")), /kitchen, dining/);
  assert.match(frameNote(frames[3]), /cut from Frame ID op1/);
});

test("a Hero Shot with no recorded source follows its parent when the parent moves", () => {
  const unrecorded = frames.map((f) => (f.frameId === "door" ? { ...f, parentRoomLabel: "Dining Zone (Informal / Breakfast Nook)" } : f));
  const plan = vision(); plan[8].heroParentId = null;
  const out = ids(applyWalkthrough(plan, unrecorded));
  assert.deepStrictEqual(out.slice(out.indexOf("dining"), out.indexOf("dining") + 2), ["dining", "door"]);
});

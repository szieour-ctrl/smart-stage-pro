// lib/walkthrough-order.js — demo account only (Sam, Jan 1, 2027). The Open Plan views are the parents: they run as a
// walkthrough, each followed by its Hero Shots and then by the single rooms it shows. A Hero Shot always follows the
// photo it was cut from. Vision says what each view shows; this file does the placing.
"use strict";

const OPEN = /open[ -]?(plan|concept)|great room/i;
// Only a room that can be part of an open plan is ever moved next to a view.
const PART = /kitchen|dining|breakfast|nook|living|family|flex|office|den\b/i;
// Words that name a room. A label without one ("Professional Photography") says nothing, so what Vision saw is used.
const NAMED = /kitchen|dining|breakfast|nook|living|family|flex|office|den\b|bed|suite|bath|closet|mud|laundry|garage|hall|entry|foyer|exterior|yard|patio|porch|pool|garden|view/i;
const ZONES = [["kitchen", /kitchen/i], ["dining", /dining/i], ["living", /living|family/i], ["flex", /flex/i]];

const labelOf = (f) => String((f && f.userProvidedRoomLabel) || "");
const roomName = (f, e) => (NAMED.test(labelOf(f)) ? labelOf(f) : String((e && e.roomType) || ""));
// "dining", "kitchen"… for a room that can be part of an open plan, otherwise "".
const partName = (name) => { const m = PART.exec(name); return m ? (ZONES.find(([, re]) => re.test(m[0])) || [/breakfast|nook/i.test(m[0]) ? "dining" : m[0].toLowerCase()])[0] : ""; };
const isView = (f) => !!f && !f.isHeroShot && OPEN.test(labelOf(f));
// The zones written into a label such as "Open Plan (Kitchen / Dining)".
function zonesIn(label) {
  const inside = /\(([^)]*)\)/.exec(String(label || ""));
  return inside && OPEN.test(label) ? ZONES.filter(([, re]) => re.test(inside[1])).map(([z]) => z) : [];
}

const PROMPT = `

## Open Plan walkthrough — this OVERRIDES ordering categories 2 and 3 and hard constraints 2 and 3 above
- The Open Plan views are the parents of the main living space. Order them as a walkthrough that progresses through the space, so narration can move forward without repeating. Compare furnishings, fixtures, cabinets, counters, appliances, chandeliers and windows to work out which photos show the same space.
- A single-room photo (kitchen, dining, living room, flex) that shows part of that same open plan belongs right after the one Open Plan view that features it most. When two views feature it equally, use the earlier one. A separate room, such as a formal dining room with different furnishings, does not belong to any view.
- A HERO SHOT belongs right after the exact photo it was cut from.
- Only a photo labeled Open Plan is a view. Every other photo, including one whose label names no room, is a single-room photo: judge it by its main subject, even when other rooms show beyond it, and always give its room in "roomType".
- Zones written in a label are the subscriber's hint and can be incomplete or too broad; what the photo shows decides.
Add these two fields to EVERY object in your JSON array:
- "partOfOpenPlan": for a single-room photo that is part of the open plan, the Frame ID of that Open Plan view; otherwise null.
- "heroParentId": for a HERO SHOT, the Frame ID of the photo it was cut from; otherwise null.`;

// What Vision is told about one frame beyond its label.
function frameNote(f) {
  const zones = (Array.isArray(f.openPlanZones) && f.openPlanZones.length ? f.openPlanZones : zonesIn(labelOf(f))).join(", ");
  return (zones && isView(f) ? ` Zones the subscriber selected: ${zones}.` : "")
    + (f.isHeroShot && f.parentPhotoId ? ` This Hero Shot was cut from Frame ID ${f.parentPhotoId}.` : "");
}

// Re-places an ordered plan. The first and last photos never move. Nothing is added or dropped.
function applyWalkthrough(plan, frames) {
  const byId = new Map(frames.map((f) => [f.frameId, f]));
  const movable = plan.slice(1, -1);
  const inPlan = new Map(plan.map((e) => [e.frameId, e]));
  const frameOf = (e) => byId.get(e && e.frameId);

  // A Hero Shot's parent: the recorded source photo first, then what Vision matched.
  const heroOf = new Map();
  for (const e of movable) {
    const f = frameOf(e);
    if (!f || !f.isHeroShot) continue;
    // Last resort for a Hero Shot saved with no source photo: the last photo carrying its parent's room name.
    const rooms = movable.filter((x) => frameOf(x) && !frameOf(x).isHeroShot);
    const named = frameOf(rooms.filter((x) => f.parentRoomLabel && labelOf(frameOf(x)) === f.parentRoomLabel).pop()
      // …or, for an unlabeled photo, the one Vision saw as that room.
      || rooms.filter((x) => partName(String(f.parentRoomLabel || "")) && !isView(frameOf(x)) && partName(roomName(frameOf(x), x)) === partName(String(f.parentRoomLabel))).pop() || {});
    const parent = [f.parentPhotoId, e.heroParentId, named && named.frameId].find((id) => id && inPlan.has(id) && byId.get(id) && !byId.get(id).isHeroShot);
    if (parent) heroOf.set(e.frameId, parent);
  }

  // Single rooms that are part of the open plan. Photos of one room stay together behind the same view.
  const attached = new Map(), roomView = new Map();
  for (const e of movable) {
    const f = frameOf(e);
    const room = f && !f.isHeroShot && !isView(f) ? partName(roomName(f, e)) : "";
    if (!room) continue;
    const view = e.partOfOpenPlan;
    if (!view || !isView(byId.get(view)) || !inPlan.has(view)) continue;
    if (!roomView.has(room)) roomView.set(room, view);
    attached.set(e.frameId, roomView.get(room));
  }

  const heroesOf = (id) => plan.filter((e) => heroOf.get(e.frameId) === id);
  const withHeroes = (e) => [e, ...heroesOf(e.frameId)];
  const views = movable.filter((e) => isView(frameOf(e)));
  const bookendViews = [plan[0], plan[plan.length - 1]].filter((e) => e && isView(frameOf(e))).map((e) => e.frameId);
  const block = [];
  for (const view of views) {
    block.push(...withHeroes(view));
    plan.filter((e) => attached.get(e.frameId) === view.frameId).forEach((e) => block.push(...withHeroes(e)));
  }
  // A view that is the opening or closing photo keeps its place; its rooms follow the other views in their own order.
  for (const [id, view] of attached) if (bookendViews.includes(view)) attached.delete(id);
  const tour = new Set(block.map((e) => e.frameId));

  const out = [];
  let placed = false;
  for (const e of plan) {
    if (heroOf.has(e.frameId) || attached.has(e.frameId)) continue;
    if (tour.has(e.frameId)) {
      if (!placed) { out.push(...block); placed = true; }
      continue;
    }
    out.push(...withHeroes(e));
  }
  // The script writer reads these photos as one continuous tour when a view brought a room or Hero Shot with it.
  const joined = block.length > views.length;
  return out.map((e, i) => ({ ...e, position: i + 1, ...(joined && tour.has(e.frameId) ? { openPlanTour: true } : {}) }));
}

module.exports = { applyWalkthrough, zonesIn, frameNote, PROMPT };

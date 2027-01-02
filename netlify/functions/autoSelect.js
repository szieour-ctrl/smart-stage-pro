// autoSelect.js — Claude Vision auto-selection: room order, grouping, and
// motion preset for every frame in a video job.
//
// BACKGROUND (July 21, 2026 design conversation): today, a user builds a
// video by hand-picking room order and a motion preset per frame with no
// guidance on which presets actually suit which rooms, and no visibility
// into which frames are free (pool-covered) vs. billable until the quote
// screen. This module replaces that blind process with a single Claude
// Vision call that proposes a strong, free default — the user can still
// override anything, but overriding is now an informed, deliberate choice
// instead of the *only* option.
//
// THIS FILE ONLY PRODUCES AND VALIDATES THE PLAN. It does not call
// ltxMotion.js/klingMotion.js's actual render functions, and it does not
// touch billing/quote code — those are separate integration passes.
//
// ── THE RULES THIS ENCODES (all decided across the July 21 conversation) ──
//
// 1. ORDERING: natural walkthrough flow. Two hard constraints, not
//    negotiable by Claude: (a) a real vacant/staged pair must stay
//    adjacent to itself — it's one room, shown twice; (b) multiple photos
//    Claude judges to be the SAME physical room must stay grouped
//    together, because narration (narrationGen.js's groupContiguousByRoom)
//    narrates one contiguous room-label run as a single segment. Two
//    physically different rooms of the same TYPE (e.g. a primary bedroom
//    in a main house and a casita) must NOT share a group.
//
// 2. GROUPING KEY vs. ROOM TYPE: roomType is a category ("primary_bedroom").
//    roomGroup is the actual grouping/narration key — identical across
//    every frame Claude judges to be the same physical room, distinct
//    otherwise. This is what narrationGen.js's groupContiguousByRoom keys
//    off of (frame.roomLabel in that file). The existing manual "another
//    view of X" UI control is NOT retired by this feature — it remains a
//    user override for when Claude's same-room-vs-different-room judgment
//    is wrong (a real, fallible visual call). Intra-group PLAYBACK order
//    (groupOrder) is separate again, freely user-editable, no cost/warning
//    ever attached — it's cosmetic sequencing within an already-decided
//    group, not a narration or billing decision.
//
// 3. BOOKENDS (position 1 and the last position) — Claude's DEFAULT output
//    for these two positions must be free:
//      - Position 1: Ken Burns, Front Exterior content preferred if
//        available (pull_back, approximating a drone boom-up).
//      - Last position: Ken Burns Exterior by default. EXCEPTION — if
//        narration is OFF for this video AND a real Exterior Enhancement
//        pair (a vacant+staged exterior pair the user already built in
//        Smart Stage PRO) exists and was selected, the free default
//        becomes the Kling exterior transformation on that pair instead
//        (still free, still the default — not an override). The logic:
//        the user already did real work creating that pair in PRO: PRO
//        PLUS rewards that by making the strongest closer free when it's
//        available and there's no narration-padding cost concern.
//    Both bookends run at the plain 6s floor either way (no narration
//    padding ever applies to a Ken Burns clip, and the Kling exterior
//    exception only fires when narration is off in the first place).
//    THIS MODULE ENFORCES THESE TWO DEFAULTS IN CODE — it does not trust
//    Claude's own compliance, same reasoning as every other scope-
//    enforcement function in this codebase (isStandaloneEligible,
//    enforceLtxScopeRules, klingMotion.js's enforceScopeRules): if Claude's
//    plan violates the bookend default, this module force-corrects it
//    before returning, rather than surfacing a bad plan or crashing.
//
// 4. OVERRIDE COST/WARNING (NOT built in this file — frontend/quote-engine
//    work, later pass): once a user overrides ANY frame away from what
//    this module proposed — bookend or not — that's always a real cost
//    (pool frame becomes billable, or a bookend override adds real
//    padding-driven infra cost) and always surfaces a risk warning built
//    from THIS frame's own `reasoning` field, compared against the
//    preset's `safeWhen` criteria. This file's job ends at producing the
//    plan and each frame's reasoning text — the warning UI quotes that
//    reasoning back to the user verbatim when they override.
//
// 5. STRUCTURE DECISION: for any frame with a real vacant/staged pair,
//    Claude also decides whether it's worth the Room Reveal treatment
//    (opener/wipe/continuation) or should just play as a plain generic
//    Kling transformation — not every available pair should default to
//    Room Reveal just because the photos exist.

const https = require("https");
const motionElig = require("./lib/motion-eligibility");

const walk = require("./lib/walkthrough-order");
const MODEL = "claude-sonnet-4-6";
// CHANGED (this session — real bug, strongly suspected root cause: a
// 13-photo listing failed after the background function ran a full 80s
// (nowhere near its own 900s ceiling, so this isn't a timeout — the
// failure is inside the Claude call/JSON parsing itself). This was
// flagged as an unconfirmed risk from the very first handoff: MAX_TOKENS
// was never stress-tested against a large listing. 13 frames' worth of
// "one or two sentences" of reasoning each (verbose in every real test
// so far) plausibly exceeded 4096 output tokens, truncating the JSON
// mid-response — extractJsonArray throws cleanly on that (no closing "]"
// found), which is exactly the fail-open path this went down. Raised
// with real headroom rather than a minimal bump, plus the reasoning field
// itself is now tightened (see its schema comment below) so per-frame
// cost scales better as listings approach the real max frame count.
const MAX_TOKENS = 16000; // about 300 tokens per photo, up to 30 photos

// ── LOCAL, DUPLICATED PRESET LISTS ──────────────────────────────────────
// CORRECTED (July 21, 2026): an earlier draft of this file did
// `require("./ltxMotion")` and `require("./klingMotion")` to reuse their
// real scope-enforcement functions (isStandaloneEligible,
// enforceLtxScopeRules, enforceScopeRules). That's impossible as written —
// this module has to run as a NETLIFY function (smart-stage-pro repo),
// since it needs to produce a plan BEFORE the quote screen, using only the
// remote Cloudinary URLs the frontend already has — nothing local exists
// at that point. ltxMotion.js/klingMotion.js live in a completely
// different repo and deployment (Railway, smart-stage-pro-plus-render).
// Cross-repo require() isn't just impractical here, it's not possible —
// different filesystems entirely.
//
// This is NOT a gap that needs filling by duplicating that enforcement
// logic here. Railway's renderPipeline.js ALREADY runs isStandaloneEligible/
// enforceLtxScopeRules/enforceScopeRules on every single frame at render
// time, completely independent of whether the preset came from
// auto-selection or a manual user click — that's the existing, proven
// safety net, and it stays the authoritative one. Duplicating full scope
// enforcement into a second repo would only create a second copy that can
// drift out of sync with the real one — exactly the failure mode that
// caused the klingMotion.js/assemble.js mixup earlier this session.
//
// What IS kept here, deliberately minimal: just the preset NAME lists, for
// an early, cheap sanity check (catch an obviously-invalid preset key
// before it round-trips all the way to Railway) — not the actual
// eligibility/scope rules themselves. These are small, low-churn lists;
// if ltxMotion.js's real list changes, this one needs a matching update —
// flagged here explicitly so that's not forgotten.
const VALID_LTX_PRESETS = new Set([
  "cinematic_push", "rack_focus", "luxury_drift", "architectural_glide",
  "corner_to_corner_drift", "floating_camera_drift", "parallax_push",
  "pan_zoom_reveal", "orbit_arc", "crane_up", "crane_down",
  "living_room_ambient", "fireplace_flicker", "water_motion", "outdoor_breeze",
]);

// NEW (this session — real bug found via a live frontend crash: "Cannot
// read properties of undefined (reading 'allowedEndMotions')"). The three
// valid Room Reveal identity keys — matches REVEAL_PRESETS' keys exactly
// in build-video-demo.html and assemble.js. Unlike motionPreset/
// klingMotionPreset below, revealPreset was never sanity-checked here at
// all — if Claude's JSON output for revealPreset ever deviated even
// slightly from one of these three exact strings (casing, using the label
// instead of the key, anything), nothing caught it before it reached the
// frontend, where REVEAL_PRESETS[badValue] resolves to undefined and
// renderRevealPresetControls() crashes immediately trying to read
// .allowedEndMotions off it — taking down the ENTIRE motion-assignment
// step with it, since that crash happens mid-way through a single
// frames.map() call whose failure aborts everything after it in the same
// render function (format row, audio dropdowns included). Same failure
// SHAPE as the luxury_parallax bug documented in KEN_BURNS_PRESETS'
// comment in build-video-demo.html — different missing validation, same
// "don't trust the model's compliance" lesson.
const VALID_REVEAL_PRESETS = new Set(["classic_reveal", "luxury_drift", "cinematic_reveal"]);

// NEW (this session — real bug, not a prompt-wording issue: Claude was
// NEVER given a field to choose a Room Reveal's end motion at all. It was
// 100% computed client-side (build-video-demo.html's
// defaultEndMotionForEngine) as "whichever motion is first in the allowed
// list for this preset+engine" — a fixed, deterministic default with zero
// visual judgment involved, which is exactly why it was always push_in
// for classic/cinematic reveal and always drift for luxury_drift,
// regardless of what the STAGED photo actually showed. Mirrors
// build-video-demo.html's REVEAL_PRESETS[key].allowedEndMotions arrays
// EXACTLY — kept in sync manually (two different runtimes, no shared
// import path) rather than computed differently in each place. Used to
// validate Claude's new revealEndMotion pick below.
// COMPOUND_END_MOTIONS — the 11 compound Ken Burns presets, added to every
// Reveal identity's list below (Sam's call: available for Luxury Drift too,
// overriding its earlier push/tilt exclusion for these NEW names
// specifically — Luxury Drift's existing atomic exclusion of push_in/
// tilt_up/tilt_down is otherwise UNCHANGED, only the 11 new keys are added).
const COMPOUND_END_MOTIONS = [
  "soft_push_float_push", "soft_push_float_diagonal",
  "soft_push_float_push_diagonal", "soft_push_float_gentle_diagonal",
  "soft_push_float_strong_push",
  "push_tilt_up", "push_tilt_down",
  "push_pan_left", "push_pan_right",
  "pan_left_push", "pan_right_push",
  // Oct 18, 2026 (Sam's request) — pull-back + pan family. Ken Burns only:
  // these are real-photo moves; an AI Motion pull-back or pan would have to
  // invent the room beyond the photo, so they are never mapped to Kling.
  "pull_back_pan_left", "pull_back_pan_right",
  "pan_left_pull_back", "pan_right_pull_back",
];

const REVEAL_PRESET_END_MOTIONS = {
  classic_reveal: [
    "push_in", "pull_back", "float_pull_back", "pan_left", "pan_right", "tilt_up", "tilt_down", "drift", "float", "luxury_parallax",
    ...COMPOUND_END_MOTIONS,
    "cinematic_push", "luxury_drift", "floating_camera_drift", "architectural_glide", "corner_to_corner_drift",
    "orbit_arc", "rack_focus", "drone_boom_up", "crane_up", "crane_down", "parallax_push", "pan_zoom_reveal",
    "living_room_ambient", "fireplace_flicker", "water_motion", "outdoor_breeze",
  ],
  luxury_drift: [
    "drift", "float_pull_back", "pan_left", "pan_right", "float", "luxury_parallax",
    ...COMPOUND_END_MOTIONS,
    "luxury_drift", "floating_camera_drift", "architectural_glide", "corner_to_corner_drift",
    "orbit_arc", "drone_boom_up", "crane_up", "crane_down", "pan_zoom_reveal",
    "living_room_ambient", "fireplace_flicker", "water_motion", "outdoor_breeze",
  ],
  cinematic_reveal: [
    "push_in", "pull_back", "float_pull_back", "pan_left", "pan_right", "tilt_up", "tilt_down", "drift", "float", "luxury_parallax",
    ...COMPOUND_END_MOTIONS,
    "cinematic_push", "luxury_drift", "floating_camera_drift", "architectural_glide", "corner_to_corner_drift",
    "orbit_arc", "rack_focus", "drone_boom_up", "crane_up", "crane_down", "parallax_push", "pan_zoom_reveal",
    "living_room_ambient", "fireplace_flicker", "water_motion", "outdoor_breeze",
  ],
};

// Returns the subset of a reveal preset's allowed end motions that
// actually belong to the requested engine's vocabulary — Ken Burns names
// for "ken_burns", real LTX preset names for "ltx". Computed from
// REVEAL_PRESET_END_MOTIONS + VALID_LTX_PRESETS rather than hand-copied a
// third time, so the two can't drift apart from each other. This is the
// real "8 movements" Sam's referring to, for classic_reveal/
// cinematic_reveal's Ken-Burns-filtered subset specifically.
function endMotionsForEngine(revealPreset, engine) {
  const all = REVEAL_PRESET_END_MOTIONS[revealPreset] || [];
  return all.filter((key) => (engine === "ltx" ? VALID_LTX_PRESETS.has(key) : !VALID_LTX_PRESETS.has(key)));
}

// NEW (this session — Sam's rule, confirmed explicitly): the subscriber's
// plan includes automatic AI Motion for at most this many frames per
// video, REGARDLESS of how many real vacant/staged pairs exist or how
// many the pool could technically still cover. This is a plan-inclusion
// limit, not the same thing as the monthly pool balance (kling_motion_
// usage) — the real cap applied is whichever is SMALLER: this constant,
// or however many pool frames the subscriber actually has left this
// period. Counts EVERY AI-motion-consuming pick uniformly — standalone
// AI Motion (ltx), standalone AI Transformations (kling), and a Room
// Reveal's continuation running under either engine — including the two
// bookend positions, since those draw from the exact same pool/plan
// allotment as any other frame, not a separate budget.
// UPDATED (Sep 11, 2026, Sam's explicit call, same change as
// video-job.js's MONTHLY_KLING_ALLOTMENT 15/36/120 → 10/24/80): included
// AI Motion frames per video drops from 3 to 2. The monthly pool totals
// were derived directly from this number (2 × each tier's video cap), so
// this constant and the pool totals have to move together or the two
// would silently disagree about how many frames a video is actually
// entitled to.
const MAX_AUTO_SELECTED_AI_MOTION_FRAMES = 2;

// Ken Burns presets Claude may select for a "ken_burns" engine frame — the
// user-selectable subset of motionPresets.js's VALID_PRESETS. Excludes
// "luxury_parallax" (Kling-continuation-only, never a standalone pick) and
// "soft_hold"/"restrained_push" (Room Reveal opener-only, set automatically
// by the reveal machinery itself, never chosen directly here).
const KEN_BURNS_SELECTABLE_PRESETS = new Set([
  "push_in", "pull_back", "pan_left", "pan_right",
  "tilt_up", "tilt_down", "drift", "pan_zoom", "float", "static",
]);

// Compound Ken Burns presets (added [DATE] — promoted from R&D, real
// motionRenderer.py curves as of the same date). Each is a single 2-3
// phase move whose DOMINANT phase (the final beat, or the second of a
// two-phase preset) reads as the same visual anchor as its atomic
// counterpart below — that mapping is what buildSystemPrompt's compound
// guidance is built on, so keep this comment in sync with that text if
// either changes.
//
// Deliberately a SEPARATE set from KEN_BURNS_SELECTABLE_PRESETS, not
// merged into it: room-tier eligibility (see buildSystemPrompt) differs
// between the atomic and compound families, and validateAndSanitizePlan
// needs to check "is this a legal Ken Burns pick at all" independently of
// "which family does it belong to" — merging them here would lose that
// distinction downstream.
const COMPOUND_KEN_BURNS_PRESETS = new Set([
  "soft_push_float_push", "soft_push_float_diagonal",
  "soft_push_float_push_diagonal", "soft_push_float_gentle_diagonal",
  "soft_push_float_strong_push",
  "push_tilt_up", "push_tilt_down",
  "push_pan_left", "push_pan_right",
  "pan_left_push", "pan_right_push",
  // Oct 18, 2026 (Sam's request) — pull-back + pan family. Ken Burns only:
  // these are real-photo moves; an AI Motion pull-back or pan would have to
  // invent the room beyond the photo, so they are never mapped to Kling.
  "pull_back_pan_left", "pull_back_pan_right",
  "pan_left_pull_back", "pan_right_pull_back",
  // Added [DATE], Sam's design — Float, then a full pull-back settle.
  // Resolves to pull_back's own anchor (see mapping comment below), not
  // one of the push_in/drift/tilt/pan anchors the other 11 use.
  "float_pull_back",
]);

// Dominant-anchor mapping — each compound resolves to the SAME visual
// anchor as one of the atomic presets (Sam's rule: the final ramp / second
// motion is what a compound "reads as"). Used only to build the prompt
// text below; not consulted at validation time.
//   push_in anchor      → soft_push_float_push, soft_push_float_strong_push,
//                          pan_left_push, pan_right_push
//   drift anchor        → soft_push_float_diagonal, soft_push_float_push_diagonal,
//                          soft_push_float_gentle_diagonal
//   tilt_up anchor      → push_tilt_up
//   tilt_down anchor    → push_tilt_down
//   pan_left anchor     → push_pan_left
//   pan_right anchor    → push_pan_right
//   pull_back anchor    → float_pull_back (a floating settle before the
//                         same open-reveal anchor pull_back itself uses),
//                         pull_back_pan_left/right, pan_left/right_pull_back
//                         (open the room, with a sideways travel toward the
//                         side that has more to show)

// Every Ken Burns pick Claude may legally make (atomic + compound) — used
// for validateAndSanitizePlan's ken_burns check below, so a compound pick
// doesn't get incorrectly cleared as "not a real preset name."
const KEN_BURNS_ALL_SELECTABLE_PRESETS = new Set([
  ...KEN_BURNS_SELECTABLE_PRESETS,
  ...COMPOUND_KEN_BURNS_PRESETS,
]);

// The AI Motion keys the builder's dropdown offers for this photo (the page
// sends them as aiMotionOptions). Falls back to the full list if absent.
function aiMotionChoices(frame) {
  const sent = Array.isArray(frame && frame.aiMotionOptions) ? frame.aiMotionOptions : null;
  return sent ? sent.filter((key) => VALID_LTX_PRESETS.has(key)) : [...VALID_LTX_PRESETS];
}

// ── SYSTEM PROMPT ──────────────────────────────────────────────────────
// Kept as a template function (not a flat string) because the bookend
// section genuinely depends on narrationEnabled/hasExteriorEnhancement —
// see rule 3 above. Everything else is static.
function buildSystemPrompt({ narrationEnabled, hasExteriorEnhancement, aiMotionCap }) {
  // Compound Ken Burns guidance (added [DATE]) — shared between the
  // Room Reveal continuation branch and the standalone branch below,
  // since Sam confirmed these are available in both contexts identically.
  // Anchor mapping matches COMPOUND_KEN_BURNS_PRESETS's header comment
  // exactly — keep the two in sync if either changes. Room-tier list
  // reuses the SAME category structure as the Ordering section above
  // (front exterior / Open Plan / hero living spaces / Office-Flex /
  // Primary Bedroom+Bath / closing exterior = compound-eligible;
  // secondary bedrooms, secondary bathrooms, utility/laundry = never).
  const compoundKenBurnsGuidance = `    Ken Burns also offers COMPOUND presets — two or three motion phases in one continuous shot, ending on the same visual anchor as an atomic preset above but with more presence. Resolve by anchor: push_in anchor → soft_push_float_push (reserve soft_push_float_strong_push for the single most dramatic room in this listing, not a repeatable default) or pan_left_push / pan_right_push (when the room's strongest sightline enters from a pan before landing on the anchor); drift anchor → soft_push_float_diagonal, soft_push_float_push_diagonal, or soft_push_float_gentle_diagonal, scaled to how dramatic the diagonal actually is; tilt_up anchor → push_tilt_up; tilt_down anchor → push_tilt_down; pan_left anchor → push_pan_left; pan_right anchor → push_pan_right; pull_back anchor (a wide, open reveal — great rooms, open-plan living spaces, large primary suites) → float_pull_back, which adds a brief floating settle before the same pull-back-and-open feel. Pull-back pans: pull_back_pan_left / pull_back_pan_right (start tight, open the room, then travel sideways) and pan_left_pull_back / pan_right_pull_back (travel sideways, then open to the full room) suit wide open-plan rooms where one side holds more of the space (kitchen, dining, next room, window wall) — pan toward the side with MORE to reveal. pan_left means the camera travels toward the LEFT of the photo, pan_right toward the RIGHT.
    Compounds are reserved for rooms that can carry the extra motion: front exterior, Open Plan/multi-room lifestyle spaces, Kitchen/Living/Dining and other hero spaces, Office/Flex, Primary Bedroom, Primary Bathroom, and the single strongest closing exterior/backyard shot — the same category tier used in the Ordering section above. Never use a compound for a secondary bedroom, secondary bathroom, or utility/laundry room — the plain atomic preset for that same anchor is the better, calmer choice there, every time. If a room doesn't clearly fall in a compound-eligible category, default to the atomic preset.`;

  return `You are planning the shot order and camera motion for a real estate walkthrough video. You will see every staged photo for this listing, one at a time, each labeled with a frame ID. Some frames have a real vacant/before photo of the same room available — those will be marked explicitly.

## Your job, per frame
For each photo, identify:
- roomType: a plain category (e.g. "kitchen", "primary_bedroom", "exterior_front", "exterior_backyard").
- roomGroup: a grouping key. Set this IDENTICALLY across every frame you judge to be the SAME physical room (e.g. three angles of one kitchen), and DIFFERENTLY for two rooms that merely share a type (e.g. a primary bedroom in a main house vs. a casita — same roomType, must NOT share roomGroup). Getting this right matters: frames sharing a roomGroup get narrated as one continuous segment, so a wrong merge or wrong split directly breaks the narration script.
- visualAnchor: the single clearest visual feature a camera-motion preset could key off — an island, a fireplace, a chandelier, a hallway sightline, a rug, whatever is genuinely the most prominent thing in this specific photo. Be concrete and specific, not generic.

## Ordering
Produce a natural walkthrough sequence, following this category priority — front exterior first, then the home's strongest lifestyle/hero spaces, then private spaces, then the closing exterior shot:
1. Exterior front (if present).
2. Open Plan / multi-room lifestyle spaces — these lead the interior tour, before any single room.
3. Kitchen, Living Room, Dining Room, and other hero living/lifestyle spaces.
4. Office / Flex / other specialty spaces.
5. Primary Bedroom, then Primary Bathroom.
6. Secondary Bedrooms, then Secondary Bathrooms / Utility.
7. Strongest available exterior/backyard shot, last.
This category order is a hard constraint, same weight as the two below it — categories 2-6 must not interleave (e.g. Office must never land after a bedroom just because a bedroom photo "felt" like it belonged earlier; category 4 always precedes category 5 and 6, full stop). Your judgment applies WITHIN a category only — deciding which specific photo leads when a category has several (e.g. which of two hero living-space shots goes first), never whether a category as a whole jumps the queue. Two further hard constraints:
1. A real vacant/staged pair must stay adjacent to itself.
2. Frames sharing a roomGroup must stay contiguous — never split a room's photos apart with a different room in between.
3. A frame marked HERO SHOT in its notes is a detail crop of an existing room, not a new room. Set its roomGroup to match the parent room's roomGroup and place it immediately adjacent to that room's own frame(s) — treat it as a supporting cutaway within that room's segment, not a new stop on the tour. (A deterministic pass after your plan is generated will correct roomGroup for these automatically if you miss it, but getting placement/order right yourself keeps the video from re-shuffling frames it didn't expect.)

## Structure and motion, per frame
First decide structure:
- If a frame has a real vacant/before pair: this frame should almost always be Room Reveal, not a plain transformation. This isn't primarily a stylistic choice — the brief unstaged frame plus the "Virtually Staged" wipe satisfies a real digital-alteration disclosure, the video equivalent of the original-adjacent-to-staged requirement California law, NAR, and MLS associations already require for photos. A real pair playing as an undisclosed plain transformation is the outcome to avoid, not the default. Reserve plain "standalone" transformation for a pair ONLY in a genuine edge case — e.g. a near-duplicate angle of a room that already got its own Room Reveal elsewhere in this listing, where a second reveal of the same room would feel redundant. Room Reveal is the default; skipping it is the rare exception, not the other way around.
  - Pick one of "classic_reveal", "luxury_drift", "cinematic_reveal" — and VARY this choice across the different Room Reveal frames in this listing rather than repeating the same one throughout. Judge these as a set that will be watched in sequence, not scored independently; a listing where every reveal uses the same preset reads as repetitive even if each individual pick was defensible on its own.
  - Pick the continuation engine: "ken_burns" (free, deterministic) or "ltx" (real AI Motion, billable — subject to the frame budget below). Most reveals should continue on Ken Burns; reserve the LTX continuation for the handful of frames that most deserve the paid upgrade.
  - Pick revealEndMotion by reading the STAGED (after) photo's own visual content — the SAME anchor-matching judgment you'd use for a standalone pick below, not a generic "whatever this preset defaults to" choice. This matters: leaving it to a fixed per-preset default is the exact bug that made every Classic/Cinematic Reveal end on push_in and every Luxury Drift end on drift regardless of what the room actually looked like — the point of this field is that it varies with the photo.
    - If the continuation engine is "ken_burns": match the STAGED photo's real anchor the same way as a standalone Ken Burns pick — real ceiling/chandelier/fan detail → tilt_up; a hero floor/rug/tilework → tilt_down; a strong lateral sightline (hallway, counter run) → pan_left or pan_right; a corner-to-window or corner-to-patio diagonal → drift; a wide MLS-style shot with no obvious directional feature → float or pan_zoom; a room where stillness reads better than any motion → static; a genuinely high-end/luxury finish → luxury_parallax.
${compoundKenBurnsGuidance}
    Only pick from: ${[...KEN_BURNS_SELECTABLE_PRESETS, ...COMPOUND_KEN_BURNS_PRESETS].join(", ")}, luxury_parallax.
    - If the continuation engine is "ltx": pick a specific LTX preset key whose real-world use case genuinely matches the STAGED photo, same judgment as a standalone LTX pick. Only pick from the AI Motion choices listed under that photo.
    - VARY this choice across the different Room Reveal frames in this listing, same reasoning as the reveal preset itself above — judge these as a set watched in sequence, not scored independently.
  - If truly not Room Reveal (the rare edge-case exception above): engine is "kling", klingMotionPreset is null (this resolves to the generic interior or exterior transformation automatically — do not invent a preset name here).
- If no pair at all (a single image with nothing to disclose): decide "ken_burns" or "ltx", picking the specific best-matching motion the same way as always.
  - If "ltx": pick a specific preset key whose real-world use case genuinely matches what you see in THIS photo — do not default everything to the same preset. Only pick from the AI Motion choices listed under that photo, and always name one in motionPreset.
  - If "ken_burns": pick a specific preset key matching the visual anchor — do not default everything to the same generic move. Match the anchor to the motion: real ceiling/chandelier/fan detail → tilt_up; a hero floor/rug/tilework → tilt_down; a strong lateral sightline (hallway, counter run) → pan_left or pan_right; a corner-to-window or corner-to-patio diagonal → drift; a wide MLS-style shot with no obvious directional feature → float or pan_zoom; a room where stillness reads better than any motion → static.
${compoundKenBurnsGuidance}
    Only pick from: ${[...KEN_BURNS_SELECTABLE_PRESETS, ...COMPOUND_KEN_BURNS_PRESETS].join(", ")}.

## Bookend rule — position 1 and the last position
${narrationEnabled
  ? `Narration is ON for this video. Position 1 MUST be Ken Burns (prefer Front Exterior content, pull_back motion, if a front exterior photo exists). The LAST position MUST be Ken Burns Exterior (prefer a backyard/exterior photo). Do not select any AI Motion engine for either of these two positions under any circumstance.`
  : hasExteriorEnhancement
  ? `Narration is OFF for this video, and a real Exterior Enhancement pair (vacant+staged exterior) exists and was selected. Position 1 MUST be Ken Burns (prefer Front Exterior content, pull_back motion). The LAST position should be the Kling exterior transformation using that Exterior Enhancement pair (engine "kling", klingMotionPreset null, plain transformation — not Room Reveal) as the strongest available closer. If for some reason that pair doesn't correspond to the last frame in your chosen order, move it there.`
  : `Narration is OFF for this video, with no Exterior Enhancement pair available. Position 1 MUST be Ken Burns (prefer Front Exterior content, pull_back motion). The LAST position MUST be Ken Burns Exterior (prefer a backyard/exterior photo).`}

## AI Motion frame budget
You may select AI Motion or AI Transformations (including a Room Reveal's continuation running under either engine) for AT MOST ${aiMotionCap} frames total across this entire video — this includes the bookends if either of them lands on AI Motion under the exception rules above, not a separate allotment. This is a hard cap: the subscriber's plan only includes automatic AI Motion for ${aiMotionCap} frames per video, regardless of how many real vacant/staged pairs exist. Choose your ${aiMotionCap} STRONGEST opportunities — the frames where a real pair and a genuinely compelling visual anchor coincide — rather than assigning it to every frame that merely qualifies. Every frame you don't select for AI Motion still needs a real Ken Burns pick; don't leave weaker candidates without a placement, just place them under Ken Burns instead. A downstream system will still enforce this cap even if you exceed it, but a plan that already respects it needs no correction and better reflects your own judgment of which ${aiMotionCap} rooms deserve it most.

## Output
Return ONLY a JSON array, one object per frame, in the exact shape below. No prose before or after, no markdown fences.
[
  {
    "frameId": "...",
    "position": 1,
    "roomType": "...",
    "roomGroup": "...",
    "groupOrder": 0,
    "visualAnchor": "...",
    "structure": "standalone" | "room_reveal",
    "revealPreset": "classic_reveal" | "luxury_drift" | "cinematic_reveal" | null,
    "revealEngine": "ken_burns" | "ltx" | null,
    "revealEndMotion": "<a real Ken Burns or LTX preset key, matching whichever engine revealEngine is>" | null,
    "engine": "ken_burns" | "ltx" | "kling" | null,
    "motionPreset": "<required when structure is standalone and engine is ken_burns or ltx: a real preset key from that engine's list>" | null,
    "klingMotionPreset": null,
    "confidence": "high" | "medium-high" | "medium",
    "reasoning": "ONE concise sentence (aim for under 25 words) naming the specific visual feature that makes this choice the right (or safe) one for THIS photo. Long, multi-clause explanations cost real output budget across a full listing — say the one thing that matters, not everything you noticed. The user reads this: describe the photo in plain words and never write a preset key such as cinematic_push."
  }
]`;
}

// FIX (this session — real failure, confirmed via console: Claude's API
// rejected the request outright with "At least one of the image
// dimensions exceed max allowed size: 8000 pixels"). frame.stagedImageUrl
// points at the full Cloudinary asset — for a Final-tier image that can
// be up to 12,000px on the long edge (upscale-image.js's own
// MAX_OUTPUT_LONG_EDGE), a limit chosen for print/MLS quality with no
// awareness of Claude's separate 8000px vision ceiling. The two limits
// were never reconciled against each other until this failure surfaced.
// Fix: resize via Cloudinary's own on-the-fly URL transformation — no new
// endpoint, no re-upload, Cloudinary generates and caches the resized
// version automatically. 1568px matches Anthropic's own documented
// guidance (images beyond that are downscaled server-side before
// analysis anyway), so this isn't just squeaking under 8000px, it's the
// size Claude actually uses regardless of what's sent.
// MIGRATED (August 2026 — Cloudinary cost/dependency reduction): the
// original fix (see the still-accurate diagnosis above — Claude's 8000px
// hard limit vs. this app's up-to-12,000px Final-tier images) used
// Cloudinary's on-the-fly URL transform to resize without a real
// download. S3 has no equivalent eager-transformation engine — there's no
// URL parameter that makes S3 hand back a resized copy — so resizing now
// genuinely means downloading the bytes and processing them ourselves.
// Uses `sharp`, already a dependency in this repo for the Smart Correct/
// Oracle pipeline, so no new dependency. Sends the resized image to
// Claude as base64 (source:{type:"base64"}) instead of by URL, since
// there's no longer a URL for the RESIZED version specifically — only the
// original, oversized one.
const sharp = require("sharp");
const CLAUDE_VISION_MAX_DIM = 1568;

function downloadImageBuffer(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return downloadImageBuffer(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
        res.resume();
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    }).on("error", reject);
  });
}

async function fetchAndResizeForVision(url, maxDim) {
  const original = await downloadImageBuffer(url);
  const resized = await sharp(original)
    .resize({ width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { mediaType: "image/jpeg", base64: resized.toString("base64") };
}

// ── BUILD THE VISION MESSAGE ───────────────────────────────────────────
// Images sent by URL, NOT as local base64 files. CORRECTED (July 21, 2026)
// — an earlier draft matched narrationGen.js's local-file/base64
// convention, which is wrong for THIS module specifically. narrationGen.js
// legitimately runs on Railway, after frames are already downloaded
// locally, because it analyzes rendered clip output. Auto-selection has
// to run at a completely different point: BEFORE the quote screen, in the
// browser/Netlify layer, so the user can see the proposed plan and cost
// before committing to anything — at that point nothing exists locally
// anywhere, only the remote Cloudinary URLs the frontend already has
// (f.realUrl in build-video-demo.html). Confirmed the Anthropic Messages
// API supports `source: {type: "url", url: ...}` directly on the
// standard API (not Bedrock/Vertex, which only take base64 — irrelevant
// here since this project calls api.anthropic.com directly) — no need to
// fetch-then-base64-encode inside the function at all.
// frame.stagedImageUrl / frame.beforeImageUrl are remote URLs, not paths.
async function buildUserContent(frames, walkthrough) {
  // Fetch + resize every staged image in parallel — sequential would add
  // a real network round-trip + Sharp resize per frame on top of an
  // already timing-sensitive function (see the MAX_TOKENS comment above
  // re: a 13-photo listing already brushing against real limits).
  const resized = await Promise.all(
    frames.map((frame) => fetchAndResizeForVision(frame.stagedImageUrl, CLAUDE_VISION_MAX_DIM))
  );

  const content = [];
  content.push({
    type: "text",
    text: `Here are ${frames.length} staged photos for this listing. Frame IDs and pair information follow each image.`,
  });
  frames.forEach((frame, i) => {
    content.push({
      type: "image",
      source: { type: "base64", media_type: resized[i].mediaType, data: resized[i].base64 },
    });
    const pairNote = (frame.beforeImageUrl && !motionElig.revealIneligible(frame))
      ? `This frame HAS a real vacant/before pair available.`
      : `This frame has NO before pair — single image only.`;
    // NEW (Hero Shot B-Roll tagging) — tells Claude this frame is a detail
    // crop of an already-staged room, not a new room. This informs YOUR
    // ordering/anchor/motion judgment (place it near its parent room, treat
    // it as a cutaway, don't give it Room Reveal structure). It does NOT
    // need to get the roomGroup exactly right on its own — a deterministic
    // code pass after your plan comes back force-corrects roomGroup to
    // match the parent room whenever that parent's own frame is also in
    // this batch, using the real parentRoomLabel value, not a guess.
    const heroNote = frame.isHeroShot
      ? ` HERO SHOT: this is a detail/B-roll crop from the room "${frame.parentRoomLabel || "unknown"}" — not a separate room. Place it adjacent to that room's own frame if it's in this batch, and treat it as a supporting cutaway (never Room Reveal structure). It still needs its own complete plan entry, same as every other frame — a real, specific motionPreset chosen from its actual visual content, not a generic placeholder and not an entry you skip.`
      : "";
    content.push({
      type: "text",
      text: `Frame ID: ${frame.frameId}. ${pairNote}${frame.userProvidedRoomLabel ? ` User-provided label: "${frame.userProvidedRoomLabel}".` : ""}${heroNote}${walkthrough ? walk.frameNote(frame) : ""} AI Motion choices for this photo: ${aiMotionChoices(frame).join(", ") || "none"}.`,
    });
  });
  content.push({
    type: "text",
    text: "Now return the JSON array as instructed — order, grouping, structure, and motion for every frame.",
  });
  return content;
}

// ── ROBUST JSON EXTRACTION ──────────────────────────────────────────────
// Same fix as narrationGen.js's July 21 parse bug: never assume the whole
// trimmed response IS the array. A vision call reasoning through "is this
// the same room as frame 3 or a different one?" has even more reason to
// think out loud before answering than the narration script call did —
// don't re-learn that lesson a second time in a second file.
function extractJsonArray(text) {
  const cleaned = text.trim().replace(/^```(json)?/i, "").replace(/```$/, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`No JSON array found in auto-selection response. Raw: ${cleaned.slice(0, 500)}`);
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

// ── THE CLAUDE CALL ─────────────────────────────────────────────────────
// Raw https.request to api.anthropic.com — this codebase never uses the
// @anthropic-ai/sdk package anywhere (confirmed against narrationGen.js),
// so this matches that convention rather than introducing a new dependency.
function callClaudeVision(systemPrompt, userContent, anthropicKey) {
  return new Promise((resolve, reject) => {
    const bodyStr = JSON.stringify({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: systemPrompt,
      messages: [{ role: "user", content: userContent }],
    });

    const req = https.request({
      hostname: "api.anthropic.com",
      path: "/v1/messages",
      method: "POST",
      headers: {
        "x-api-key": anthropicKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(bodyStr),
      },
    }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(data);
          const text = parsed?.content?.find((b) => b.type === "text")?.text;
          if (!text) return reject(new Error(`Auto-selection call returned no text content: ${data.slice(0, 300)}`));
          // NEW (this session) — a 13-photo listing failed with only a
          // generic "no JSON array found" error, leaving real uncertainty
          // about whether it was actually a max_tokens truncation (raised
          // MAX_TOKENS above to fix that) or something else entirely.
          // Checking stop_reason directly removes that ambiguity for any
          // future occurrence — no more guessing from circumstantial
          // evidence (frame count, verbosity) after the fact.
          if (parsed.stop_reason === "max_tokens") {
            console.error(
              `[AUTO-SELECT] Response was cut off at max_tokens (${MAX_TOKENS}) — this WILL fail JSON parsing. If this recurs, MAX_TOKENS needs raising further or the reasoning field needs trimming more aggressively.`
            );
          }
          resolve(text);
        } catch (err) {
          reject(new Error(`Auto-selection response parse error: ${err.message}. Raw: ${data.slice(0, 500)}`));
        }
      });
    });
    req.on("error", reject);
    req.write(bodyStr);
    req.end();
  });
}

async function generateAutoSelection({ frames, narrationEnabled, hasExteriorEnhancement, anthropicKey, poolRemaining, walkthrough }) {
  if (!frames || frames.length === 0) {
    throw new Error("generateAutoSelection: no frames provided");
  }

  // NEW (this session) — effective cap is whichever is SMALLER: the
  // subscriber's plan-inclusion max (MAX_AUTO_SELECTED_AI_MOTION_FRAMES),
  // or however many pool frames they actually have left this period. If
  // poolRemaining wasn't provided (e.g. the balance lookup upstream
  // failed), fail toward the safe/conservative side — the plan max, not
  // unlimited — rather than silently assuming plenty of pool room exists.
  const aiMotionCap = Math.max(0, Math.min(
    MAX_AUTO_SELECTED_AI_MOTION_FRAMES,
    typeof poolRemaining === "number" ? poolRemaining : MAX_AUTO_SELECTED_AI_MOTION_FRAMES
  ));

  const systemPrompt = buildSystemPrompt({ narrationEnabled, hasExteriorEnhancement, aiMotionCap }) + (walkthrough ? walk.PROMPT : "");
  const userContent = await buildUserContent(frames, walkthrough);
  const text = await callClaudeVision(systemPrompt, userContent, anthropicKey);
  const plan = extractJsonArray(text);

  if (plan.length !== frames.length) {
    console.error(
      `[AUTO-SELECT MISMATCH] Claude returned ${plan.length} plan entries, expected ${frames.length}. ` +
      `enforceAutoSelectionRules will identify which frames are missing/duplicated by frameId (not array position) and backfill anything omitted with a safe Ken Burns default.`
    );
  }

  const enforced = enforceAutoSelectionRules(plan, frames, { narrationEnabled, hasExteriorEnhancement });
  // Demo account: Heroes with no matched parent keep the room-name rule; the walkthrough then places the rest.
  const byRoom = applyHeroShotGrouping(enforced, frames);
  const grouped = walkthrough ? walk.applyWalkthrough(byRoom, frames) : byRoom;
  // Re-run AFTER reordering: applyHeroShotGrouping can move array elements
  // (splice a hero shot next to its parent group), which stales the
  // `position` field every entry already has, and — in the rare case a
  // hero shot's move touched index 0 or the last index — could silently
  // undo the bookend guarantees enforceAutoSelectionRules just verified.
  // Safe to re-run: same frameIds, no duplicates/omissions introduced by
  // reordering, so dedup is a no-op here and this only renumbers position
  // + re-checks the two bookend slots against the corrected order.
  const reboundaried = enforceAutoSelectionRules(grouped, frames, { narrationEnabled, hasExteriorEnhancement });
  return enforceAiMotionPoolCap(reboundaried, aiMotionCap);
}

// ── HERO SHOT / B-ROLL GROUPING — DETERMINISTIC CORRECTION ─────────────
// Claude is asked (system prompt rule 3) to set a hero shot's roomGroup to
// match its parent room's, but this is enforced here regardless of what it
// actually did — same "loud, never silent" force-correction posture as
// enforceAutoSelectionRules above, not a duplicate of Claude's judgment.
// Ground truth is frame.parentRoomLabel — the literal room.roomName set in
// Smart Stage PRO at Generate Final time, not a Vision guess — matched
// against every OTHER frame's userProvidedRoomLabel in this same batch
// (the closest existing stable room-identity string already flowing
// through this pipeline; see build-video-demo.html's matchToRoomType()).
// If no frame in this batch carries a matching label, the hero shot has no
// parent to join here — it keeps whatever standalone roomGroup Claude gave
// it, no correction, no error logged, since that's the expected shape
// whenever a hero shot is included without its source room's own photo in
// the same video (narrationGen.js's word-budget fix handles that case).
function applyHeroShotGrouping(plan, frames) {
  const frameById = new Map(frames.map((f) => [f.frameId, f]));

  const roomGroupByLabel = new Map();
  for (const entry of plan) {
    const frame = frameById.get(entry.frameId);
    if (!frame || frame.isHeroShot) continue;
    const label = (frame.userProvidedRoomLabel || "").trim().toLowerCase();
    if (label) roomGroupByLabel.set(label, entry.roomGroup);
  }

  for (const entry of plan) {
    const frame = frameById.get(entry.frameId);
    if (!frame || !frame.isHeroShot || !frame.parentRoomLabel) continue;
    const parentGroup = roomGroupByLabel.get(frame.parentRoomLabel.trim().toLowerCase());
    if (parentGroup && entry.roomGroup !== parentGroup) {
      console.error(
        `[AUTO-SELECT] Hero shot "${entry.frameId}" (parent room "${frame.parentRoomLabel}") had roomGroup="${entry.roomGroup}" — force-correcting to match its parent's roomGroup="${parentGroup}" so narrationGen.js merges them into one segment. Deterministic from parentRoomLabel, not left to Claude's own judgment.`
      );
      entry.roomGroup = parentGroup;
    }
  }

  // FIX (real bug, Sam's report: narration described a scene prematurely,
  // sequence off by a couple clips). Correcting roomGroup's STRING value
  // above is not sufficient on its own — narrationGen.js's
  // groupContiguousByRoom() only merges CONTIGUOUS matching labels in
  // final sequence order. If Claude placed a hero shot somewhere other
  // than immediately next to its parent room's own frame(s) (nothing
  // forced it to place it there — the system prompt only asked nicely),
  // force-matching the label produces two separate, non-adjacent segments
  // that happen to share a name, not one merged segment. Claude's
  // narration call sees the same room label appear twice in its group
  // list and gets confused about what's already been described vs. what's
  // still ahead — exactly the "described prematurely, sequence off"
  // symptom. This physically moves each such hero shot to sit immediately
  // after the last frame currently in its parent's group.
  const toMove = [];
  const kept = [];
  for (const entry of plan) {
    const frame = frameById.get(entry.frameId);
    const parentGroup = (frame?.isHeroShot && frame.parentRoomLabel)
      ? roomGroupByLabel.get(frame.parentRoomLabel.trim().toLowerCase())
      : null;
    if (parentGroup) {
      toMove.push({ entry, parentGroup });
    } else {
      kept.push(entry);
    }
  }

  if (toMove.length > 0) {
    for (const { entry, parentGroup } of toMove) {
      let insertAt = -1;
      for (let i = kept.length - 1; i >= 0; i--) {
        if (kept[i].roomGroup === parentGroup) { insertAt = i; break; }
      }
      if (insertAt === -1) {
        // Parent group vanished from `kept` somehow — shouldn't happen,
        // it was derived from this same plan. Append rather than lose the
        // frame from the video entirely.
        console.error(`[AUTO-SELECT] Hero shot "${entry.frameId}": expected parent roomGroup="${parentGroup}" not found while repositioning — appending at the end instead of losing the frame.`);
        kept.push(entry);
      } else {
        console.error(`[AUTO-SELECT] Hero shot "${entry.frameId}" repositioned to sit immediately after its parent's group (roomGroup="${parentGroup}") — was not contiguous with it in Claude's original order.`);
        kept.splice(insertAt + 1, 0, entry);
      }
    }
  }

  return kept;
}

// ── HARD ENFORCEMENT ────────────────────────────────────────────────────
// Per this file's header: Claude's plan is a proposal, not a trusted
// output. Every rule that has a real cost/compliance implication gets
// checked and force-corrected here — same "don't trust the model's
// compliance" posture as the rest of this codebase (e.g. narrationGen.js's
// silent-skip fix), scoped to what's actually checkable from THIS repo
// (bookend defaults, preset name sanity) — real eligibility/scope
// enforcement (isStandaloneEligible, enforceLtxScopeRules, klingMotion.js's
// enforceScopeRules) lives on Railway and is out of reach here; see the
// VALID_LTX_PRESETS comment above for why that's not duplicated. A
// force-correction here should be loud (console.error), never silent —
// the exact lesson narrationGen.js's silent-skip bug taught.
function enforceAutoSelectionRules(rawPlan, frames, { narrationEnabled, hasExteriorEnhancement }) {
  // FIXED (this session — real bug, confirmed from a live test: reasoning
  // text and room labels were correct for the photo Claude actually
  // analyzed, but attached to a DIFFERENT frame whenever Claude reordered
  // anything, producing exactly what Sam reported — "images don't match
  // the labels"). The old logic here re-keyed entry.frameId to
  // frames[i].frameId — i.e. whichever frame occupied array position i in
  // the ORIGINAL INPUT order — copied from narrationGen.js's July 21 fix.
  // That's correct THERE because narrationGen.js never reorders, only
  // annotates frames in place; array position and original input position
  // are always the same thing in that file. Auto-select's entire purpose
  // is to REORDER frames, so the moment Claude's output array legitimately
  // differs from input order (the normal, desired case, not an edge case),
  // the old logic silently reattached one photo's real analysis to a
  // completely different photo's frameId.
  //
  // Correct fix: trust Claude's own echoed frameId as the identity link —
  // that's literally what it's for, and buildUserContent() explicitly
  // labels each image with it. Validate against the real set of frameIds
  // sent (catches a hallucinated/malformed ID) rather than assuming
  // position encodes identity. Final walkthrough ORDER comes from the
  // plan array's order itself (same as applyAutoSelectionPlan/
  // applyAutoSelectionPlanClient already assume — both iterate the plan
  // array in order and push in that order), not from any position field.
  const validFrameIds = new Set(frames.map((f) => f.frameId));
  const seenFrameIds = new Set();
  const deduped = [];
  for (const entry of rawPlan) {
    if (!validFrameIds.has(entry.frameId)) {
      console.error(
        `[AUTO-SELECT] Dropping plan entry with frameId "${entry.frameId}" — doesn't match any frame actually sent. (This is what the old position-based re-keying was silently papering over, by reattaching this entry's content to a real but WRONG frame instead of dropping it — the actual bug this fix addresses.)`
      );
      continue;
    }
    if (seenFrameIds.has(entry.frameId)) {
      console.error(`[AUTO-SELECT] Dropping duplicate plan entry for frameId "${entry.frameId}" — already seen once in this plan.`);
      continue;
    }
    seenFrameIds.add(entry.frameId);
    deduped.push(entry);
  }

  // Claude omitting a frame entirely is different from a bad/duplicate ID
  // — that frame still needs to be IN the video somewhere. Append with a
  // safe, loud, Ken Burns default rather than silently dropping it.
  for (const f of frames) {
    if (!seenFrameIds.has(f.frameId)) {
      console.error(
        `[AUTO-SELECT] Frame "${f.frameId}" is missing from Claude's plan entirely — appending it at the end with a safe Ken Burns default rather than silently dropping it from the video.`
      );
      deduped.push({
        frameId: f.frameId,
        roomType: f.userProvidedRoomLabel || "unknown",
        roomGroup: f.userProvidedRoomLabel || f.frameId,
        groupOrder: 0,
        visualAnchor: "",
        structure: "standalone",
        revealPreset: null,
        revealEngine: null,
        engine: "ken_burns",
        motionPreset: null,
        klingMotionPreset: null,
        confidence: "low",
        reasoning: "Auto-added — Claude's plan omitted this frame entirely.",
      });
    }
  }

  // Room Reveal eligibility (Dec 21, 2026): a Hero Shot or AI Recomposed photo never gets a reveal, whatever the model returned or a caller sent.
  const frameForPlan = new Map(frames.map((f) => [f.frameId, f]));
  const plan = deduped.map((entry, i) => ({ ...motionElig.coercePlanEntry(entry, frameForPlan.get(entry.frameId)), position: i + 1 }));

  const first = plan[0];
  const last = plan[plan.length - 1];

  // ── BOOKEND RULE 1: position 1 is always Ken Burns, no exceptions ────
  if (first) {
    const violatesBookend1 = first.structure === "room_reveal"
      ? first.revealEngine !== "ken_burns"
      : first.engine !== "ken_burns";
    if (violatesBookend1) {
      console.error(
        `[AUTO-SELECT] Position 1 violated the bookend default (was engine="${first.engine}", revealEngine="${first.revealEngine}") — force-correcting to Ken Burns. This default is never optional; only an explicit user override may change it, and that happens downstream of this module, not here.`
      );
      first.engine = "ken_burns";
      first.motionPreset = null;
      first.klingMotionPreset = null;
      if (first.structure === "room_reveal") { first.revealEngine = "ken_burns"; first.revealEndMotion = null; }
    }
    // NEW (this session — Sam's request: deterministic, consistent
    // wording here, not Claude's own varying paraphrase of the rule).
    // Set every time, whether or not a correction was needed above — the
    // RULE itself is fixed regardless of photo content, so the stated
    // reason for it shouldn't vary either. Claude still owns which
    // SPECIFIC Ken Burns preset was picked (visual-anchor judgment) —
    // this only fixes the wording of WHY the engine itself is Ken Burns.
    first.reasoning = "Bookend rule: the opening shot is always Ken Burns on the front exterior, regardless of visual content — this default is fixed, not a per-photo judgment call.";
  }

  // ── BOOKEND RULE 2: last position, conditional default ───────────────
  if (last) {
    const isKlingExteriorTransformation =
      last.engine === "kling" && !last.klingMotionPreset && last.structure !== "room_reveal";
    const exteriorExceptionApplies = !narrationEnabled && hasExteriorEnhancement;

    if (!exteriorExceptionApplies) {
      // Must be Ken Burns.
      const violatesBookendLast = last.structure === "room_reveal"
        ? last.revealEngine !== "ken_burns"
        : last.engine !== "ken_burns";
      if (violatesBookendLast) {
        console.error(
          `[AUTO-SELECT] Last position violated the bookend default (narrationEnabled=${narrationEnabled}, hasExteriorEnhancement=${hasExteriorEnhancement} — exception does not apply) — force-correcting to Ken Burns Exterior.`
        );
        last.engine = "ken_burns";
        last.motionPreset = null;
        last.klingMotionPreset = null;
        if (last.structure === "room_reveal") { last.revealEngine = "ken_burns"; last.revealEndMotion = null; }
      }
      // NEW (this session) — same deterministic-wording treatment as
      // position 1, set unconditionally regardless of whether a
      // correction was actually needed.
      last.reasoning = "Bookend rule: the closing shot is always Ken Burns, regardless of visual content — this default is fixed, not a per-photo judgment call.";
    } else if (last.engine !== "ken_burns" && !isKlingExteriorTransformation) {
      // Exception applies (narration off + real exterior enhancement pair),
      // but Claude picked neither Ken Burns nor the specific exterior
      // transformation it was told to prefer — correct to the intended
      // free default rather than leave an unexpected engine/preset here.
      console.error(
        `[AUTO-SELECT] Last position: exterior-enhancement exception applies but Claude picked engine="${last.engine}"/preset="${last.motionPreset || last.klingMotionPreset}" instead of the generic Kling exterior transformation — force-correcting.`
      );
      last.engine = "kling";
      last.motionPreset = null;
      last.klingMotionPreset = null;
      last.structure = "standalone";
      last.reasoning = "Narration is off and a real Exterior Enhancement pair is available — using the earned free exterior transformation closer.";
    } else {
      // NEW (this session) — exception applies AND Claude already
      // complied correctly on its own; still set the same clean, fixed
      // wording rather than leaving whatever Claude happened to phrase.
      last.reasoning = "Narration is off and a real Exterior Enhancement pair is available — using the earned free exterior transformation closer.";
    }
  }

  // ── ROOM-GROUP CONSISTENCY for before/after pairs ────────────────────
  // A pair is one physical room shown twice — if Claude somehow gave the
  // paired frame's own before/after halves different roomGroup values
  // (shouldn't happen given they're presented as one frame, but this is a
  // Claude output, not a guarantee), that's a data-integrity problem for
  // narration grouping. Not expected to fire often; logged loudly if it does.
  // (Left as a detection/log point rather than a silent merge — a
  // structural mismatch here is significant enough to want a human to see it.)

  const sentById = new Map(frames.map((f) => [f.frameId, f]));

  // ── LIGHTWEIGHT SANITY CHECKS ONLY ────────────────────────────────────
  // Deliberately NOT re-running the real scope rules here (isStandaloneEligible's
  // confidence floor, enforceLtxScopeRules' exterior/open-plan gates,
  // klingMotion.js's known-pair-or-exterior requirement) — see this file's
  // header comment on VALID_LTX_PRESETS for why: those live in a different
  // repo/deployment (Railway) that this Netlify-side module can't reach,
  // and duplicating them here would just create a second copy that can
  // drift out of sync with the real one. Railway's renderPipeline.js
  // already runs that exact enforcement on every single frame at render
  // time, regardless of whether the pick came from auto-selection or a
  // manual click, and already degrades gracefully to Ken Burns when a
  // pick fails (see renderPipeline.js's "Rejected standalone use of..."
  // fallback) — that's the real, authoritative safety net, unchanged by
  // this feature. All this loop does is catch an obviously-misspelled or
  // hallucinated preset NAME early and cheaply, before it round-trips all
  // the way to a render job.
  for (const entry of plan) {
    // Checks against the COMBINED atomic+compound set (KEN_BURNS_ALL_
    // SELECTABLE_PRESETS) — using the atomic-only set here would clear
    // every legal compound pick as "not a real preset name."
    if (entry.engine === "ken_burns" && entry.motionPreset && !KEN_BURNS_ALL_SELECTABLE_PRESETS.has(entry.motionPreset)) {
      console.error(
        `[AUTO-SELECT] Frame ${entry.frameId}: Ken Burns pick "${entry.motionPreset}" isn't a real preset name — clearing to let the render pipeline default to "auto".`
      );
      entry.motionPreset = null;
    }
    if (entry.structure !== "room_reveal" && entry.engine === "ltx" && !aiMotionChoices(sentById.get(entry.frameId)).includes(entry.motionPreset)) {
      console.error(
        `[AUTO-SELECT] Frame ${entry.frameId}: AI Motion pick "${entry.motionPreset}" isn't one of this photo's choices — using Ken Burns instead.`
      );
      entry.engine = "ken_burns";
      entry.motionPreset = null;
      entry.reasoning = "";
    }
    // NEW (this session — see VALID_REVEAL_PRESETS' header comment for the
    // real crash this prevents). Only checked when structure is actually
    // room_reveal — a standalone frame's revealPreset field is expected to
    // be null/absent and shouldn't trigger a false-positive correction.
    if (entry.structure === "room_reveal" && entry.revealPreset && !VALID_REVEAL_PRESETS.has(entry.revealPreset)) {
      console.error(
        `[AUTO-SELECT] Frame ${entry.frameId}: reveal pick "${entry.revealPreset}" isn't a real preset name — force-correcting to "classic_reveal" rather than letting it reach the frontend, where an unresolvable key crashes the entire motion-assignment step (confirmed: REVEAL_PRESETS[badValue] is undefined, and renderRevealPresetControls() reads .allowedEndMotions off it unguarded).`
      );
      entry.revealPreset = "classic_reveal";
    }
    // NEW (this session — Sam's report: reveal end motions were always
    // push_in/drift regardless of the photo, root cause being that
    // Claude was never given this field to begin with. Now that it is,
    // validate it the same defensive way as every other preset field —
    // if Claude's pick doesn't actually belong to this preset+engine
    // combo's allowed set, clear it to null rather than let a bad value
    // reach the frontend. A null here isn't a failure state: build-video-
    // demo.html's defaultEndMotionForEngine already provides a safe
    // (if generic) fallback for exactly this case.
    if (entry.structure === "room_reveal" && entry.revealEndMotion) {
      let allowed = endMotionsForEngine(entry.revealPreset, entry.revealEngine);
      if (entry.revealEngine === "ltx") {
        const choices = aiMotionChoices(sentById.get(entry.frameId));
        allowed = allowed.filter((key) => choices.includes(key));
      }
      if (!allowed.includes(entry.revealEndMotion)) {
        console.error(
          `[AUTO-SELECT] Frame ${entry.frameId}: reveal end motion "${entry.revealEndMotion}" isn't valid for ${entry.revealPreset}/${entry.revealEngine} — clearing to let the frontend's generic default apply instead.`
        );
        entry.revealEndMotion = null;
      }
    }
  }

  return plan;
}

// ── AI MOTION POOL CAP ────────────────────────────────────────────────
// Hard-enforces MAX_AUTO_SELECTED_AI_MOTION_FRAMES (or the real, smaller
// pool balance) regardless of what the prompt asked for — same "don't
// trust the model's compliance" posture as every other rule in this file.
// Downgrades the LOWEST-confidence AI-motion picks first, preserving a
// Room Reveal's identity/preset when downgrading it (just switches its
// continuation engine to Ken Burns — the reveal story survives, only the
// paid engine choice changes), and touches the two bookend positions
// last, since an AI-motion bookend only exists via a deliberate, rare
// exception (see BOOKEND RULE 2) and shouldn't be sacrificed before every
// ordinary interior pick has already been tried.
const CONFIDENCE_RANK = { "high": 3, "medium-high": 2, "medium": 1, "low": 0 };

function usesAiMotion(entry) {
  if (entry.structure === "room_reveal") return entry.revealEngine === "ltx";
  return entry.engine === "kling" || entry.engine === "ltx";
}

function downgradeToKenBurns(entry) {
  if (entry.structure === "room_reveal") {
    entry.revealEngine = "ken_burns";
    entry.revealEndMotion = null;
  } else {
    entry.engine = "ken_burns";
    entry.klingMotionPreset = null;
  }
  entry.motionPreset = null;
  entry.reasoning = (entry.reasoning ? entry.reasoning + " " : "") +
    `(Downgraded to Ken Burns — the plan only includes automatic AI Motion for ${MAX_AUTO_SELECTED_AI_MOTION_FRAMES} frames per video, and this was not among the strongest picks once the pool balance was applied.)`;
}

function enforceAiMotionPoolCap(plan, cap) {
  const aiMotionEntries = plan.filter(usesAiMotion);
  if (aiMotionEntries.length <= cap) return plan; // already within budget, nothing to do

  console.error(
    `[AUTO-SELECT] Plan selected ${aiMotionEntries.length} AI Motion frames, over the cap of ${cap} — downgrading the lowest-confidence excess picks to Ken Burns.`
  );

  const isBookend = (entry) => entry === plan[0] || entry === plan[plan.length - 1];
  const interior = aiMotionEntries.filter((e) => !isBookend(e));
  const bookends = aiMotionEntries.filter(isBookend);

  // Lowest confidence first within each group — interior picks are all
  // fair game equally, sorted purely by how sure Claude was; bookends are
  // a last resort, only touched if downgrading every interior pick still
  // isn't enough (only possible when the pool balance itself is under 1).
  const byConfidenceAscending = (a, b) => (CONFIDENCE_RANK[a.confidence] ?? 1) - (CONFIDENCE_RANK[b.confidence] ?? 1);
  interior.sort(byConfidenceAscending);
  bookends.sort(byConfidenceAscending);

  let excess = aiMotionEntries.length - cap;
  for (const entry of [...interior, ...bookends]) {
    if (excess <= 0) break;
    downgradeToKenBurns(entry);
    excess--;
  }

  return plan;
}


// Maps a plan (from generateAutoSelection, or a user-edited version of one)
// onto the EXACT frame fields renderPipeline.js's existing per-frame
// dispatch already reads — useAiMotion, useRevealEffect, isBeforeAfter,
// beforeLocalPath, revealPreset, revealEngine, klingMotionPreset,
// ltxMotionPreset, motionPreset, roomLabel. Deliberately does NOT change
// renderPipeline.js's dispatch logic itself (the if/else chain on
// frame.useAiMotion / frame.useRevealEffect / frame.ltxMotionPreset stays
// exactly as-is) — this function's whole job is populating those same
// fields correctly ahead of time, whether they came from auto-selection or
// from a user's manual override of specific frames.
//
// IMPORTANT: this also REORDERS the frames array into the plan's position
// order. Order is part of what auto-selection decides (adjacency/grouping
// constraints), so the plan's order must become the real frame order, not
// just an annotation layered on top of whatever order frames arrived in.
//
// roomLabel mapping: plan.roomGroup becomes frame.roomLabel directly — that
// field is narrationGen.js's actual grouping key (groupContiguousByRoom
// merges strictly on `prior.roomLabel === roomLabel`), not just a display
// name. Auto-selection's guarantee that same-roomGroup frames are placed
// CONTIGUOUSLY is what makes this actually merge correctly downstream —
// identical labels alone are not sufficient if the frames aren't adjacent.
function applyAutoSelectionPlan(localFrames, plan) {
  const frameById = new Map(localFrames.map((f) => [f.frameId, f]));

  const ordered = plan.map((entry) => {
    const frame = frameById.get(entry.frameId);
    if (!frame) {
      throw new Error(`applyAutoSelectionPlan: plan entry references unknown frameId "${entry.frameId}"`);
    }

    const updated = { ...frame, roomLabel: entry.roomGroup, groupOrder: entry.groupOrder ?? 0 };

    if (entry.structure === "room_reveal" && !motionElig.revealIneligible(frame)) {
      updated.useRevealEffect = true;
      updated.isBeforeAfter = true;
      updated.useAiMotion = false;
      updated.ltxMotionPreset = undefined;
      updated.klingMotionPreset = undefined;
      updated.revealPreset = entry.revealPreset || "classic_reveal";
      updated.revealEngine = entry.revealEngine === "ltx" ? "ltx" : "ken_burns";
      // frame.endMotion intentionally left as whatever it already was (or
      // unset) — renderPipeline.js's existing clamp/fallback
      // (preset.allowedEndMotions.includes(...) → "push_in" fallback)
      // already handles this; auto-selection doesn't pick a specific end
      // motion within a reveal preset, only the continuation ENGINE.
    } else {
      updated.useRevealEffect = false;
      if (entry.engine === "kling") {
        updated.useAiMotion = true;
        updated.ltxMotionPreset = undefined;
        updated.klingMotionPreset = entry.klingMotionPreset || undefined; // undefined = generic known-pair fallback (Hero/Exterior Transformation)
      } else if (entry.engine === "ltx") {
        updated.useAiMotion = false;
        updated.klingMotionPreset = undefined;
        updated.ltxMotionPreset = entry.motionPreset || undefined;
      } else {
        // ken_burns
        updated.useAiMotion = false;
        updated.ltxMotionPreset = undefined;
        updated.klingMotionPreset = undefined;
        updated.motionPreset = entry.motionPreset || "auto";
      }
    }

    return updated;
  });

  return ordered;
}

module.exports = {
  generateAutoSelection,
  enforceAutoSelectionRules,
  enforceAiMotionPoolCap,
  buildSystemPrompt,
  applyAutoSelectionPlan,
  callClaudeVision,
  KEN_BURNS_SELECTABLE_PRESETS,
  COMPOUND_KEN_BURNS_PRESETS,
  fetchAndResizeForVision,
  CLAUDE_VISION_MAX_DIM,
};

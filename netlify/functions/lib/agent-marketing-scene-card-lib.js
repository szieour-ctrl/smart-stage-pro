// agent-marketing-scene-card-lib.js — "My scene image" on an opening or closing card (Nov 29, 2026, Sam).
// The card's picture is the subscriber's own approved "Generate image of you" for that scene, animated to speak the scene's narration, one clip per format.
// Only the subscriber's own approved Image of you can be animated this way. These are the rules for when that is allowed.
"use strict";
const img = require("./agent-marketing-images-lib");

/** The scene index the role stands for: the first scene of the storyboard is the opening, the last is the closing. */
function sceneIndexFor(narrative, role) {
  const all = img.allScenes(narrative);
  if (all.length < 2) return all.length === 1 && role === "opening" ? all[0].index : null;
  return role === "opening" ? all[0].index : role === "closing" ? all[all.length - 1].index : null;
}

// An animated picture speaks the whole scene, and a talking picture must not stop mid-scene, so the scene itself is limited (Sam, Nov 29, 2026): 24 spoken words, about 10 seconds.
const MAX_WORDS = 24;
const wordsIn = (text) => String(text || "").replace(/\[[^\]]{0,40}\]/g, " ").split(/\s+/).filter(Boolean).length;
const sceneWords = (narrative, role) => { const i = sceneIndexFor(narrative, role); const sc = i == null ? null : (narrative && narrative.scenes && narrative.scenes[i]); return sc ? wordsIn(sc.narrationExcerpt) : 0; };

/** { ok:true } or { ok:false, reason } : is there an approved Image of you for this card in every format being made? */
function eligible({ narrative, assets, role, formats }) {
  const idx = sceneIndexFor(narrative, role);
  const label = role === "opening" ? "opening" : "closing";
  if (idx == null) return { ok: false, reason: `There is no ${label} scene to use.` };
  const words = sceneWords(narrative, role);
  if (words > MAX_WORDS) return { ok: false, reason: `Your ${label} scene is ${words} words. A scene with an animated picture is limited to ${MAX_WORDS} words (about 10 seconds). Shorten that scene in your script, then make your Reel again.` };
  for (const f of formats || []) {
    const a = (assets || []).filter((x) => x.scene_index === idx && x.status === "approved" && x.asset_key && x.generation && x.generation.state === "done" && x.generation.format === f && x.generation.kind === "agent_scene").pop();
    if (!a) return { ok: false, reason: `Your ${label} card needs an approved "Image of you" in ${f === "9x16" ? "9:16" : "16:9"} for My scene image. Approve one in Visuals, or choose another picture.` };
  }
  return { ok: true };
}

/** Which cards the subscriber chose: { opening?: "seated"|"scene", closing?: ... }. Anything else is ignored. */
function cleanCards(cards) {
  const out = {};
  if (cards && typeof cards === "object") ["opening", "closing"].forEach((r) => { if (cards[r] === "seated" || cards[r] === "scene") out[r] = cards[r]; });
  return out;
}

module.exports = { MAX_WORDS, wordsIn, sceneWords, sceneIndexFor, eligible, cleanCards };

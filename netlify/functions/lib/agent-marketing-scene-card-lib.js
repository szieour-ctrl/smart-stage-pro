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

/** { ok:true } or { ok:false, reason } : is there an approved Image of you for this card in every format being made? */
function eligible({ narrative, assets, role, formats }) {
  const idx = sceneIndexFor(narrative, role);
  const label = role === "opening" ? "opening" : "closing";
  if (idx == null) return { ok: false, reason: `There is no ${label} scene to use.` };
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

module.exports = { sceneIndexFor, eligible, cleanCards };

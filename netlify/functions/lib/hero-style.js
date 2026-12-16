// lib/hero-style.js — Hero Shot photographic styles (Dec 14, 2026, platform admins only for now).
// A style is extra wording for the existing Hero Shot draft call. It never adds a generation call.
"use strict";

const STYLES = ["standard", "editorial_dof"];

// Dec 15, 2026 (Sam's "Hero Shot Rendering and Editorial DOF" spec). These are the complete Hero Shot prompts:
// the model gets the approved crop plus exactly this text, nothing else. Vision's subject name, description and the
// rule text are never sent.
const STANDARD_PROMPT = `Reproduce the supplied photograph exactly.

Preserve the original framing, camera perspective,
architecture, furniture, décor, materials and lighting.

Keep every visible object in its existing position,
including partially visible objects at the edges.

Do not add, remove, replace or reposition anything.
Do not zoom, crop or recompose.

Maintain natural photographic sharpness and detail.`;

const EDITORIAL_DOF_TOP = `Reproduce the supplied photograph exactly, changing
only the photographic depth of field.

Preserve the original framing, camera perspective,
architecture, furniture, décor, materials and lighting.

Keep every visible object in its existing position,
including partially visible objects at the edges.

Do not add, remove, replace or reposition anything.
Do not zoom, crop or recompose.

Keep the entire featured area in sharp focus,
including its foreground furnishings and accessories.

Apply subtle, progressive optical softness only
to the more distant background.

Preserve architectural clarity and spatial context.
Avoid pronounced blur, bokeh and isolated object focus.`;

const EDITORIAL_DOF_BOTTOM = `If there is no meaningful background separation, retain natural photographic clarity.

Do not force a visible blur effect.`;

const clip = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

// focal: { primary, secondary } from Vision, sent only while the crop still holds Vision's subject.
// With no focal descriptions the generic Editorial DOF instructions are used (no Featured area / Background lines).
function editorialDofPrompt(focal) {
  const primary = clip(focal && focal.primary, 160);
  const secondary = clip(focal && focal.secondary, 160);
  const lines = [];
  if (primary) lines.push(`Featured area: ${primary}`);
  if (primary && secondary) lines.push(`Background: ${secondary}`);
  return EDITORIAL_DOF_TOP + "\n\n" + (lines.length ? lines.join("\n") + "\n\n" : "") + EDITORIAL_DOF_BOTTOM;
}

// The complete Hero Shot prompt for a style. The caller's own text is never used.
function heroPromptFor(style, focal) {
  return style === "editorial_dof" ? editorialDofPrompt(focal) : STANDARD_PROMPT;
}

// Vision's recommendation, cleaned. Unknown or missing values become "standard"/null.
function cleanStyleAdvice(shot) {
  return {
    // the model answers with `recommended_style`; the older field name is still read
    recommended_photographic_style: shot && (shot.recommended_style === "editorial_dof" || shot.recommended_photographic_style === "editorial_dof") ? "editorial_dof" : "standard",
    primary_focal_area: clip(shot && shot.primary_focal_area, 160) || null,
    secondary_background: clip(shot && shot.secondary_background, 160) || null,
    recommendation_reason: clip(shot && shot.recommendation_reason, 200) || null,
  };
}

module.exports = { STYLES, STANDARD_PROMPT, editorialDofPrompt, heroPromptFor, cleanStyleAdvice };

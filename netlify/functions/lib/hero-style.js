// lib/hero-style.js — Hero Shot photographic styles (Dec 14, 2026, platform admins only for now).
// A style is extra wording for the existing Hero Shot draft call. It never adds a generation call.
"use strict";

const STYLES = ["standard", "editorial_dof", "fixture_macro"];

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
architecture, furniture, décor, materials, finishes,
lighting and exterior views.
Keep every visible object in its existing position,
including partially visible objects at the edges.
Do not add, remove, replace, reposition or redesign
anything. Do not zoom, crop or recompose.`;

const EDITORIAL_DOF_BOTTOM = `Establish the plane of focus on the featured area,
regardless of its distance from the camera or
position within the photograph.
Keep the entire featured area naturally sharp,
preserving the visible detail, textures, materials
and edges of all elements that belong to it.
When the featured area includes a group of furnishings
or architectural elements, maintain sufficient depth
of field to keep the complete group in focus.
Do not shift focus to a closer object simply because
it occupies the foreground.
Apply subtle, progressive optical softness to more
distant elements where genuine spatial separation
exists beyond the featured area.
Determine depth from the actual spatial relationships
visible in the photograph. A background description
must never override the featured area's focal priority
or the physical depth of the scene.
When the featured area occupies the rear of the room,
keep that area sharp and retain natural photographic
clarity throughout the surrounding space.
Maintain the refined, natural appearance of professional
editorial interior photography.
Preserve architectural clarity and spatial context.
Avoid pronounced blur, exaggerated bokeh, artificial
blur boundaries, miniature effects and isolated object focus.
If there is no meaningful depth separation, retain
natural photographic clarity throughout the image.
Do not force a visible blur effect.`;


// Phase 2 (Dec 16, 2026, Sam): Hero Fixture Macro. The model gets the selected crop plus exactly this text. The only
// substitution is the featured subject line; with no reliable description that line is left out, and nothing else changes.
const FIXTURE_MACRO_TOP = `Reproduce the supplied photograph exactly, changing only
the photographic depth of field.

Keep the complete featured fixture or architectural
detail sharply focused, preserving its existing shape,
dimensions, materials, finishes and visible components.

Apply pronounced, natural photographic depth of field
with smooth, progressive optical softness in front of
and behind the featured subject where spatial
separation exists.

Maintain enough recognizable surrounding context to
establish the fixture's location within the property.

Preserve the original framing, camera perspective,
architecture, furnishings, lighting and exterior views.

Do not add, remove, replace, reposition or redesign
anything. Do not reconstruct missing or cropped
components. Do not zoom, crop or recompose.

Avoid artificial blur boundaries, excessive bokeh,
miniature effects and distortion.`;

const FIXTURE_MACRO_BOTTOM = `Keep the entire visible featured subject sharp.
Do not force blur where no meaningful depth
separation exists.`;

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

// focal.primary is Vision's description of the complete fixture, or the featured subject the administrator typed.
function fixtureMacroPrompt(focal) {
  const primary = clip(focal && focal.primary, 240);
  return FIXTURE_MACRO_TOP + "\n\n" + (primary ? `Featured subject: ${primary}\n\n` : "") + FIXTURE_MACRO_BOTTOM;
}

// The complete Hero Shot prompt for a style. The caller's own text is never used.
function heroPromptFor(style, focal) {
  if (style === "editorial_dof") return editorialDofPrompt(focal);
  if (style === "fixture_macro") return fixtureMacroPrompt(focal);
  return STANDARD_PROMPT;
}

const cleanStyle = (v) => (STYLES.includes(v) ? v : "standard");

// Vision's recommendation, cleaned. Unknown or missing values become "standard"/null.
function cleanStyleAdvice(shot) {
  return {
    // the model answers with `recommended_style`; the older field name is still read
    recommended_photographic_style: cleanStyle(shot && (shot.recommended_style || shot.recommended_photographic_style)),
    primary_focal_area: clip(shot && shot.primary_focal_area, 160) || null,
    secondary_background: clip(shot && shot.secondary_background, 160) || null,
    recommendation_reason: clip(shot && shot.recommendation_reason, 200) || null,
  };
}

module.exports = { STYLES, STANDARD_PROMPT, editorialDofPrompt, fixtureMacroPrompt, heroPromptFor, cleanStyleAdvice };

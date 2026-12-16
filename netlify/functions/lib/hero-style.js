// lib/hero-style.js — Hero Shot photographic styles (Dec 14, 2026, platform admins only for now).
// A style is extra wording for the existing Hero Shot draft call. It never adds a generation call.
"use strict";

const STYLES = ["standard", "editorial_dof"];

const EDITORIAL_DOF = `EDITORIAL REAL ESTATE PHOTOGRAPHY — DEPTH OF FIELD

Apply subtle, natural photographic depth of field appropriate for professional luxury real estate photography.

Treat the entire featured area as the primary focal plane. Keep the complete featured furniture grouping in sharp focus, including foreground furniture, supporting furnishings, upholstery, materials, textures and decorative accessories.

Introduce gentle, progressive optical softness only beyond the featured area. Maintain recognizable background furnishings, architectural clarity and spatial context.

Create the visual characteristics of professional interior photography using a moderate aperture, approximately equivalent to f/5.6–f/8, adjusted appropriately for the scene.

Preserve the selected composition, camera perspective, existing furnishings, architectural features, natural lighting, material finishes and exterior views.

Avoid pronounced bokeh, portrait-style blur, miniature effects, artificial lens effects, excessive foreground blur and isolated focus on individual decorative objects.

The featured space must remain the primary subject of the photograph. Decorative accessories should complement the composition without becoming its sole focal point.`;

const clip = (v, n) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

// focal: { primary, secondary } from Vision, sent only while the crop still holds Vision's subject.
// Dec 15, 2026 (Sam): Depth of Field is a new generation, so it must not carry "Duplicate this image exactly."
// That line contradicts it. The prompt the model gets is the Hero header plus this block; the one-line base prompt is dropped.
function withEditorialDof(prompt, focal) {
  const primary = clip(focal && focal.primary, 160);
  const secondary = clip(focal && focal.secondary, 160);
  const where = primary
    ? `\n\nFeatured area (keep sharp): ${primary}.` + (secondary ? ` Beyond it (gently soft): ${secondary}.` : "")
    : "";
  return `${EDITORIAL_DOF}${where}`;
}

// Vision's recommendation, cleaned. Unknown or missing values become "standard"/null.
function cleanStyleAdvice(shot) {
  return {
    recommended_photographic_style: shot && shot.recommended_photographic_style === "editorial_dof" ? "editorial_dof" : "standard",
    primary_focal_area: clip(shot && shot.primary_focal_area, 160) || null,
    secondary_background: clip(shot && shot.secondary_background, 160) || null,
    recommendation_reason: clip(shot && shot.recommendation_reason, 200) || null,
  };
}

module.exports = { STYLES, EDITORIAL_DOF, withEditorialDof, cleanStyleAdvice };

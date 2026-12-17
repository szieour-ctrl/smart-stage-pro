// lib/image-model.js — which image model a staging job uses (Dec 14, 2026: GPT-Image-2 retires Feb 10, 2027).
//
// Dec 14, 2026: virtual staging moved to GPT-Image-2.6 Flare at high complexity for everyone.
// Netlify variables (all optional; with none set staging uses Flare and every other job stays on gpt-image-2):
//   OPENAI_IMAGE_MODEL        virtual staging jobs, for everyone
//   STAGE_ADMIN_IMAGE_MODEL   virtual staging jobs, platform admins only (PLATFORM_ADMIN_USER_IDS), to test before switching everyone
//   STAGE_IMAGE_COMPLEXITY    low | medium | high. Sent only to GPT-Image-2.6 models. Unset or unrecognised = high for staging, low elsewhere.
//   STAGE_EDIT_IMAGE_MODEL    presets, declutter, AI Enhance, remove objects
//   HERO_IMAGE_MODEL          Hero Shots
// Dec 14, 2026: platform admins' Hero Shots use Flare at high complexity (set here, not in a variable),
// to test before switching everyone.
// STAGE_QUALITY is separate and unchanged (read by stage-openai.js).
"use strict";

const DEFAULT_MODEL = "gpt-image-2";
const DEFAULT_STAGING_MODEL = "gpt-image-2.6-flare";
const HERO_ADMIN_MODEL = "gpt-image-2.6-flare";
const HERO_ADMIN_COMPLEXITY = "high";
// ctx.kind values the page sends for virtual staging. Anything else is treated as a separate feature.
const STAGING_KINDS = new Set(["stage", "restage", "iterate", "clean_stage", "exterior", "iterate_exterior"]);
const COMPLEXITY = ["low", "medium", "high"];

const clean = (v) => String(v || "").trim();

// job: { kind, userId, authed, internal } — internal means the call carried the dispatcher's shared key.
function imageSettingsFor(job, env = process.env) {
  let model;
  const staging = STAGING_KINDS.has(job.kind);
  const admins = clean(env.PLATFORM_ADMIN_USER_IDS).split(",").map((s) => s.trim()).filter(Boolean);
  const isAdmin = !!(job.internal && job.authed && job.userId && admins.includes(job.userId));
  // Admin-only complexity comparison (?heroComplexity=low|medium|high): the only setting that changes.
  // Dec 17, 2026: every signed-in subscriber the dispatcher vouches for gets the calibrated Hero Shot model; only an administrator can override the complexity.
  if (job.kind === "hero" && job.internal && job.authed && job.userId) return { model: HERO_ADMIN_MODEL, complexity: isAdmin && COMPLEXITY.includes(job.complexityOverride) ? job.complexityOverride : HERO_ADMIN_COMPLEXITY };
  if (job.kind === "hero") model = clean(env.HERO_IMAGE_MODEL);
  else if (staging) {
    model = (isAdmin && clean(env.STAGE_ADMIN_IMAGE_MODEL)) || clean(env.OPENAI_IMAGE_MODEL) || DEFAULT_STAGING_MODEL;
  } else model = clean(env.STAGE_EDIT_IMAGE_MODEL);
  model = model || DEFAULT_MODEL;

  let complexity = null;
  if (/^gpt-image-2\.6-(flare|sunburst)/.test(model)) {
    const c = clean(env.STAGE_IMAGE_COMPLEXITY).toLowerCase();
    if (c && !COMPLEXITY.includes(c)) console.warn(`STAGE_IMAGE_COMPLEXITY "${c}" is not low, medium or high — using the default`);
    complexity = COMPLEXITY.includes(c) ? c : staging ? "high" : "low";
  }
  return { model, complexity };
}

module.exports = { imageSettingsFor, STAGING_KINDS, DEFAULT_MODEL, DEFAULT_STAGING_MODEL };

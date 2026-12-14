// lib/image-model.js — which image model a staging job uses (Dec 14, 2026: GPT-Image-2 retires Feb 10, 2027).
//
// Netlify variables (all optional; with none set every job stays on gpt-image-2, as before):
//   OPENAI_IMAGE_MODEL        virtual staging jobs, for everyone
//   STAGE_ADMIN_IMAGE_MODEL   virtual staging jobs, platform admins only (PLATFORM_ADMIN_USER_IDS), to test before switching everyone
//   STAGE_IMAGE_COMPLEXITY    low | medium | high. Sent only to GPT-Image-2.6 models. Unset or unrecognised = low (platform admins' staging = medium).
//   STAGE_EDIT_IMAGE_MODEL    presets, declutter, AI Enhance, remove objects
//   HERO_IMAGE_MODEL          Hero Shots
// STAGE_QUALITY is separate and unchanged (read by stage-openai.js).
"use strict";

const DEFAULT_MODEL = "gpt-image-2";
// ctx.kind values the page sends for virtual staging. Anything else is treated as a separate feature.
const STAGING_KINDS = new Set(["stage", "restage", "iterate", "clean_stage", "exterior", "iterate_exterior"]);
const COMPLEXITY = ["low", "medium", "high"];

const clean = (v) => String(v || "").trim();

// job: { kind, userId, authed, internal } — internal means the call carried the dispatcher's shared key.
function imageSettingsFor(job, env = process.env) {
  let model;
  let isAdmin = false;
  if (job.kind === "hero") model = clean(env.HERO_IMAGE_MODEL);
  else if (STAGING_KINDS.has(job.kind)) {
    const admins = clean(env.PLATFORM_ADMIN_USER_IDS).split(",").map((s) => s.trim()).filter(Boolean);
    isAdmin = !!(job.internal && job.authed && job.userId && admins.includes(job.userId));
    model = (isAdmin && clean(env.STAGE_ADMIN_IMAGE_MODEL)) || clean(env.OPENAI_IMAGE_MODEL);
  } else model = clean(env.STAGE_EDIT_IMAGE_MODEL);
  model = model || DEFAULT_MODEL;

  let complexity = null;
  if (/^gpt-image-2\.6-(flare|sunburst)/.test(model)) {
    const c = clean(env.STAGE_IMAGE_COMPLEXITY).toLowerCase();
    if (c && !COMPLEXITY.includes(c)) console.warn(`STAGE_IMAGE_COMPLEXITY "${c}" is not low, medium or high — using the default`);
    complexity = COMPLEXITY.includes(c) ? c : isAdmin ? "medium" : "low";
  }
  return { model, complexity };
}

module.exports = { imageSettingsFor, STAGING_KINDS, DEFAULT_MODEL };

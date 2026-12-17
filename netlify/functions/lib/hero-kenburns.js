// lib/hero-kenburns.js — Hero Shots are Ken Burns only in PRO Plus video (Dec 17, 2026).
// A finished Hero Shot reaches the video workflow like any other staged photo, but it can never be sent to AI Motion, AI Transformations,
// a before/after reveal or a continuation clip, whatever the page asked for. Every other frame is returned untouched.
"use strict";

function heroKenBurnsOnly(frames) {
  if (!Array.isArray(frames)) return frames;
  return frames.map((f) => {
    if (!f || !f.isHeroShot) return f;
    const wasAi = !!f.useAiMotion || f.motion === "kling" || f.motion === "ltx";
    const out = { ...f, useAiMotion: false, isBeforeAfter: false, beforeUrl: null, useRevealEffect: false, revealPreset: null, endMotion: null,
      addContinuationMotion: false, continuationPreset: null, continuationDurationSeconds: null };
    if (f.motion) out.motion = "kenburns";
    if (wasAi) { out.motionPreset = "auto"; out.klingMotionPreset = null; out.ltxPreset = null; }
    return out;
  });
}

module.exports = { heroKenBurnsOnly };

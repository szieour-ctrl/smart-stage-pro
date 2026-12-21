// lib/motion-eligibility.js — which photos may use Room Reveal (Dec 21, 2026).
// A verified disclosure pair (original + altered image on the Compliance Page) is NOT automatically a motion-compatible before/after pair.
// Room Reveal is for genuine Vacant-to-Staged pairs with matching composition only. A Hero Shot (detail crop, re-composed) never qualifies, whether its
// verified source is Camera Ready or Virtually Staged; neither does an AI Recomposed asset (e.g. an ADV-002 9:16 image). This module changes NO lineage,
// disclosure or Compliance Page data: it only decides motion.
"use strict";

const isHero = (f) => !!(f && (f.isHeroShot || f.is_hero_shot));
const isRecomposed = (f) => !!(f && (f.isAiRecomposed || f.is_ai_recomposed || f.treatment === "ai_recomposed" || f.badgeType === "ai_recomposed" || f.badge_type === "ai_recomposed"));
// true when this photo's motion must never use a before/after pair
const revealIneligible = (f) => isHero(f) || isRecomposed(f);
// the before URL a motion feature may use: none for an ineligible photo, otherwise exactly what the frame carries
const motionBeforeUrl = (f) => (revealIneligible(f) ? null : (f && (f.beforeUrl || f.beforeImageUrl || f.originalUrl)) || null);
// the picker's "Pair available" indicator: a real pair AND eligible
const pairAvailable = (f) => !revealIneligible(f) && !!(f && f.originalUrl);

// Server-side: strip Room Reveal and pair use from ineligible frames. Hero Shots keep the existing Ken-Burns-only rule (lib/hero-kenburns.js);
// this adds the same reveal rule for AI Recomposed frames without changing their other motion choices. Everything else is returned untouched.
function stripRevealIneligible(frames) {
  if (!Array.isArray(frames)) return frames;
  return frames.map((f) => (!revealIneligible(f) ? f : { ...f, isBeforeAfter: false, beforeUrl: null, beforeImageUrl: undefined, useRevealEffect: false, revealPreset: null, revealEngine: null, endMotion: null,
    addContinuationMotion: f.addContinuationMotion && !isHero(f) ? f.addContinuationMotion : false }));
}

// Vision plan entry -> an entry that is valid for an ineligible photo: a standalone camera movement, never a reveal. A Ken Burns pick the model already
// made is kept (it is an existing movement); otherwise the render pipeline's own "auto" selection applies.
function coercePlanEntry(entry, frame) {
  if (!entry || !revealIneligible(frame)) return entry;
  const wasReveal = entry.structure === "room_reveal";
  const hero = isHero(frame);
  const needs = wasReveal || (hero && entry.engine !== "ken_burns");
  if (!needs) return entry;
  return { ...entry, structure: "standalone", revealPreset: null, revealEngine: null, revealEndMotion: null,
    engine: (hero || wasReveal) ? "ken_burns" : entry.engine, klingMotionPreset: null,
    motionPreset: (entry.engine === "ken_burns" || wasReveal) ? entry.motionPreset || null : null,
    reasoning: ((entry.reasoning || "") + " (Room Reveal is not available for this photo: its original is a disclosure source, not a matching before/after pair.)").trim() };
}

module.exports = { revealIneligible, motionBeforeUrl, pairAvailable, stripRevealIneligible, coercePlanEntry, isHero, isRecomposed };

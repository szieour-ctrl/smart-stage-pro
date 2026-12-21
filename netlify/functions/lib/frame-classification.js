// lib/frame-classification.js — the source label SSPP shows for a listing photo (GAP-001 classification fix, Dec 21, 2026).
// Replaces the hard-coded "Virtually Staged" on every staged_images row in video-job.js getFramesForListing and the
// `item.source === "staged"` label in build-video-demo.html. Unknown stays unknown: it is never defaulted to Virtually Staged.
"use strict";
const LABELS = {
  hero_virtually_staged: "Virtually Staged",
  hero_digitally_enhanced: "Digitally Enhanced",
  virtually_staged: "Virtually Staged",
  digitally_enhanced: "Digitally Enhanced",
  camera_ready: "Camera Ready",
  none: "Professional Photography",
};
const UNKNOWN_LABEL = "Status unverified";
// Mirrors ssp_treatment() in the migration so the browser, the function and the database agree.
function treatment(badge, mode, isHero) {
  const b = badge || null, m = mode || null;
  if (b === "digitally_enhanced" || b === "virtually_staged") return isHero ? "hero_" + b : b;
  if (m === "vacant_stage" || m === "clean_and_stage") return isHero ? "hero_virtually_staged" : "virtually_staged";
  if (m === "photo_enhancement" || m === "exterior_enhancement" || m === "declutter") return isHero ? "hero_digitally_enhanced" : "digitally_enhanced";
  return isHero ? "hero_unknown" : "unknown";
}
const labelFor = (t) => LABELS[t] || UNKNOWN_LABEL;
// A staged_images row -> { treatment, sourceLabel, classificationVerified }
function classifyStagedRow(row) {
  const t = treatment(row.badge_type, row.mode, !!row.is_hero_shot);
  return { treatment: t, sourceLabel: labelFor(t), classificationVerified: !/unknown$/.test(t) };
}
// A listing_assets_for() asset (Camera Ready etc.) -> label. Camera Ready photographs were never altered.
function classifyInventoryAsset(a) {
  const t = a.kind === "camera_ready" || a.kind === "source_original" ? (a.treatment === "none" || !a.treatment ? "camera_ready" : a.treatment) : (a.treatment || "unknown");
  return { treatment: t, sourceLabel: labelFor(t), classificationVerified: t !== "unknown" };
}
module.exports = { treatment, labelFor, classifyStagedRow, classifyInventoryAsset, UNKNOWN_LABEL };

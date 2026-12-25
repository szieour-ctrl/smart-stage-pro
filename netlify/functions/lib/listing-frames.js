// lib/listing-frames.js — frames offered to the SSPP photo picker (GAP-001, Dec 21, 2026). Pure functions; selection limits
// (Room Reveal, Walkthrough 20, Reel 3–8) live elsewhere and are not touched.
"use strict";
const { classifyStagedRow } = require("./frame-classification");

// Same shape getFramesForListing has always returned for staged rows, with the label now derived instead of hard-coded.
// opts.legacy === true reproduces the pre-GAP-001 response exactly (hard-coded label, no extra fields): used for every listing that is not
// activated, which includes every frozen listing.
function stagedFramesFrom(rows, cleanReadyIds, opts) {
  const legacy = !!(opts && opts.legacy);
  const ready = cleanReadyIds instanceof Set ? cleanReadyIds : new Set();
  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (legacy) return { id: row.id, nativeVerticalReady: ready.has(row.id), source: "staged", mode: row.mode, roomType: row.room_type,
      originalUrl: row.cloudinary_original_url, stagedUrl: row.cloudinary_staged_url, sourceLabel: "Virtually Staged",
      createdAt: row.created_at, isHeroShot: !!row.is_hero_shot, parentRoomLabel: row.parent_room_label || null };
    const c = classifyStagedRow(row);
    return { id: row.id, nativeVerticalReady: ready.has(row.id), source: "staged", mode: row.mode, roomType: row.room_type,
      originalUrl: row.cloudinary_original_url, stagedUrl: row.cloudinary_staged_url,
      sourceLabel: c.sourceLabel, treatment: c.treatment, classificationVerified: c.classificationVerified,
      createdAt: row.created_at, isHeroShot: !!row.is_hero_shot, parentRoomLabel: row.parent_room_label || null,
      ...(row.source_asset_id ? { sourceAssetId: row.source_asset_id } : {}) };   // lets a Hero Shot sit next to the photo it was made from
  });
}
// Saved Camera Ready photographs: signed, private, never altered, so no AB 723 overlay and no re-upload. `signedByAsset` maps asset id -> signed urls.
function inventoryFramesFrom(assets, signedByAsset) {
  return (Array.isArray(assets) ? assets : []).filter((a) => a && (a.kind === "camera_ready" || a.kind === "source_original") && a.role !== "reference").map((a) => {
    const s = (signedByAsset && signedByAsset[a.asset_id]) || {};
    return { id: a.asset_id, source: "inventory", assetId: a.asset_id, nativeVerticalReady: true, imageUrl: s.processingUrl || s.nativeUrl || null,
      thumbUrl: s.thumbUrl || null, roomType: a.room || null, sourceLabel: "Camera Ready", treatment: "camera_ready", classificationVerified: true,
      contentSha256: a.content_sha256 || null,
      ...(a.parent_asset_id ? { parentAssetId: a.parent_asset_id, ...(a.kind === "camera_ready" ? { corrected: true } : {}) } : {}) };
  }).filter(f => f.imageUrl);
}
// Duplicate handling for SSPP uploads: an upload whose hash matches a saved photo is linked, not re-uploaded.
const isDuplicate = (sha, assets) => (assets || []).some(a => a.content_sha256 === sha);
module.exports = { stagedFramesFrom, inventoryFramesFrom, isDuplicate };

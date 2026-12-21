// lib/inventory-scene.js — resolves saved Camera Ready photographs for a Reel render (GAP-001, Dec 21, 2026).
// The id comes from the picker; the image is looked up and SIGNED AT RENDER TIME for the owner (never a stored, expiring URL),
// and only if the photo is a private asset owned by the signed-in user and associated with this listing.
"use strict";
const inv = require("./private-inventory");
const inList = (ids) => `in.(${ids.join(",")})`;
// get(path) -> { status, data } (the caller's own supabase GET); sign(key, seconds) -> url
async function resolveInventory(get, sign, userId, listingId, ids, seconds) {
  const out = new Map(), want = [...new Set(ids)].filter(i => inv.UUID.test(i));
  if (!want.length) return out;
  const act = await get(`/registry_activation?listing_id=eq.${listingId}&select=listing_id`);   // a deactivated listing serves nothing from the library (the data is kept)
  if (!Array.isArray(act.data) || !act.data.length) return out;
  const frz = await get(`/registry_frozen?listing_id=eq.${listingId}&select=listing_id`);
  if (!Array.isArray(frz.data) || frz.data.length) return out;
  const [assets, links] = await Promise.all([
    get(`/media_assets?id=${inList(want)}&owner_user_id=eq.${userId}&access=eq.private&status=in.(approved,draft)&select=id,s3_key,processing_key`),
    get(`/listing_assets?listing_id=eq.${listingId}&asset_id=${inList(want)}&hidden=eq.false&select=asset_id,room_label`),
  ]);
  if (!Array.isArray(assets.data) || !Array.isArray(links.data)) return out;
  const room = new Map(links.data.map(l => [l.asset_id, l.room_label]));
  for (const a of assets.data) {
    if (!room.has(a.id)) continue;                                   // not in this listing
    const key = a.processing_key || a.s3_key;
    if (!inv.ownedBy(userId, key)) continue;                         // key must sit under the owner's private prefix
    out.set(a.id, { imageUrl: await sign(key, seconds || 12 * 3600), roomLabel: room.get(a.id) || "" });
  }
  return out;
}

// ---- Walkthrough (video-job) support: the job stores the STABLE asset id, never a signed URL ----
const stableUrl = (assetId) => `inventory://${assetId}`;   // not fetchable, not public: the Compliance Page's http(s) filter skips it
const UNAVAILABLE = "One of the selected saved photos is no longer available for this listing.";
async function listingOwner(get, listingId) {
  const r = await get(`/listings?id=eq.${encodeURIComponent(listingId)}&select=user_id&limit=1`);
  return Array.isArray(r.data) && r.data[0] ? r.data[0].user_id : null;
}
// Before anything is charged: every frame carrying an assetId must be a private asset of the listing's owner, in this listing, and the
// SIGNED-IN caller (verified from the bearer token, never from the body) must be that owner. Replaces the client's (signed, expiring) imageUrl with the stable identifier so it can never be persisted.
async function prepareInventoryFrames(frames, listingId, userId, get, callerId) {
  const withAsset = frames.filter((f) => f && f.assetId);
  if (!withAsset.length) return frames;
  if (!callerId || callerId !== userId) throw new Error(UNAVAILABLE);   // the signed-in caller must be the account the request is for
  const bad = withAsset.find((f) => !inv.UUID.test(String(f.assetId)) || f.stagedImageId);
  if (bad) throw new Error(UNAVAILABLE);
  const owner = await listingOwner(get, listingId);
  if (!owner || owner !== userId) throw new Error(UNAVAILABLE);
  const ok = await resolveInventory(get, async () => "x", owner, listingId, withAsset.map((f) => f.assetId));
  if (withAsset.some((f) => !ok.has(f.assetId))) throw new Error(UNAVAILABLE);
  return frames.map((f) => (f && f.assetId ? { ...f, imageUrl: stableUrl(f.assetId), beforeUrl: null, isBeforeAfter: false } : f));
}
// At dispatch (first send and every re-send): re-validate ownership and mint a fresh link. 24h covers Railway queueing, Kling polling and retries.
async function resolveForDispatch(rows, listingId, get, sign) {
  const ids = rows.filter((r) => r && r.asset_id).map((r) => r.asset_id);
  const urls = new Map();
  if (!ids.length) return urls;
  const owner = await listingOwner(get, listingId);
  if (!owner) throw new Error(UNAVAILABLE);
  const ok = await resolveInventory(get, sign, owner, listingId, ids, 24 * 3600);
  for (const id of ids) { if (!ok.has(id)) throw new Error(UNAVAILABLE); urls.set(id, ok.get(id).imageUrl); }
  return urls;
}
module.exports = { resolveInventory, prepareInventoryFrames, resolveForDispatch, stableUrl, UNAVAILABLE };

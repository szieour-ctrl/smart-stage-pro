// lib/hero-meta.js — Hero Shot metadata, read from the database row that owns it and attached to what each screen already loads.
// Structured data only: nothing here changes a label, a prompt, an image or a charge. A failed lookup leaves the response as it was.
"use strict";

const STYLES = ["standard", "editorial_dof", "fixture_macro"];
const BASE = "id,listing_id,cloudinary_staged_url,room_type,parent_room_label,is_hero_shot,source_asset_id";
const ADDED = ",hero_style,hero_composition_ref,hero_parent_asset_id";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// `get(table, filter)` -> { status, data }. rootAssetId is the root of the recorded source photo; unknown stays null.
function heroAssetOf(row, roots) {
  const source = row.source_asset_id || null;
  return {
    assetId: row.id,
    assetType: "hero_shot",
    roomLabel: row.parent_room_label || null,
    featureLabel: row.room_type || null,
    heroStyle: STYLES.includes(row.hero_style) ? row.hero_style : null,
    compositionRef: row.hero_composition_ref || null,
    parentAssetId: row.hero_parent_asset_id || null,
    rootAssetId: source ? ((roots && roots.get(source)) || source) : null,
  };
}

async function read(get, filter) {
  let r = await get("staged_images", `${filter}&select=${BASE}${ADDED}`);
  if (!r || r.status >= 300) r = await get("staged_images", `${filter}&select=${BASE}`);   // before the migration: room and feature only
  return r && r.status < 300 && Array.isArray(r.data) ? r.data.filter((x) => x.is_hero_shot) : [];
}

async function build(get, rows) {
  const ids = [...new Set(rows.map((r) => r.source_asset_id).filter((v) => UUID.test(String(v))))];
  const roots = new Map();
  if (ids.length) {
    const a = await get("media_assets", `?id=in.(${ids.join(",")})&select=id,root_asset_id`);
    if (a && a.status < 300 && Array.isArray(a.data)) a.data.forEach((x) => x.root_asset_id && roots.set(x.id, x.root_asset_id));
  }
  return rows.map((row) => ({ row, heroAsset: heroAssetOf(row, roots) }));
}

// Hero metadata for one or more listings the caller has ALREADY been authorized for: Map(stagedUrl or staged id -> heroAsset).
async function heroIndex(get, listingIds) {
  const index = new Map();
  try {
    const ids = [...new Set((listingIds || []).filter((v) => UUID.test(String(v))))];
    if (!ids.length) return index;
    const rows = await read(get, `?listing_id=in.(${ids.join(",")})&is_hero_shot=is.true`);
    for (const { row, heroAsset } of await build(get, rows)) {
      index.set(row.id, heroAsset);
      if (row.cloudinary_staged_url) index.set(row.listing_id + "|" + row.cloudinary_staged_url, heroAsset);
    }
  } catch (e) { console.warn("hero metadata not attached:", e.message); }
  return index;
}

// Adds heroAsset to the Hero Shot items of one listing. `keyOf` returns the item's staged id or staged URL.
function attach(items, index, listingId, keyOf) {
  return (items || []).map((item) => {
    const key = keyOf(item);
    const hit = key && (index.get(key) || index.get(listingId + "|" + key));
    return hit ? { ...item, heroAsset: hit } : item;
  });
}

const serviceGet = (table, filter) => require("./marketing-profile-lib").supabase("GET", table, null, filter);
// One project the caller has already been authorized for (Blobs entries, matched to their rows by staged URL).
async function forProject(projectId, images) {
  if (!(images || []).some((i) => i.tier === "hero_shot")) return images;
  try {
    const l = await serviceGet("listings", `?project_id=eq.${encodeURIComponent(projectId)}&select=id&limit=1`);
    const listingId = l && l.status < 300 && Array.isArray(l.data) && l.data[0] ? l.data[0].id : null;
    if (!listingId) return images;
    return attach(images, await heroIndex(serviceGet, [listingId]), listingId, (i) => i.stagedUrl);
  } catch (e) { console.warn("hero metadata not attached:", e.message); return images; }
}

module.exports = { STYLES, heroAssetOf, heroIndex, attach, forProject, serviceGet };

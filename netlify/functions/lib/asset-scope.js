// lib/asset-scope.js — who may see or change a stored photo when a folder is shared (Phase 0a v3, Dec 22, 2026).
// Listing folders are named by address slug. Two accounts can hold the same slug, so the folder name alone proves nothing:
// in a shared folder a file belongs to the caller only if it is attributed to them (media_assets.owner_user_id) or one of
// their own staged_images rows points at it. Nothing here edits or re-attributes existing records.
"use strict";
const { isPlatformAdmin } = require("./admin-check");
const { supabase } = require("./marketing-profile-lib");
const { canAccessListing } = require("./reel-auth-lib");

const enc = encodeURIComponent;
async function rows(table, filter) {
  const r = await supabase("GET", table, null, filter);
  if (r.status >= 300) throw new Error("access check failed: " + table + " " + r.status);
  return Array.isArray(r.data) ? r.data : [];
}
const mayUse = async (userId, l) => isPlatformAdmin(userId) || !!(await canAccessListing(userId, l));

// { mine: listing ids under this slug the caller may use, shared: another account also holds the slug }
async function slugHolders(userId, slug) {
  const all = await rows("listings", `?slug=eq.${enc(slug)}&select=id,user_id,team_id,brokerage_id`);
  const mine = [];
  let shared = false;
  for (const l of all) { if (await mayUse(userId, l)) mine.push(l.id); else if (l.user_id) shared = true; }   // "another account" needs an account
  return { mine, shared };
}

const urlKey = (url) => { const m = String(url || "").match(/^https?:\/\/[^/]+\.amazonaws\.com\/([^?#]+)/); try { return m ? decodeURIComponent(m[1]) : null; } catch { return null; } };

// Keys referenced by the given listings' own staged photos.
async function keysReferencedBy(listingIds) {
  const set = new Set();
  if (!listingIds.length) return set;
  const found = await rows("staged_images", `?listing_id=in.(${listingIds.map(enc).join(",")})&select=cloudinary_original_url,cloudinary_staged_url`);
  for (const r of found) for (const u of [r.cloudinary_original_url, r.cloudinary_staged_url]) { const k = urlKey(u); if (k) set.add(k); }
  return set;
}

// Returns the rows of one slug folder the caller may see. Unshared folders are returned unchanged.
// Each row needs s3_key and owner_user_id (thumbnail_key is not consulted).
async function visibleSlugRows(userId, slug, assetRows) {
  const { mine, shared } = await slugHolders(userId, slug);
  if (!shared) return assetRows;
  const referenced = await keysReferencedBy(mine);
  return assetRows.filter((a) => a.owner_user_id === userId || referenced.has(a.s3_key));
}

// May the caller change this stored object (tag it hidden, rewrite its thumbnail)? `key` is an S3 key.
// Refuses only what can be shown to belong to another account; unrecognised legacy keys keep working.
async function mayActOnKey(userId, key) {
  if (!key) return false;
  if (isPlatformAdmin(userId)) return true;
  let m = key.match(/^hero-(?:drafts|finals)\/([^/]+)\//);
  if (m) return m[1] === userId;
  m = key.match(/^listings\/([^/]+)\//);
  if (m) {
    const { mine, shared } = await slugHolders(userId, m[1]);
    if (!shared) return true;
    if (!mine.length) return false;
    const [a] = await rows("media_assets", `?or=(s3_key.eq.${enc(`"${key}"`)},thumbnail_key.eq.${enc(`"${key}"`)})&select=s3_key,owner_user_id&limit=1`);
    if (a && a.owner_user_id) return a.owner_user_id === userId;
    const referenced = await keysReferencedBy(mine);
    return referenced.has(key) || (!!a && referenced.has(a.s3_key));
  }
  m = key.match(/^staging-prospects\/([^/]+)\//);
  if (m) {
    const owners = await rows("prospects", `?slug=eq.${enc(m[1])}&select=user_id`);
    if (owners.length) return owners.some((p) => p.user_id === userId);
    return !(await slugHolders(userId, m[1])).shared;
  }
  m = key.match(/^smart-stage-[a-z-]+\/([^/]+)\//);
  if (m && m[1] !== "unfiled") {
    const [l] = await rows("listings", `?project_id=eq.${enc(m[1])}&select=id,user_id,team_id,brokerage_id&limit=1`);
    if (l) return mayUse(userId, l);
    const [p] = await rows("prospects", `?project_id=eq.${enc(m[1])}&select=user_id&limit=1`);
    if (p) return p.user_id === userId;
  }
  return true;
}

// A slug for a listing that has none yet: never one another account already holds.
async function uniqueSlug(base, userId) {
  const found = await rows("listings", `?slug=like.${enc(base)}*&select=slug,user_id`);
  const taken = new Set(found.filter((x) => x.user_id !== userId).map((x) => x.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  return `${base}-${Date.now()}`;
}

module.exports = { uniqueSlug, slugHolders, visibleSlugRows, mayActOnKey, urlKey };

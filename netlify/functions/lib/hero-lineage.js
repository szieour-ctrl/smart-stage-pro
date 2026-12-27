// lib/hero-lineage.js — which original photograph a Hero Shot composition came from (forward-looking; Dec 26, 2026).
// Recorded once, when the composition is created, inside hero_order_crops.meta.compliance:
//   originalAssetId  the listing library's Camera Ready photo (root original)      originalSha  its stable reference while the save is running
//   originalRef      private content-addressed copy, for listings without the library   parentAssetId / parentIsOriginal  the immediate source
// Every id is re-checked for owner and listing here, and again by the database when the finished photograph is registered.
// Compositions made before this have no "lineage" marker. Nothing is added to them.
"use strict";
const { getJson } = require("./hero-auth");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{64}$/;
const FIELDS = ["lineage", "originalAssetId", "originalSha", "originalRef", "originalUrl", "parentAssetId", "parentIsOriginal"];
const rows = async (q) => { const r = await getJson("/rest/v1/" + q); return r.status === 200 && Array.isArray(r.body) ? r.body : null; };
const originalKey = (user, sha) => `hero-drafts/${String(user).replace(/[^A-Za-z0-9-]/g, "")}/originals/${sha}.jpg`;

async function listingFor(userId, projectId) {
  if (!projectId) return null;
  const r = await rows(`listings?project_id=eq.${encodeURIComponent(projectId)}&user_id=eq.${encodeURIComponent(userId)}&select=id,slug&limit=1`);
  return (r && r[0]) || null;
}
// true only for a source photograph owned by this user AND attached to this listing
async function isListingSource(userId, listingId, assetId) {
  if (!listingId || !UUID.test(String(assetId || ""))) return false;
  const a = await rows(`media_assets?id=eq.${assetId}&owner_user_id=eq.${encodeURIComponent(userId)}&asset_kind=in.(source_original,camera_ready)&select=id&limit=1`);
  if (!a || !a[0]) return false;
  const l = await rows(`listing_assets?listing_id=eq.${listingId}&asset_id=eq.${assetId}&select=id&limit=1`);
  return !!(l && l[0]);
}
// Before an order is stored: drop any asset id that is not this user's photo on this listing. The pending references stay.
async function verifyCrops(userId, crops) {
  const listings = new Map();
  for (const c of crops) {
    const x = c.meta && c.meta.compliance;
    if (!x || (!x.originalAssetId && !x.parentAssetId)) continue;
    if (!listings.has(x.projectId)) listings.set(x.projectId, await listingFor(userId, x.projectId));
    const l = listings.get(x.projectId);
    for (const f of ["originalAssetId", "parentAssetId"]) if (x[f] && !(await isListingSource(userId, l && l.id, x[f]))) delete x[f];
  }
  return crops;
}
// Administrator renders have no order, so the same context is kept with the render job: one private object per job, written by the server.
const JOB = /^oai-\d{10,16}-[a-z0-9]{1,12}$/;
const renderKey = (user, jobId) => `hero-drafts/${String(user).replace(/[^A-Za-z0-9-]/g, "")}/renders/${jobId}.json`;
async function recordRender(userId, jobId, context) {
  const ctx = require("./hero-credit-rules").heroCompliance(context);
  if (!JOB.test(String(jobId)) || !ctx || ctx.lineage !== 1) return false;
  await verifyCrops(userId, [{ meta: { compliance: ctx } }]);
  await require("./hero-store").put(renderKey(userId, jobId), Buffer.from(JSON.stringify(ctx)), "application/json");
  return true;
}
// The stored context of one of this user's compositions (order draft, crop or administrator render job), or null.
async function compositionContext(userId, draftOrCropId) {
  if (JOB.test(String(draftOrCropId || ""))) {
    try { return JSON.parse(String(await require("./hero-store").get(renderKey(userId, draftOrCropId)))); } catch { return null; }
  }
  const id = String(draftOrCropId || "").split(":")[0];
  if (!UUID.test(id)) return null;
  const r = await rows(`hero_order_crops?id=eq.${id}&user_id=eq.${encodeURIComponent(userId)}&select=meta&limit=1`);
  return (r && r[0] && r[0].meta && r[0].meta.compliance) || null;
}
// A later context update may refresh other details but never adds, changes or drops the recorded lineage.
function keepLineage(stored, next) {
  const out = { ...(next || {}) };
  for (const f of FIELDS) delete out[f];
  // a lineage composition keeps every recorded field; an older one keeps exactly the original and parent it already had
  for (const f of stored && stored.lineage ? FIELDS : ["originalUrl", "parentAssetId"]) if (stored && stored[f]) out[f] = stored[f];
  return out;
}
// A public original named by the browser is accepted only from this listing's own originals, owned by this user.
async function verifiedOriginalUrl(userId, projectId, url) {
  const host = `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.S3_REGION}.amazonaws.com/`;
  if (typeof url !== "string" || !url.startsWith(host)) return null;
  const key = url.slice(host.length);
  if (key.includes("..") || key.includes("?") || key.includes("#")) return null;
  if (projectId && key.startsWith(`smart-stage-originals/${projectId}/`)) return url;
  const l = await listingFor(userId, projectId);
  if (!l || !l.slug || !key.startsWith(`listings/${l.slug}/originals/`)) return null;
  const a = await rows(`media_assets?s3_key=eq.${encodeURIComponent(key)}&owner_user_id=eq.${encodeURIComponent(userId)}&select=id&limit=1`);
  return a && a[0] ? url : null;
}

// The public original for a finished Hero Shot, taken only from its composition record: the recorded URL, or for a listing
// without the photo library a server-made copy of the recorded private original. A library photo is published from its asset id instead.
async function recordedOriginalUrl(userId, projectId, ctx) {
  if (!ctx || !projectId || ctx.projectId !== projectId) return null;   // published only to the property the composition was made on
  if (ctx.originalUrl) return verifiedOriginalUrl(userId, projectId, ctx.originalUrl);
  if (!ctx.lineage || ctx.originalAssetId || !SHA.test(String(ctx.originalRef || ""))) return null;
  const l = await listingFor(userId, projectId);
  if (!l) return null;
  const key = `listings/${l.slug || l.id}/originals/hero-${ctx.originalRef.slice(0, 24)}.jpg`;
  try {
    const store = require("./hero-store"), from = originalKey(userId, ctx.originalRef);
    if (!(await store.exists(from))) return null;
    await store.copy(from, key, "image/jpeg");
  } catch (e) { console.warn("recorded Hero original not published:", e.message); return null; }
  return `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.S3_REGION}.amazonaws.com/${key}`;
}

module.exports = { UUID, SHA, FIELDS, originalKey, listingFor, isListingSource, verifyCrops, compositionContext, keepLineage, verifiedOriginalUrl, recordedOriginalUrl, renderKey, recordRender };

// lib/guard.js — server-side sign-in and ownership checks (Phase 0a, Dec 22, 2026).
// The caller is taken from the verified login token. A userId sent by the browser is only accepted when it equals that caller.
// Server-to-server calls are accepted only with x-internal-key = INTERNAL_API_KEY.
// The gate runs before the handler, so a refused request writes nothing, charges nothing and starts no job.
"use strict";
const crypto = require("crypto");
const { verifyJWT, isPlatformAdmin } = require("./admin-check");
const { supabase } = require("./marketing-profile-lib");
const { canAccessListing } = require("./reel-auth-lib");

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization", "Content-Type": "application/json" };
const enc = encodeURIComponent;

class Refused extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const signInNeeded = () => new Refused(401, "Please sign in again to continue.", "UNAUTHORIZED");
const notYours = () => new Refused(403, "You don't have access to this item.", "FORBIDDEN");

function isInternal(event) {
  const h = event.headers || {};
  const given = Buffer.from(String(h["x-internal-key"] || h["X-Internal-Key"] || ""));
  const want = Buffer.from(String(process.env.INTERNAL_API_KEY || ""));
  return want.length > 0 && given.length === want.length && crypto.timingSafeEqual(given, want);
}

function body(event) {
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : event.body;
    const b = JSON.parse(raw || "{}");
    return b && typeof b === "object" ? b : {};
  } catch { return {}; }
}
const query = (event) => event.queryStringParameters || {};

async function rows(table, filter) {
  const r = await supabase("GET", table, null, filter);
  if (r.status >= 300) throw new Error("access check failed: " + table + " " + r.status);
  return Array.isArray(r.data) ? r.data : [];
}
const LISTING = "select=id,user_id,team_id,brokerage_id&limit=1";

async function mayUseListing(userId, listing) {
  return !!listing && (isPlatformAdmin(userId) || await canAccessListing(userId, listing));
}
async function assertListingId(userId, listingId) {
  const [l] = await rows("listings", `?id=eq.${enc(listingId)}&${LISTING}`);
  if (!(await mayUseListing(userId, l))) throw notYours();
}
// A projectId belongs to a listing, a prospect, or (older records) only the Blobs project record. Unknown ids are refused.
async function assertProjectId(userId, projectId) {
  const id = String(projectId);
  const [l] = await rows("listings", `?project_id=eq.${enc(id)}&${LISTING}`);
  if (l && l.user_id) { if (await mayUseListing(userId, l)) return; throw notYours(); }
  const [p] = await rows("prospects", `?project_id=eq.${enc(id)}&select=user_id&limit=1`);
  if (p) { if (p.user_id === userId || isPlatformAdmin(userId)) return; throw notYours(); }
  const owner = await blobOwner(id);
  if (owner && (owner === userId || isPlatformAdmin(userId))) return;
  throw notYours();
}
async function blobOwner(projectId) {
  const { getStore } = require("@netlify/blobs");
  const store = getStore({ name: "smart-stage-projects", siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_ACCESS_TOKEN });
  const raw = await store.get("pid_" + projectId);
  try { return raw ? JSON.parse(raw).userId || null : null; } catch { return null; }
}
async function assertSlug(userId, slug) {
  const listings = await rows("listings", `?slug=eq.${enc(slug)}&select=id,user_id,team_id,brokerage_id`);
  for (const l of listings) if (await mayUseListing(userId, l)) return;
  const prospects = await rows("prospects", `?slug=eq.${enc(slug)}&select=user_id`);
  if (prospects.some((p) => p.user_id === userId) || (prospects.length && isPlatformAdmin(userId))) return;
  throw notYours();
}
async function assertVideoJob(userId, jobId) {
  const [j] = await rows("video_jobs", `?id=eq.${enc(jobId)}&select=user_id,listing_id&limit=1`);
  if (!j) throw new Refused(404, "Job not found", "job_not_found");
  if (j.user_id === userId || isPlatformAdmin(userId)) return;
  if (j.listing_id) return assertListingId(userId, j.listing_id);
  throw notYours();
}

// Staged photos have a private unbadged "clean copy". A photo URL is public (compliance pages), so naming one must not be
// enough to use it: every staged URL in a request must belong to at least one listing the caller can use. Other URLs pass.
async function assertStagedUrls(userId, urls) {
  const wanted = [...new Set(urls.filter(Boolean).map((u) => String(u).replace(/"/g, "")))];
  if (!wanted.length) return;
  const found = await rows("staged_images", `?cloudinary_staged_url=in.(${enc(wanted.map((u) => `"${u}"`).join(","))})&select=cloudinary_staged_url,listing_id`);
  const allowed = new Map();
  for (const r of found) {
    if (allowed.get(r.cloudinary_staged_url)) continue;
    let ok = false;
    if (r.listing_id) {
      const [l] = await rows("listings", `?id=eq.${enc(r.listing_id)}&${LISTING}`);
      ok = await mayUseListing(userId, l);
    }
    allowed.set(r.cloudinary_staged_url, ok);
  }
  if ([...allowed.values()].includes(false)) throw notYours();
  // A row naming the URL proves nothing by itself (the browser supplies it): the stored file must also be the caller's.
  const { mayActOnKey, urlKey } = require("./asset-scope");
  for (const u of wanted) {
    const key = urlKey(u);
    if (key && !(await mayActOnKey(userId, key))) throw notYours();
  }
}

// protect(handler, options)
//   internalOnly: only our own functions may call
//   adminOnly:    only a platform administrator
//   check:        async ({ userId, event, body, query }) — ownership rules; throw to refuse
function protect(handler, options = {}) {
  return async function guarded(event, context) {
    if (event.httpMethod === "OPTIONS") return handler(event, context);
    try {
      if (isInternal(event)) return await handler(event, context);
      if (options.internalOnly) throw signInNeeded();
      const h = event.headers || {};
      const user = await verifyJWT(h.authorization || h.Authorization);
      if (!user || !user.id) throw signInNeeded();
      const b = body(event), q = query(event);
      for (const claimed of [b.userId, q.userId, b.user_id, q.user_id]) {
        if (claimed != null && claimed !== "" && claimed !== user.id) throw notYours();
      }
      if (options.adminOnly && !isPlatformAdmin(user.id)) throw notYours();
      if (options.check) await options.check({ userId: user.id, event, body: b, query: q });
    } catch (err) {
      if (!(err instanceof Refused)) {
        console.error("guard: access check could not run:", err.message);
        return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: "Could not verify access. Please try again." }) };
      }
      return { statusCode: err.status, headers: CORS, body: JSON.stringify({ error: err.message, code: err.code }) };
    }
    return handler(event, context);
  };
}

module.exports = { protect, Refused, notYours, isInternal, assertListingId, assertProjectId, assertSlug, assertVideoJob, assertStagedUrls };

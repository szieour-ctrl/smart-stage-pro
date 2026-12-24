// session-draft.js — UX-001 Phase 3: save and resume unfinished drafts for seven days.
// No generation and no credits. The signed-in owner of the listing only, and only for accounts with the UX switch.
"use strict";
const { protect, assertListingId } = require("./lib/guard");
const { verifyJWT } = require("./lib/admin-check");
const d = require("./lib/session-drafts-lib");

const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization", "Cache-Control": "no-store" };
const reply = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
const MAX_FILES = 250, MAX_FILE = 40 * 1024 * 1024, MAX_TOTAL = 800 * 1024 * 1024, MAX_STATE = 1500 * 1024;

async function handler(event) {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  const user = await verifyJWT(event.headers.authorization || event.headers.Authorization);
  if (!user) return reply(401, { error: "Please sign in again to continue." });
  if (!(user.app_metadata && user.app_metadata.ux001 === true)) return reply(403, { error: "Not available." });
  let b;
  try { b = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid request." }); }
  const listing = String(b.listingId || "");
  if (!d.UUID.test(listing)) return reply(400, { error: "Invalid listing." });
  try {
    if (b.action === "load") {
      const r = await d.row(user.id, listing);
      if (!r) return reply(200, { draft: null, version: 0 });
      if (!r.state || new Date(r.expires_at) < new Date()) return reply(200, { draft: null, version: Number(r.version) || 0 });
      const files = {};
      for (const sha of r.files) files[sha] = await d.store.signedGet(d.key(user.id, listing, sha), 900);
      return reply(200, { draft: r.state, files, version: Number(r.version), updatedAt: r.updated_at, expiresAt: r.expires_at });
    }
    if (b.action === "begin") {
      const files = Array.isArray(b.files) ? b.files : [];
      if (files.length > MAX_FILES || files.some((f) => !d.SHA.test(String(f.sha)) || !Number.isInteger(f.bytes) || f.bytes < 1 || f.bytes > MAX_FILE)
        || files.reduce((n, f) => n + f.bytes, 0) > MAX_TOTAL) return reply(413, { error: "This draft is too large to save." });
      if (files.length) await d.rpc("ux_draft_touch", { p_user: user.id, p_listing: listing, p_files: files.map((f) => f.sha) });
      const uploads = [];
      for (const f of files) {
        const k = d.key(user.id, listing, f.sha), head = await d.store.head(k);
        if (head && head.size === f.bytes) continue; // content-addressed: already there
        uploads.push({ sha: f.sha, url: await d.store.signedPut(k, 900, { contentType: "application/octet-stream", contentLength: f.bytes, sha256hex: f.sha }) });
      }
      return reply(200, { uploads });
    }
    if (b.action === "save") {
      const files = Array.isArray(b.files) ? [...new Set(b.files.map(String))] : [];
      if (!b.state || typeof b.state !== "object" || files.length > MAX_FILES || files.some((s) => !d.SHA.test(s))) return reply(400, { error: "Invalid draft." });
      if (JSON.stringify(b.state).length > MAX_STATE) return reply(413, { error: "This draft is too large to save." });
      for (const sha of files) if (!(await d.store.head(d.key(user.id, listing, sha)))) return reply(409, { error: "A draft file did not upload.", code: "missing_file" });
      const out = await d.rpc("ux_draft_save", { p_user: user.id, p_listing: listing, p_state: b.state, p_files: files, p_version: Number(b.version) || 0 });
      if (!out.ok) return reply(409, { error: "This listing was saved from another tab or device.", code: "stale", version: out.version });
      await d.removeFiles(user.id, listing, out.dropped).catch((e) => console.warn("session-draft: old files not removed:", e.message));
      return reply(200, { version: out.version, expiresAt: out.expiresAt });
    }
    if (b.action === "discard") {
      const gone = await d.rpc("ux_draft_discard", { p_user: user.id, p_listing: listing });
      for (const g of gone) await d.removeFiles(g.user_id, g.listing_id, g.files).catch((e) => console.warn("session-draft: files not removed:", e.message));
      return reply(200, { discarded: gone.length });
    }
    return reply(400, { error: "Unknown action." });
  } catch (err) {
    console.error("session-draft:", err.message);
    // Before the database change is applied the page simply does not save.
    return reply(err.missing ? 501 : 500, { error: "Drafts could not be saved just now.", code: err.missing ? "not_ready" : "error" });
  }
}

exports.handler = protect(handler, { check: async ({ userId, body }) => { if (body.listingId) await assertListingId(userId, String(body.listingId)); } });

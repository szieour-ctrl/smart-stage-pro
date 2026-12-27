// hero-meta-recover.js — administrator tool: recover the finalized style of EARLIER purchased Hero Shots. Not run automatically.
// The only association used: the listing entry's heroDraftId and staged URL -> that listing's Hero Shot row -> a delivered final
// belonging to the same account (checked in the database by hero_meta_register). Anything else stays unknown.
// POST { projectId }. REPORT ONLY: it has no way to write. Applying anything needs a separate, approved change.
"use strict";
const { getStore } = require("@netlify/blobs");
const { callerIsAdmin } = require("./lib/admin-check");
const { rpc } = require("./lib/hero-orders-db");
const { supabase } = require("./lib/marketing-profile-lib");

async function recover({ projectId }, { store, db, call }) {
  const raw = await store.get("pid_" + projectId);
  if (!raw) return { error: "PROJECT_NOT_FOUND" };
  const l = await db("GET", "listings", null, `?project_id=eq.${encodeURIComponent(projectId)}&select=id&limit=1`);
  const listingId = l.status < 300 && l.data[0] ? l.data[0].id : null;
  if (!listingId) return { error: "LISTING_NOT_FOUND" };
  const results = [];
  for (const img of (JSON.parse(raw).images || []).filter((i) => i.heroDraftId && i.stagedUrl)) {
    const r = await db("GET", "staged_images", null, `?listing_id=eq.${listingId}&is_hero_shot=is.true&cloudinary_staged_url=eq.${encodeURIComponent(img.stagedUrl)}&select=id,user_id`);
    if (!(r.status < 300 && r.data.length === 1)) { results.push({ draftId: img.heroDraftId, result: "NO_SINGLE_ROW" }); continue; }
    const m = await call("hero_meta_register", { p_user: r.data[0].user_id, p_staged: r.data[0].id, p_draft: img.heroDraftId, p_dry: true });
    results.push({ draftId: img.heroDraftId, stagedImageId: r.data[0].id, result: m.ok && m.data?.ok ? m.data.style : m.data?.error || "LOOKUP_FAILED" });
  }
  return { projectId, reportOnly: true, results };
}

exports.recover = recover;
exports.handler = async (event) => {
  const reply = (code, body) => ({ statusCode: code, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });
  if (event.httpMethod !== "POST") return reply(405, { error: "POST only" });
  if (!(await callerIsAdmin(event))) return reply(403, { error: "Administrators only" });
  let body; try { body = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid JSON" }); }
  if (!/^[\w-]{3,80}$/.test(body.projectId || "")) return reply(400, { error: "Missing projectId" });
  const store = getStore({ name: "smart-stage-projects", siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_ACCESS_TOKEN });
  const out = await recover({ projectId: body.projectId }, { store, db: supabase, call: rpc });
  return reply(out.error ? 404 : 200, out);
};

// production-list.js — GET ?[listingId=] → { rendering: [...], completed: [...] }  (UX-001, Dec 23, 2026)
// Read-only list of the signed-in subscriber's own finished videos and Spotlight Reels, and Reels still rendering,
// from the existing video_jobs and reel_jobs rows. Metadata only: no file links, no charges, no writes.
const { supabase } = require("./lib/marketing-profile-lib");
const { requireUser, UUID_RE } = require("./lib/reel-auth-lib");

const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
const rows = (r) => { if (r.status >= 300 || !Array.isArray(r.data)) throw new Error("query failed"); return r.data; };

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: { ...headers, "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "GET, OPTIONS" }, body: "" };
  if (event.httpMethod !== "GET") return reply(405, { error: "Method not allowed" });
  const auth = await requireUser(event);
  if (auth.error) return reply(auth.error.status, auth.error.body);
  const userId = auth.user.id; // never taken from the request
  const listingId = (event.queryStringParameters || {}).listingId;
  if (listingId && !UUID_RE.test(listingId)) return reply(400, { error: "Invalid listingId" });
  const own = `?user_id=eq.${userId}${listingId ? `&listing_id=eq.${listingId}` : ""}`;
  const dayAgo = encodeURIComponent(new Date(Date.now() - 24 * 3600 * 1000).toISOString());

  try {
    const [videos, reels, running] = (await Promise.all([
      supabase("GET", "video_jobs", null, `${own}&status=eq.complete&credits_charged_at=not.is.null&select=id,listing_id,credits_charged_at&order=credits_charged_at.desc&limit=30`),
      supabase("GET", "reel_jobs", null, `${own}&status=eq.complete&downloaded_at=not.is.null&select=id,listing_id,downloaded_at&order=downloaded_at.desc&limit=30`),
      supabase("GET", "reel_jobs", null, `${own}&status=eq.running&created_at=gte.${dayAgo}&select=id,listing_id,created_at&order=created_at.desc&limit=10`),
    ])).map(rows);

    const ids = [...new Set([...videos, ...reels, ...running].map((j) => j.listing_id).filter((x) => UUID_RE.test(String(x || ""))))];
    const listing = new Map();
    if (ids.length) rows(await supabase("GET", "listings", null, `?id=in.(${ids.join(",")})&select=id,address,compliance_page_url`)).forEach((l) => listing.set(l.id, l));
    const item = (kind, when) => (j) => {
      const l = listing.get(j.listing_id) || {};
      return { kind, jobId: j.id, listingId: j.listing_id || null, address: l.address || null, complianceUrl: l.compliance_page_url || null, date: j[when] };
    };
    return reply(200, {
      rendering: running.map(item("reel", "created_at")),
      completed: [...videos.map(item("video", "credits_charged_at")), ...reels.map(item("reel", "downloaded_at"))].sort((a, b) => new Date(b.date) - new Date(a.date)),
    });
  } catch (e) {
    console.error("production-list error:", e.message);
    return reply(500, { error: "Could not load your videos and Reels" });
  }
};

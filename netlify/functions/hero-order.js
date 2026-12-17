// hero-order.js — Hero Shot orders, owned by the server (Dec 17, 2026 UX release).
//   POST { action: "reserve",    pricingVersion, requestKey, kind, crops:[{cropKey,cropVersion}] }  reserves 1 credit per crop
//   POST { action: "settle",     cropId }                                                          charges or releases that crop, once
//   POST { action: "final",      draftId }                                                         1 credit per finished photograph (free if already paid)
//   POST { action: "final_fail", draftId }  /  { action: "final_done", draftId }                   a failed upscale restores its credit
// The user comes from the signed-in token, never from the body. Administrators keep their own pricing and do not use this path.
"use strict";
const https = require("https");
const { rpc } = require("./lib/hero-orders-db");
const { heroOrderRequest, HERO_MIN_DRAFTS_TO_CHARGE, HERO_JOB_DEADLINE_SECONDS } = require("./lib/hero-credit-rules");
const { spendAccess } = require("./debit-credit");

const SUPABASE_URL = process.env.SUPABASE_URL, SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const reply = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });

function getJson(pathAndQuery, bearer) {
  return new Promise((resolve) => {
    const url = new URL(SUPABASE_URL + pathAndQuery);
    const lib = url.protocol === "http:" ? require("http") : https;
    const req = lib.request({ hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, method: "GET",
      headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + (bearer || SERVICE_KEY) } }, (res) => {
      let d = ""; res.on("data", c => d += c);
      res.on("end", () => { try { resolve({ status: res.statusCode, body: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, body: null }); } });
    });
    req.on("error", () => resolve({ status: 0, body: null })); req.end();
  });
}
async function authUser(event) {
  const h = event.headers && (event.headers.authorization || event.headers.Authorization);
  if (!h || !h.startsWith("Bearer ")) return null;
  const r = await getJson("/auth/v1/user", h.split(" ")[1]);
  return r.status === 200 && r.body && r.body.id ? r.body : null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  let body; try { body = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid JSON" }); }
  const user = await authUser(event);
  if (!user) return reply(401, { error: "Unauthorized", code: "UNAUTHORIZED" });
  const action = body.action;

  if (action === "reserve" || action === "final") {
    const u = await getJson(`/rest/v1/users?id=eq.${user.id}&select=role,subscription_status,team_id,created_at,package_access_expires_at&limit=1`);
    const rec = Array.isArray(u.body) ? u.body[0] : null;
    if (!rec) return reply(402, { error: "No active subscription", code: "NO_SUB" });
    const access = spendAccess(rec);
    if (!access.ok) return reply(402, access.body);
  }

  if (action === "reserve") {
    const req = heroOrderRequest(body);
    if (req.error) return reply(req.code === "HERO_STALE" ? 409 : 400, { error: req.error, code: req.code });
    const r = await rpc("hero_reserve_order", { p_user: user.id, p_key: req.requestKey, p_kind: req.kind, p_crops: req.crops });
    if (!r.ok) return reply(503, { error: "Credits are temporarily unavailable. Nothing was charged. Please try again.", code: "HERO_AUTH_UNAVAILABLE" });
    const d = r.data;
    if (!d.ok) return reply(d.code === "NO_CREDITS" ? 402 : d.code === "HERO_STALE" ? 409 : 400, d);
    return reply(200, { ...d, charged: !d.duplicate, cost: req.crops.length, minDrafts: HERO_MIN_DRAFTS_TO_CHARGE });
  }
  if (action === "settle") {
    if (!body.cropId) return reply(400, { error: "Missing cropId" });
    const r = await rpc("hero_settle_crop", { p_user: user.id, p_crop: body.cropId, p_min_drafts: HERO_MIN_DRAFTS_TO_CHARGE, p_deadline_seconds: HERO_JOB_DEADLINE_SECONDS });
    if (!r.ok) return reply(503, { error: "Settlement is pending; your credit is safe.", code: "HERO_SETTLE_PENDING" });
    return reply(r.data.ok ? 200 : 404, r.data);
  }
  if (action === "final" || action === "final_fail" || action === "final_done") {
    const draftId = String(body.draftId || "").replace(/[^A-Za-z0-9_:.-]/g, "").slice(0, 80);
    if (!draftId) return reply(400, { error: "Missing draftId" });
    const fn = action === "final" ? "hero_final_begin" : action === "final_fail" ? "hero_final_fail" : "hero_final_done";
    const r = await rpc(fn, { p_user: user.id, p_draft: draftId });
    if (!r.ok) return reply(503, { error: "Credits are temporarily unavailable. Nothing was charged.", code: "HERO_AUTH_UNAVAILABLE" });
    return reply(r.data.ok ? 200 : (r.data.code === "NO_CREDITS" ? 402 : 400), r.data);
  }
  return reply(400, { error: "Unknown action" });
};

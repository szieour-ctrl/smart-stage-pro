// hero-order.js — Hero Shot orders, owned by the server (Dec 17, 2026 UX release, revision 2).
//   POST { action: "reserve", pricingVersion, requestKey, kind, crops:[{cropKey,cropVersion,meta}] }  reserves 1 credit per crop
//   POST { action: "settle",  cropId }         charges (at least 2 distinct styles delivered) or restores that crop's credit, once
//   POST { action: "recover" }                 everything the signed-in user can reopen: drafts kept 7 days, purchased finals, signed links
//   POST { action: "image",   cropId, style }  one saved draft (or "source") as base64, only for its owner
//   POST { action: "final",   draftId }        1 credit per finished photograph; free if that draft's final was already bought
//   POST { action: "final_upload", draftId }   signed upload links for a delivered final;  { action: "final_stored", draftId } records it
// Delivery of a draft is recorded by the render function and delivery of a final by the upscale function; the browser can report neither
// and cannot ask for a refund. The user comes from the signed-in token, never from the body. Administrators keep their own pricing.
"use strict";
const { rpc } = require("./lib/hero-orders-db");
const { authUser, getJson } = require("./lib/hero-auth");
const store = require("./lib/hero-store");
const { heroOrderRequest, heroCompliance, HERO_STYLES, HERO_MIN_DRAFTS_TO_CHARGE, HERO_JOB_DEADLINE_SECONDS } = require("./lib/hero-credit-rules");
const { spendAccess } = require("./debit-credit");
const lineage = require("./lib/hero-lineage");

const reply = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
const DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(standard|editorial_dof|fixture_macro)$/;
const unavailable = () => reply(503, { error: "Credits are temporarily unavailable. Nothing was charged.", code: "HERO_AUTH_UNAVAILABLE" });

async function signAll(userId, crops) {
  for (const c of crops) {
    try {
      c.sourceUrl = c.sourceKey && store.ownedBy(userId, c.sourceKey) ? await store.signedGet(c.sourceKey, 3600) : null;
      for (const j of c.jobs) { j.hasDraft = !!(j.draftKey && store.ownedBy(userId, j.draftKey)); delete j.draftKey; }
      for (const f of c.finals) {
        f.hasFinal = !!(f.finalKey && store.ownedBy(userId, f.finalKey));
        f.finalUrl = f.hasFinal ? await store.signedGet(f.finalKey, 3600) : null;
        f.downloadUrl = f.hasFinal ? await store.signedGet(f.finalKey, 3600, "hero-shot-final.jpg") : null;
        f.cleanUrl = f.finalCleanKey && store.ownedBy(userId, f.finalCleanKey) ? await store.signedGet(f.finalCleanKey, 3600) : null;
        delete f.finalKey; delete f.finalCleanKey;
      }
      delete c.sourceKey;
    } catch (e) { c.signError = true; }
  }
  return crops;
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
    await lineage.verifyCrops(user.id, req.crops);
    const r = await rpc("hero_reserve_order", { p_user: user.id, p_key: req.requestKey, p_kind: req.kind, p_crops: req.crops });
    if (!r.ok) return reply(503, { error: "Credits are temporarily unavailable. Nothing was charged. Please try again.", code: "HERO_AUTH_UNAVAILABLE" });
    const d = r.data;
    if (!d.ok) return reply(d.code === "NO_CREDITS" ? 402 : d.code === "HERO_STALE" ? 409 : 400, d);
    return reply(200, { ...d, charged: !d.duplicate, cost: req.crops.length, minDrafts: HERO_MIN_DRAFTS_TO_CHARGE });
  }
  if (action === "settle") {
    if (!/^[0-9a-f-]{36}$/.test(String(body.cropId || ""))) return reply(400, { error: "Missing cropId" });
    const r = await rpc("hero_settle_crop", { p_user: user.id, p_crop: body.cropId, p_min_drafts: HERO_MIN_DRAFTS_TO_CHARGE, p_deadline_seconds: HERO_JOB_DEADLINE_SECONDS });
    if (!r.ok) return reply(503, { error: "Settlement is pending; your credit is safe.", code: "HERO_SETTLE_PENDING" });
    return reply(r.data.ok ? 200 : 404, r.data);
  }
  if (action === "recover") {
    // Anything left open and past its deadline is settled now, so what the subscriber sees matches the ledger.
    const first = await rpc("hero_recover", { p_user: user.id });
    if (!first.ok) return reply(503, { error: "Your Hero Shots are temporarily unavailable. Nothing is lost.", code: "HERO_AUTH_UNAVAILABLE" });
    let crops = first.data || [];
    const open = crops.filter(c => c.state === "reserved");
    for (const c of open) await rpc("hero_settle_crop", { p_user: user.id, p_crop: c.cropId, p_min_drafts: HERO_MIN_DRAFTS_TO_CHARGE, p_deadline_seconds: HERO_JOB_DEADLINE_SECONDS });
    if (open.length) { const again = await rpc("hero_recover", { p_user: user.id }); if (again.ok) crops = again.data || []; }
    return reply(200, { crops: await signAll(user.id, crops), minDrafts: HERO_MIN_DRAFTS_TO_CHARGE, balance: (await rpc("hero_balance", { p_user: user.id })).data });
  }
  if (action === "image") {
    if (!/^[0-9a-f-]{36}$/.test(String(body.cropId || ""))) return reply(400, { error: "Missing cropId" });
    const r = await rpc("hero_recover", { p_user: user.id });
    if (!r.ok) return unavailable();
    const c = (r.data || []).find(x => x.cropId === body.cropId);
    if (!c) return reply(404, { error: "This draft is no longer available.", code: "HERO_DRAFT_UNAVAILABLE" });
    const key = body.style === "source" ? c.sourceKey : (c.jobs.find(j => j.style === body.style && j.status === "done") || {}).draftKey;
    if (!key || !store.ownedBy(user.id, key)) return reply(404, { error: "This draft is no longer available.", code: "HERO_DRAFT_UNAVAILABLE" });
    try { return reply(200, { base64: (await store.get(key)).toString("base64") }); } catch { return reply(503, { error: "Could not load this draft. Please try again.", code: "HERO_AUTH_UNAVAILABLE" }); }
  }
  if (action === "final") {
    const draftId = String(body.draftId || "");
    if (!DRAFT_ID.test(draftId)) return reply(400, { error: "This draft is not available.", code: "HERO_DRAFT_UNAVAILABLE" });
    const r = await rpc("hero_final_begin", { p_user: user.id, p_draft: draftId });
    if (!r.ok) return unavailable();
    return reply(r.data.ok ? 200 : (r.data.code === "NO_CREDITS" ? 402 : r.data.code === "HERO_DRAFT_UNAVAILABLE" ? 410 : 400), r.data);
  }
  if (action === "final_upload" || action === "final_stored") {
    const draftId = String(body.draftId || "");
    if (!DRAFT_ID.test(draftId)) return reply(400, { error: "This draft is not available.", code: "HERO_DRAFT_UNAVAILABLE" });
    const a = await rpc("hero_final_authorize", { p_user: user.id, p_draft: draftId });
    if (!a.ok) return unavailable();
    if (!a.data || a.data.state !== "delivered") return reply(409, { error: "This final has not been delivered yet.", code: "HERO_FINAL_NOT_DELIVERED" });
    const fk = store.finalKey(user.id, draftId, false), ck = store.finalKey(user.id, draftId, true);
    if (action === "final_stored") {
      if (!(await store.exists(fk))) return reply(409, { error: "The photograph was not uploaded.", code: "HERO_FINAL_NOT_UPLOADED" });
      const r = await rpc("hero_final_store", { p_user: user.id, p_draft: draftId, p_final: fk });
      return r.ok ? reply(200, r.data) : unavailable();
    }
    try { return reply(200, { finalUrl: await store.signedPut(fk, 900) }); } catch { return reply(503, { error: "Storage is temporarily unavailable.", code: "HERO_AUTH_UNAVAILABLE" }); }
  }
  if (action === "validation") {   // the existing quality-check result, kept with the draft (advisory; never affects billing)
    if (!/^[0-9a-f-]{36}$/.test(String(body.cropId || "")) || !HERO_STYLES.includes(body.style)) return reply(400, { error: "Bad request" });
    const r = await rpc("hero_job_validation", { p_user: user.id, p_crop: body.cropId, p_style: body.style, p_val: { state: String((body.validation || {}).state || ""), issues: Array.isArray((body.validation || {}).issues) ? body.validation.issues.map(x => String(x).slice(0, 240)).slice(0, 5) : [] } });
    return r.ok ? reply(200, r.data) : unavailable();
  }
  if (action === "context") {      // originating property and source image, for the compliance workflow of a later session
    if (!/^[0-9a-f-]{36}$/.test(String(body.cropId || ""))) return reply(400, { error: "Bad request" });
    const ctx = lineage.keepLineage(await lineage.compositionContext(user.id, body.cropId), heroCompliance(body.context));
    const r = await rpc("hero_crop_context", { p_user: user.id, p_crop: body.cropId, p_ctx: ctx });
    return r.ok ? reply(200, r.data) : unavailable();
  }
  if (action === "compliance_claim") {   // asked BEFORE a purchased final is uploaded or attached: only one request may do it, once
    if (!DRAFT_ID.test(String(body.draftId || ""))) return reply(400, { error: "Bad request" });
    const r = await rpc("hero_final_compliance_claim", { p_user: user.id, p_draft: body.draftId });
    return r.ok ? reply(200, r.data) : unavailable();
  }
  if (action === "compliance") {   // attachment state of a purchased final: attached, failed (with the reason) or pending
    if (!DRAFT_ID.test(String(body.draftId || ""))) return reply(400, { error: "Bad request" });
    // "attached" is recorded by project-manage once the original is linked; the browser cannot declare it (marketing prospects have no compliance page).
    if (body.state === "attached" && !((await lineage.compositionContext(user.id, body.draftId)) || {}).prospecting) return reply(200, { ok: true, recordedByServer: true });
    const r = await rpc("hero_final_compliance", { p_user: user.id, p_draft: body.draftId, p_state: String(body.state || ""), p_error: body.error ? String(body.error).slice(0, 300) : null });
    return r.ok ? reply(200, r.data) : unavailable();
  }
  // A private copy of the original photograph for listings without the photo library. Content-addressed: S3 rejects any other bytes.
  if (action === "original_upload") {
    const bytes = Number(body.bytes);
    if (!lineage.SHA.test(String(body.sha || "")) || !Number.isInteger(bytes) || bytes < 1 || bytes > 6 * 1024 * 1024) return reply(400, { error: "Bad request" });
    const key = lineage.originalKey(user.id, body.sha);
    try {
      if (await store.exists(key)) return reply(200, { exists: true });
      return reply(200, { url: await store.signedPut(key, 900, { sha256hex: body.sha, contentLength: bytes }), headers: { "Content-Type": "image/jpeg", "x-amz-checksum-sha256": Buffer.from(body.sha, "hex").toString("base64") } });
    } catch { return reply(503, { error: "Storage is temporarily unavailable.", code: "HERO_AUTH_UNAVAILABLE" }); }
  }
  if (action === "original") {   // the original recorded with one of the caller's own compositions; nothing else can be asked for
    const ctx = await lineage.compositionContext(user.id, body.cropId);
    if (!ctx || !ctx.lineage || !ctx.originalRef) return reply(404, { error: "No original is recorded with this composition.", code: "HERO_ORIGINAL_NOT_RECORDED" });
    const key = lineage.originalKey(user.id, ctx.originalRef);
    if (!(await store.exists(key))) return reply(404, { error: "The original has not finished uploading.", code: "HERO_ORIGINAL_PENDING" });
    try { return reply(200, { url: await store.signedGet(key, 600) }); } catch { return reply(503, { error: "Storage is temporarily unavailable.", code: "HERO_AUTH_UNAVAILABLE" }); }
  }
  // The browser cannot mark a final delivered or ask for a refund: the upscale function reports the real result from the server.
  if (action === "final_done" || action === "final_fail") return reply(400, { error: "Delivery is recorded by the server.", code: "HERO_SERVER_RECORDED" });
  return reply(400, { error: "Unknown action" });
};

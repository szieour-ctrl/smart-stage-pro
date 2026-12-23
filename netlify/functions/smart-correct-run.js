// smart-correct-run.js — Smart Correct on photographs already saved to a listing (UX-001 Phase 2).
//   POST { action:"quote",  count }                                    -> the counter and what a run of that size would use
//   POST { action:"start",  listingId, assetIds:[...], requestKey }    -> accepts the whole batch or none of it, then sends it to the engine
//   POST { action:"decide", runId, decision:"approve"|"keep_original" }
// The user comes from the signed-in token. Nothing here accepts a photograph from the browser: the engine reads the stored upload.
// Usage is recorded by smart-correct-report.js when a result has actually been saved; this function never charges.
"use strict";
const { rpc } = require("./lib/hero-orders-db");
const { authUser, getJson } = require("./lib/hero-auth");
const store = require("./lib/hero-store");
const inv = require("./lib/private-inventory");
const sc = require("./lib/sc-stored");
const { spendAccess, openingBalance } = require("./debit-credit");

const reply = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(obj) });
const STATUS = { NOT_OWNER: 403, FROZEN: 409, REGISTRY_NOT_ACTIVE: 409, NOT_ELIGIBLE: 409, NOT_REVIEWABLE: 409, SOURCE_NOT_IN_LISTING: 409, NO_SUB: 402, NO_CREDITS: 402 };
const fail = (d) => reply(STATUS[d && d.error] || 400, { error: (d && d.error) || "FAILED", code: (d && d.error) || "FAILED", balance: d && d.balance, cost: d && d.cost });
const down = () => reply(503, { error: "Smart Correct is temporarily unavailable. Nothing was charged.", code: "UNAVAILABLE" });
const idOk = (v) => typeof v === "string" && inv.UUID.test(v);
const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const mimeOf = (key) => MIME[String(key).split(".").pop().toLowerCase()] || "image/jpeg";
const LINK_SECONDS = 1800;   // the run itself closes after 30 minutes

const engineBase = () => (process.env.RAILWAY_SMART_CORRECT_UPLOAD_URL || process.env.RAILWAY_SMART_CORRECT_URL || "").replace(/\/$/, "");

async function account(userId) {
  const r = await getJson(`/rest/v1/users?id=eq.${userId}&select=role,subscription_status,created_at,package_access_expires_at&limit=1`);
  return r.status === 200 && Array.isArray(r.body) ? (r.body[0] || null) : undefined;
}

async function jobFor(run) {
  const put = async (key, type) => ({ url: await store.signedPut(sc.incoming(key), LINK_SECONDS, { contentType: type, unknownContent: true }), type });
  const type = mimeOf(run.resultKey);
  return { runId: run.runId, mimeType: mimeOf(run.sourceKey), sourceUrl: await store.signedGet(run.sourceKey, LINK_SECONDS),
    uploads: { result: await put(run.resultKey, type), processing: await put(run.processingKey, "image/jpeg"), thumb: await put(run.thumbKey, "image/jpeg"),
      download: type === "image/jpeg" ? null : await put(run.downloadKey, "image/jpeg") } };
}

async function start(user, body) {
  const { listingId, assetIds, requestKey } = body;
  if (!idOk(listingId) || !Array.isArray(assetIds) || !assetIds.length || assetIds.length > 50 || !assetIds.every(idOk)) return reply(400, { error: "BAD_SELECTION", code: "BAD_SELECTION" });
  const base = engineBase(), secret = process.env.RAILWAY_SECRET, site = (process.env.URL || process.env.SITE_URL || "").replace(/\/$/, "");
  if (!base || !secret || !site) return down();
  const u = await account(user.id);
  if (u === undefined) return down();
  const r = await rpc("sc_runs_create", { p_user: user.id, p_listing: listingId, p_sources: assetIds, p_request_key: String(requestKey || ""),
    p_can_spend: !!(u && spendAccess(u).ok), p_opening_balance: openingBalance(u) });
  if (!r.ok) return down();
  if (!r.data.ok) return fail(r.data);

  const send = r.data.runs.filter((x) => x.dispatch && inv.ownedBy(user.id, x.sourceKey));
  if (send.length) {
    let accepted = false;
    try {
      const jobs = [];
      for (const run of send) jobs.push(await jobFor(run));
      const res = await sc.postSigned(`${base}/correct-stored`, "dispatch", { jobs, callbackUrl: `${site}/.netlify/functions/smart-correct-report` }, secret);
      accepted = res.status === 202;
    } catch (e) { console.error("smart-correct-run dispatch:", e.message); }
    if (!accepted) {   // nothing was started: close the runs (nothing is counted or charged) and say so
      for (const run of send) await rpc("sc_run_complete", { p_run: run.runId, p_ok: false, p_error: "DISPATCH_FAILED", p_sha: null, p_bytes: null, p_width: null,
        p_height: null, p_report: {}, p_has_processing: false, p_has_thumb: false, p_has_download: false, p_can_spend: false, p_opening_balance: 0 });
      return reply(502, { error: "Smart Correct could not be started. Nothing was charged.", code: "DISPATCH_FAILED" });
    }
  }
  return reply(202, { ok: true, runs: r.data.runs.map((x) => ({ runId: x.runId, assetId: x.sourceAssetId, state: x.state })) });
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  let body; try { body = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid JSON" }); }
  const user = await authUser(event);
  if (!user) return reply(401, { error: "Unauthorized", code: "UNAUTHORIZED" });

  if (body.action === "quote") {
    const count = Number.isInteger(body.count) && body.count >= 0 && body.count <= 50 ? body.count : null;
    if (count === null) return reply(400, { error: "BAD_COUNT", code: "BAD_COUNT" });
    const q = await rpc("sc_quote", { p_user: user.id, p_count: count });
    const bal = await getJson(`/rest/v1/credit_ledger?user_id=eq.${user.id}&select=balance_after&order=created_at.desc&limit=1`);
    const u = await account(user.id);
    if (!q.ok || bal.status !== 200 || u === undefined) return down();
    const balance = bal.body[0] ? bal.body[0].balance_after : openingBalance(u);
    return reply(200, { ok: true, total: q.data.total, charged: q.data.charged, inflight: q.data.inflight, owed: q.data.owed, balance,
      sufficient: q.data.owed === 0 || (balance >= q.data.owed && !!(u && spendAccess(u).ok)) });
  }
  if (body.action === "start") return start(user, body);
  if (body.action === "decide") {
    if (!idOk(body.runId) || !["approve", "keep_original"].includes(body.decision)) return reply(400, { error: "BAD_REQUEST", code: "BAD_REQUEST" });
    const r = await rpc("sc_run_decide", { p_user: user.id, p_run: body.runId, p_decision: body.decision });
    if (!r.ok) return down();
    return r.data.ok ? reply(200, r.data) : fail(r.data);
  }
  return reply(400, { error: "Unknown action", code: "BAD_ACTION" });
};

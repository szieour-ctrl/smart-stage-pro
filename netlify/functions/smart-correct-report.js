// smart-correct-report.js — the engine reports a finished Smart Correct run (UX-001 Phase 2). Server to server only.
// Accepted only with a fresh signature made with the shared secret. The server itself reads the uploaded result, checks its
// fingerprint and file type, copies it to a location the engine never had access to, and only then records it (counted once).
// Safe to repeat: a second report for the same run changes and charges nothing.
"use strict";
const crypto = require("crypto");
const { rpc } = require("./lib/hero-orders-db");
const { getJson } = require("./lib/hero-auth");
const store = require("./lib/hero-store");
const inv = require("./lib/private-inventory");
const sc = require("./lib/sc-stored");
const { spendAccess, openingBalance } = require("./debit-credit");

const reply = (statusCode, obj) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(obj) });
const retry = () => reply(503, { error: "UNAVAILABLE" });   // the engine sends the report again
const TYPE = { png: "image/png", webp: "image/webp" };
const typeOf = (key) => TYPE[key.split(".").pop()] || "image/jpeg";
const int = (v) => (Number.isInteger(v) && v > 0 && v < 100000 ? v : null);

function finish(args) {
  return rpc("sc_run_complete", { p_sha: null, p_bytes: null, p_width: null, p_height: null, p_report: {}, p_has_processing: false, p_has_thumb: false,
    p_has_download: false, p_can_spend: false, p_opening_balance: 0, p_error: null, ...args });
}
// copy one verified upload from its scratch key to the stored key; returns the bytes, or null if it is missing or not what it should be
async function take(userId, key, type, maxBytes, expectSha) {
  const from = sc.incoming(key);
  const h = await store.head(from);
  if (!h || !h.size || h.size > maxBytes) return null;
  const bytes = await store.get(from);
  if (inv.sniff(bytes) !== type || !inv.ownedBy(userId, key)) return null;
  if (expectSha && crypto.createHash("sha256").update(bytes).digest("hex") !== expectSha) return null;   // checked before anything is stored
  await store.put(key, bytes, type);
  return bytes;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "");
  const h = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (!sc.verify(process.env.RAILWAY_SECRET, "report", h, raw)) return reply(401, { error: "Unauthorized" });
  let body; try { body = JSON.parse(raw); } catch { return reply(400, { error: "Invalid JSON" }); }
  if (typeof body.runId !== "string" || !inv.UUID.test(body.runId)) return reply(400, { error: "BAD_RUN" });

  const g = await rpc("sc_run_get", { p_run: body.runId });
  if (!g.ok) return retry();
  const run = g.data;
  if (!run.ok) return reply(404, { error: "NOT_FOUND" });
  const keys = [run.resultKey, run.processingKey, run.thumbKey, run.downloadKey];
  const cleanup = () => store.del(keys.map(sc.incoming)).catch(() => {});
  if (run.state !== "running") { await cleanup(); return reply(200, { ok: true, duplicate: true, state: run.state }); }

  if (body.ok !== true) {
    const r = await finish({ p_run: body.runId, p_ok: false, p_error: String(body.error || "ENGINE_FAILED").slice(0, 300) });
    if (!r.ok) return retry();
    await cleanup();
    return reply(200, { ok: true, state: "failed" });
  }

  let result, flags = { p_has_processing: false, p_has_thumb: false, p_has_download: false };
  try {
    result = inv.SHA.test(body.resultSha256 || "") ? await take(run.userId, run.resultKey, typeOf(run.resultKey), inv.MAX_NATIVE_BYTES, body.resultSha256) : null;
    if (!result) {   // altered, truncated or missing: never recorded, never charged
      const r = await finish({ p_run: body.runId, p_ok: false, p_error: "RESULT_NOT_VERIFIED" });
      if (!r.ok) return retry();
      await cleanup();
      return reply(422, { error: "RESULT_NOT_VERIFIED" });
    }
    if (body.hasProcessing) flags.p_has_processing = !!(await take(run.userId, run.processingKey, "image/jpeg", inv.MAX_COPY_BYTES));
    if (body.hasThumb) flags.p_has_thumb = !!(await take(run.userId, run.thumbKey, "image/jpeg", inv.MAX_COPY_BYTES));
    if (body.hasDownload) flags.p_has_download = !!(await take(run.userId, run.downloadKey, "image/jpeg", inv.MAX_NATIVE_BYTES));
  } catch (e) { console.error("smart-correct-report storage:", e.message); return retry(); }

  const acct = await getJson(`/rest/v1/users?id=eq.${run.userId}&select=role,subscription_status,created_at,package_access_expires_at&limit=1`);
  if (acct.status !== 200 || !Array.isArray(acct.body)) return retry();
  const u = acct.body[0] || null;
  const r = await finish({ p_run: body.runId, p_ok: true, p_sha: body.resultSha256, p_bytes: result.length, p_width: int(body.width), p_height: int(body.height),
    p_report: body.report && typeof body.report === "object" ? body.report : {}, ...flags,
    p_can_spend: !!(u && spendAccess(u).ok), p_opening_balance: openingBalance(u) });
  if (!r.ok || !r.data) return retry();
  await cleanup();
  if (!r.data.ok) return reply(409, { error: r.data.error || "REFUSED" });
  return reply(200, { ok: true, duplicate: !!r.data.duplicate, state: r.data.state });
};

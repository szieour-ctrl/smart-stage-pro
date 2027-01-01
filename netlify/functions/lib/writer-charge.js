// lib/writer-charge.js — what a script costs. Sam's rule (Dec 31, 2026): narration is handled like AI Motion, and iterations are
// charged 3 Images. A listing's first finished script carries no charge here; each rewrite is debited before it runs and
// returned if it produces no script.
"use strict";
const https = require("https");
const { internalKey } = require("./internal-call-lib");

const REWRITE_IMAGES = 3;

function debitCredit(userId, cost, reason, isRefund = false) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${process.env.SITE_URL}/.netlify/functions/debit-credit`);
    const body = JSON.stringify({ userId, cost, reason, isRefund });
    const req = https.request({ hostname: url.hostname, path: url.pathname, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "x-internal-key": internalKey(url) } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => { let parsed = {}; try { parsed = JSON.parse(data || "{}"); } catch { /* status is enough */ } resolve({ status: res.statusCode, data: parsed }); });
    });
    req.on("error", reject);
    req.end(body);
  });
}

// Returns the Images of a run that gave no script. A failure here is logged for a manual ledger correction.
async function refund(userId, cost, jobId) {
  if (!cost) return false;
  try {
    const r = await debitCredit(userId, cost, "script_rewrite_refund_failed_run", true);
    if (r.status === 200) return true;
    console.error(`CRITICAL: script rewrite refund failed (status ${r.status}) user=${userId} job=${jobId} images=${cost}`);
  } catch (err) { console.error(`CRITICAL: script rewrite refund failed (${err.message}) user=${userId} job=${jobId} images=${cost}`); }
  return false;
}

module.exports = { REWRITE_IMAGES, debitCredit, refund };

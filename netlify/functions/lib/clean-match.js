// clean-match.js — exact-match lookup of the clean asset behind a previously downloaded SSP final.
// A subscriber may upload a final they downloaded earlier as Camera Ready. That upload keeps its embedded disclosure and is never
// altered. If THIS subscriber's project already holds the staged image that produced those exact bytes, and a private clean copy is
// linked to it, the clean copy can be offered. The check is a byte-for-byte SHA-256 comparison: no image analysis, no AI, no paid call.
"use strict";
const crypto = require("crypto");
const sha256Hex = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const HASH_RE = /^[0-9a-f]{64}$/;
// rows: [{ cloudinary_staged_url, clean_s3_key, badge_type }] already restricted to this user and project, and to rows with a clean copy.
// fetchBytes(url) -> Buffer|null. Returns the first row whose staged bytes hash to `want`, else null. Never throws on one bad row.
async function findVerifiedClean(rows, fetchBytes, want, limit = 25) {
  if (!HASH_RE.test(String(want || ""))) return null;
  for (const r of (rows || []).slice(0, limit)) {
    if (!r || !r.cloudinary_staged_url || !r.clean_s3_key) continue;
    try { const b = await fetchBytes(r.cloudinary_staged_url); if (b && sha256Hex(b) === want) return { cleanKey: r.clean_s3_key, badgeType: r.badge_type || null, stagedUrl: r.cloudinary_staged_url }; } catch (e) { /* skip this row */ }
  }
  return null;
}
module.exports = { sha256Hex, findVerifiedClean, HASH_RE };

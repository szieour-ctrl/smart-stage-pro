// lib/disclosure-original.js — the original photograph behind a Hero Shot, published through the listing asset registry (GAP-001B, Dec 21, 2026).
// There is ONE public disclosure copy per source photograph (media_assets, disclosure_class 'original_disclosure', parent = the private source).
// Nothing is guessed: only a Hero Shot whose lineage is 'exact' resolves. The private-inventory key is never exposed and no URL is built from it.
// Registry = source of truth; the SQL functions (20261222_gap001b_disclosure_original.sql) re-verify owner, lineage, listing state and key shape.
"use strict";
const crypto = require("crypto");
const { rpc } = require("./hero-orders-db");
const store = require("./hero-store");
const inv = require("./private-inventory");

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const slugRoom = (s) => String(s || "photo").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "photo";
const publicUrl = (key) => `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.S3_REGION}.amazonaws.com/${key}`;

// Publishes (or reuses) the disclosure copy. On ANY failure the Hero Shot is untouched and an actionable pending requirement is recorded
// (the database ignores Hero Shots on inactive/frozen listings), so the failure is never silent and recovery is simply calling this again: idempotent.
// returns { ok:true, assetId, s3Key, url, reused } or { ok:false, error, pending }
async function publishDisclosureOriginal(userId, stagedId) {
  const r = await attempt(userId, stagedId);
  if (r.ok) return r;
  if (r.error === "UNAVAILABLE") return { ...r, pending: false };   // nothing could be recorded either; the caller reports it and the owner retries
  let pending = false;
  try { const m = await rpc("disclosure_requirement_mark", { p_user: userId, p_staged: stagedId, p_reason: r.error }); pending = !!(m.ok && m.data && m.data.ok && m.data.state === "pending"); } catch (e) { /* reported below */ }
  return { ...r, pending };
}
async function attempt(userId, stagedId) {
  const src = await rpc("disclosure_original_source", { p_user: userId, p_staged: stagedId });
  if (!src.ok) return { ok: false, error: "UNAVAILABLE" };
  const s = src.data;
  if (!s || !s.ok) return { ok: false, error: (s && s.error) || "REFUSED" };
  if (s.existing) return { ok: true, reused: true, assetId: s.existing.asset_id, s3Key: s.existing.s3_key, url: publicUrl(s.existing.s3_key) };

  // what is copied: the working copy (<=3000 px, <=4 MB) if there is one, else the native file when small enough; larger is refused, never recompressed here
  const fromKey = s.source.processing_key || s.source.s3_key;
  if (!inv.ownedBy(userId, fromKey)) return { ok: false, error: "BAD_SOURCE" };
  const h = await store.head(fromKey);
  if (!h) return { ok: false, error: "SOURCE_MISSING" };
  if (h.size > inv.MAX_COPY_BYTES) return { ok: false, error: "TOO_LARGE" };
  const bytes = await store.get(fromKey);
  const type = inv.sniff(bytes);
  if (!type || !EXT[type]) return { ok: false, error: "BAD_TYPE" };
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  const key = `listings/${s.slug}/originals/${slugRoom(s.room)}-${String(s.source.sha256 || sha).slice(0, 12)}.${EXT[type]}`;

  await store.put(key, bytes, type);
  const t = await store.head(key);
  if (!t || t.size !== bytes.length) { await store.del(key).catch(() => {}); return { ok: false, error: "COPY_FAILED" }; }
  const r = await rpc("disclosure_original_register", { p_user: userId, p_staged: stagedId, p_key: key, p_url: publicUrl(key), p_sha: sha, p_bytes: bytes.length, p_width: s.source.width || null, p_height: s.source.height || null });
  if (!r.ok || !r.data || !r.data.ok) { await store.del(key).catch(() => {}); return { ok: false, error: (r.data && r.data.error) || "UNAVAILABLE" }; }
  // a concurrent request published first: its object is the one in the registry, ours is a stray copy under the same deterministic key space
  if (r.data.reused && r.data.s3_key !== key) await store.del(key).catch(() => {});
  return { ok: true, reused: !!r.data.reused, assetId: r.data.asset_id, s3Key: r.data.s3_key, url: publicUrl(r.data.s3_key) };
}

// staged final URLs -> { [stagedUrl]: publicUrl } for exact-lineage Hero Shots that have a published disclosure copy. Anything else is simply absent.
async function resolveHeroOriginals(stagedUrls) {
  const urls = [...new Set((stagedUrls || []).filter((u) => typeof u === "string" && u))];
  if (!urls.length) return {};
  const r = await rpc("compliance_hero_originals", { p_staged_urls: urls });
  if (!r.ok || !Array.isArray(r.data)) return {};
  const out = {};
  for (const row of r.data) if (row.staged_url && row.original_key && /^listings\/[^/]+\/originals\//.test(row.original_key)) out[row.staged_url] = publicUrl(row.original_key);
  return out;
}

async function readiness(userId, listingId) {
  const r = await rpc("disclosure_ready", { p_user: userId, p_listing: listingId });
  return r.ok && r.data ? r.data : { ok: false, error: "UNAVAILABLE" };
}
// staged final URLs still waiting for a required disclosure: the Compliance Page does not publish these as ready
async function pendingStaged(stagedUrls) {
  const urls = [...new Set((stagedUrls || []).filter((u) => typeof u === "string" && u))];
  if (!urls.length) return new Set();
  const r = await rpc("compliance_pending_staged", { p_staged_urls: urls });
  return new Set(r.ok && Array.isArray(r.data) ? r.data.map((x) => x.staged_url) : []);
}

module.exports = { readiness, pendingStaged, publishDisclosureOriginal, resolveHeroOriginals, slugRoom };

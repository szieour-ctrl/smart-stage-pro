// agent-marketing-finals-lib.js — permanent copies of completed Agent Marketing Reels (Sam, Dec 24, 2026).
// A finished render sits in the draft area, which is meant to be temporary. The completed file of each format is copied, once, to a private
// permanent key that belongs to the PROJECT, so there is one permanent file per Reel per format: opening or downloading
// never copies again, and a re-render overwrites the earlier copy (the bucket is versioned, so S3 keeps the old version
// unless a noncurrent-version rule removes it). Drafts, superseded renders and
// working files are not touched here; whatever expiry rules apply to them stay as they are. Nothing is rendered or charged.
"use strict";

const DRAFT_PREFIX = "smart-stage-reel-drafts/";
const FINAL_PREFIX = "smart-stage-reel-finals/agent-marketing/";
const FORMATS = ["9x16", "16x9"];

const finalKey = (projectId, fmt) => `${FINAL_PREFIX}${projectId}/${fmt}.mp4`;
const isFinal = (key) => String(key || "").startsWith(FINAL_PREFIX);

// The file to serve for each format of a finished job: the permanent copy when there is one, else the draft.
function keysFor(job) {
  const r = (job && job.result) || {}, out = {};
  for (const [f, k] of Object.entries(r.keys || {})) out[f] = (r.finals && r.finals[f] && r.finalSources && r.finalSources[f] === k) ? r.finals[f] : k;
  return out;
}

const missingError = (e) => !!e && (e.name === "NoSuchKey" || e.name === "NotFound" || (e.$metadata && e.$metadata.httpStatusCode === 404));

/**
 * Preserves one finished job. store: { copy(src, dest), size(key) }. db(method, table, body, query) is the Supabase call.
 * Returns { state: "preserved" | "skipped" | "retry", copied, missing }. Never deletes a file.
 */
async function preserve(job, { store, db }) {
  if (!job || job.status !== "done" || !job.result) return { state: "skipped", copied: 0, missing: 0 };
  const save = async (result) => {
    const u = await db("PATCH", "agent_marketing_jobs", { result }, `?id=eq.${encodeURIComponent(job.id)}&status=eq.done`);
    if (u && u.status >= 300) throw new Error("could not record the permanent copy");
    job.result = result;
  };
  const list = await db("GET", "agent_marketing_jobs", null, `?project_id=eq.${encodeURIComponent(job.project_id)}&status=eq.done&select=id,result,updated_at`);
  if (!list || list.status >= 300 || !Array.isArray(list.data)) return { state: "retry", copied: 0, missing: 0 };
  const newer = list.data.some((o) => o.id !== job.id && String(o.updated_at) > String(job.updated_at));
  const result = { ...job.result, finals: { ...(job.result.finals || {}) }, finalSources: { ...(job.result.finalSources || {}) }, bytes: { ...(job.result.bytes || {}) }, missing: { ...(job.result.missing || {}) } };
  if (newer) { await save({ ...result, preservedAt: new Date().toISOString(), superseded: true }); return { state: "skipped", copied: 0, missing: 0 }; }
  delete result.superseded;
  let copied = 0, missing = 0, failed = false;
  const written = [];
  for (const fmt of FORMATS) {
    const src = (job.result.keys || {})[fmt];
    if (!src || !String(src).startsWith(DRAFT_PREFIX)) continue;
    if (result.finals[fmt] && result.finalSources[fmt] === src) continue;          // already preserved: nothing to do
    if (result.missing[fmt] === src) { missing++; continue; }                        // expired before it could be saved; never re-rendered
    const dest = finalKey(job.project_id, fmt);
    try {
      await store.copy(src, dest);
      result.finals[fmt] = dest; result.finalSources[fmt] = src; written.push(fmt); copied++;
      try { result.bytes[fmt] = await store.size(dest); } catch (e) { /* the size is for reporting only */ }
    } catch (e) {
      if (missingError(e)) { result.missing[fmt] = src; missing++; }
      else { failed = true; console.error("agent-marketing preserve failed:", job.id, fmt, e.name || "", e.message); }
    }
  }
  // An earlier render of this project no longer owns a permanent file that has just been replaced.
  for (const other of list.data) {
    if (other.id === job.id || !other.result || !other.result.finals) continue;
    const finals = { ...other.result.finals }, sources = { ...(other.result.finalSources || {}) };
    const lost = written.filter((f) => finals[f]);
    if (!lost.length) continue;
    lost.forEach((f) => { delete finals[f]; delete sources[f]; });
    await db("PATCH", "agent_marketing_jobs", { result: { ...other.result, finals, finalSources: sources } }, `?id=eq.${encodeURIComponent(other.id)}`);
  }
  if (!failed) result.preservedAt = new Date().toISOString(); else delete result.preservedAt;
  await save(result);
  return { state: failed ? "retry" : "preserved", copied, missing };
}

// The S3 side. Kept apart so the rules above can be tested without AWS.
function s3Store(env = process.env) {
  const { S3Client, CopyObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");
  const s3 = new S3Client({ region: env.S3_REGION, credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } });
  const Bucket = env.S3_BUCKET_NAME;
  return {
    async copy(src, dest) { await s3.send(new CopyObjectCommand({ Bucket, CopySource: `${Bucket}/${src}`, Key: dest })); },
    async size(key) { const h = await s3.send(new HeadObjectCommand({ Bucket, Key: key })); return h.ContentLength; },
  };
}

module.exports = { DRAFT_PREFIX, FINAL_PREFIX, FORMATS, finalKey, isFinal, keysFor, preserve, s3Store };

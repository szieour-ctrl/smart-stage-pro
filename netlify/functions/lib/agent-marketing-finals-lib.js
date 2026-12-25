// agent-marketing-finals-lib.js — permanent copies of completed Agent Marketing Reels (Sam, Dec 24, 2026).
// A finished render sits in the draft area, which is meant to be temporary. The latest completed file of EACH format is
// copied, once, to a private permanent key that belongs to the PROJECT, so there is one permanent file per Reel per format:
// opening or downloading never copies again, and a re-render overwrites the earlier copy (the bucket is versioned, so S3
// keeps the old version unless a noncurrent-version rule removes it). A copy counts only after it is verified: the render
// belongs to the project's owner, size and fingerprint match the source, and the copy can be read back as a video.
// Nothing is rendered, charged or deleted here.
//
// Expiry (prepared for review, OFF): a draft may only expire once it has been marked. Marking happens only for a render
// whose permanent copy is verified (or that a newer verified render replaces), and only for renders made on or after
// RETIRE_AFTER. It stays null until Sam approves the lifecycle rules; with null, nothing is ever marked.
"use strict";

const DRAFT_PREFIX = "smart-stage-reel-drafts/";
const FINAL_PREFIX = "smart-stage-reel-finals/agent-marketing/";
const FORMATS = ["9x16", "16x9"];
const RETIRE_AFTER = null;                                  // ISO date set only when the lifecycle rules are approved
const RETIRE_TAG = "ssp-retention=superseded";              // the tag the draft expiry rule filters on

const finalKey = (projectId, fmt) => `${FINAL_PREFIX}${projectId}/${fmt}.mp4`;
const isFinal = (key) => String(key || "").startsWith(FINAL_PREFIX);

// The file to serve for each format of a finished job: the permanent copy when there is one, else the draft.
function keysFor(job) {
  const r = (job && job.result) || {}, out = {};
  for (const [f, k] of Object.entries(r.keys || {})) out[f] = (r.finals && r.finals[f] && r.verified && r.verified[f] && r.verified[f].source === k) ? r.finals[f] : k;
  return out;
}

const missingError = (e) => !!e && (e.name === "NoSuchKey" || e.name === "NotFound" || (e.$metadata && e.$metadata.httpStatusCode === 404));

/** The copy is the same file as the source and can be read back as a video. Returns the record to keep, or null. */
async function verify(src, dest, store) {
  const [a, b] = [await store.head(src), await store.head(dest)];
  if (!a.size || a.size !== b.size || !a.etag || a.etag !== b.etag) return null;
  const start = await store.start(dest);                                         // first 12 bytes, read with the app's own access
  if (!start || start.length < 8 || Buffer.from(start).slice(4, 8).toString("latin1") !== "ftyp") return null;
  return { source: src, size: b.size, etag: b.etag, at: new Date().toISOString() };
}

/**
 * Preserves one finished job. store: { copy, head, start, retire }. db(method, table, body, query) is the Supabase call.
 * Returns { state: "preserved" | "skipped" | "retry" | "blocked", copied, missing, retired }. Never deletes a file.
 */
async function preserve(job, { store, db, retireAfter = RETIRE_AFTER }) {
  const none = (state) => ({ state, copied: 0, missing: 0, retired: 0 });
  if (!job || job.status !== "done" || !job.result) return none("skipped");
  const patch = async (id, result) => {
    const u = await db("PATCH", "agent_marketing_jobs", { result }, `?id=eq.${encodeURIComponent(id)}&status=eq.done`);
    if (u && u.status >= 300) throw new Error("could not record the permanent copy");
  };
  const pid = encodeURIComponent(job.project_id);
  const list = await db("GET", "agent_marketing_jobs", null, `?project_id=eq.${pid}&status=eq.done&select=id,user_id,result,created_at`);
  const project = await db("GET", "agent_marketing_projects", null, `?id=eq.${pid}&select=user_id&limit=1`);
  if (!list || list.status >= 300 || !Array.isArray(list.data) || !project || project.status >= 300 || !Array.isArray(project.data)) return none("retry");
  const self = list.data.find((o) => o.id === job.id);
  const owner = project.data[0] && project.data[0].user_id;
  if (!self || !owner || self.user_id !== owner) { console.error("agent-marketing preserve: owner does not match, nothing copied:", job.id); return none("blocked"); }
  const newerFor = (fmt) => list.data.some((o) => o.id !== job.id && ((o.result || {}).keys || {})[fmt] && String(o.created_at) > String(self.created_at));

  const r = job.result;
  const result = { ...r, finals: { ...(r.finals || {}) }, finalSources: { ...(r.finalSources || {}) }, verified: { ...(r.verified || {}) }, bytes: { ...(r.bytes || {}) }, missing: { ...(r.missing || {}) }, retired: { ...(r.retired || {}) } };
  let copied = 0, missing = 0, retired = 0, failed = false, superseded = 0, formats = 0;
  const written = [];
  for (const fmt of FORMATS) {
    const src = (r.keys || {})[fmt];
    if (!src || !String(src).startsWith(DRAFT_PREFIX)) continue;
    formats++;
    if (newerFor(fmt)) { superseded++; continue; }                                  // a newer render of this format is the one to keep
    if (result.verified[fmt] && result.verified[fmt].source === src) continue;     // already preserved and verified
    if (result.missing[fmt] === src) { missing++; continue; }                       // expired before it could be saved; never re-rendered
    const dest = finalKey(job.project_id, fmt);
    try {
      await store.copy(src, dest);
      const ok = await verify(src, dest, store);
      if (!ok) { failed = true; console.error("agent-marketing preserve: copy did not verify:", job.id, fmt); continue; }
      result.finals[fmt] = dest; result.finalSources[fmt] = src; result.verified[fmt] = ok; result.bytes[fmt] = ok.size; written.push(fmt); copied++;
    } catch (e) {
      if (missingError(e)) { result.missing[fmt] = src; missing++; }
      else { failed = true; console.error("agent-marketing preserve failed:", job.id, fmt, e.name || "", e.message); }
    }
  }
  if (formats && superseded === formats) result.superseded = true; else delete result.superseded;

  // An earlier render no longer owns a permanent file that has just been replaced.
  for (const other of list.data) {
    if (other.id === job.id || !other.result || !other.result.finals) continue;
    const lost = written.filter((f) => other.result.finals[f]);
    if (!lost.length) continue;
    const next = { ...other.result, finals: { ...other.result.finals }, finalSources: { ...(other.result.finalSources || {}) }, verified: { ...(other.result.verified || {}) } };
    lost.forEach((f) => { delete next.finals[f]; delete next.finalSources[f]; delete next.verified[f]; });
    other.result = next;
    await patch(other.id, next);
  }

  // Temporary copies may expire only now: for each format whose verified permanent copy is current, mark this project's drafts.
  if (retireAfter && store.retire) {
    for (const fmt of written) {
      for (const o of list.data) {
        const src = (((o.id === job.id ? job : o).result || {}).keys || {})[fmt];
        if (!src || !String(src).startsWith(`${DRAFT_PREFIX}agent-marketing/`) || o.user_id !== owner) continue;
        if (String(o.created_at) < retireAfter) continue;                           // files from before approval are left alone
        try { await store.retire(src); retired++; if (o.id === job.id) result.retired[fmt] = src; }
        catch (e) { if (!missingError(e)) console.error("agent-marketing retire failed:", o.id, fmt, e.message); }
      }
    }
  }
  if (!failed) result.preservedAt = new Date().toISOString(); else delete result.preservedAt;
  await patch(job.id, result);
  job.result = result;
  return { state: failed ? "retry" : (copied || !superseded ? "preserved" : "skipped"), copied, missing, retired };
}

// The S3 side. Kept apart so the rules above can be tested without AWS.
function s3Store(env = process.env) {
  const { S3Client, CopyObjectCommand, HeadObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
  const s3 = new S3Client({ region: env.S3_REGION, credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } });
  const Bucket = env.S3_BUCKET_NAME;
  return {
    async copy(src, dest) { await s3.send(new CopyObjectCommand({ Bucket, CopySource: `${Bucket}/${src}`, Key: dest })); },
    async head(key) { const h = await s3.send(new HeadObjectCommand({ Bucket, Key: key })); return { size: h.ContentLength, etag: h.ETag }; },
    async start(key) { const g = await s3.send(new GetObjectCommand({ Bucket, Key: key, Range: "bytes=0-11" })); return Buffer.from(await g.Body.transformToByteArray()); },
    // Copying a draft onto itself dates it today, so "seven days" counts from when it was replaced, not from when it was made.
    async retire(key) { await s3.send(new CopyObjectCommand({ Bucket, CopySource: `${Bucket}/${key}`, Key: key, MetadataDirective: "REPLACE", ContentType: "video/mp4", TaggingDirective: "REPLACE", Tagging: RETIRE_TAG })); },
  };
}

module.exports = { DRAFT_PREFIX, FINAL_PREFIX, FORMATS, RETIRE_AFTER, RETIRE_TAG, verify, finalKey, isFinal, keysFor, preserve, s3Store };

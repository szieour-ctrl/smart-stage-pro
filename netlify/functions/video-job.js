// video-job.js — Netlify Function
// Smart Stage PRO Plus — video job creation, status polling, frame listing
//
// Routes via ?action= parameter, same pattern as project-manage.js
//
// CHANGED (this session) — generateAutoSelection() itself moved to
// autoSelect-background.js (see that file's header for the timeout postmortem
// that caused the move); this file no longer calls it directly, only
// dispatches to it. applyAutoSelectionPlan is kept imported but is NOT YET
// called anywhere in this file — it exists for a future pass where
// action=create/regenerate actually consumes a user-confirmed plan
// server-side; right now the frontend (build-video-demo.html) applies the
// plan client-side onto its own frame shape and funnels everything through
// buildRealFrame() same as any manually-built frame, so this backend-side
// application never fires yet. Flagged here rather than silently dropping
// the import, since removing it would look like an accidental deletion to
// anyone reading this file next.
const { applyAutoSelectionPlan } = require("./autoSelect");
const { selfBase } = require("./lib/self-dispatch-lib");   // Nov 5, 2026: background jobs stay on the deploy that received the request
//
// ── Sep 24, 2026 — Trial + Listing Package ──────────────────────────────
//   - Trial is Ken Burns only: TRIAL_KLING_ALLOTMENT is 0 AND create/
//     regenerate reject any AI Motion frame for a trial account
//     (ai_motion_not_in_trial). Previously a trial user could buy extra
//     AI Motion frames at 5 Images each.
//   - Listing Package ($59): each package adds 1 included video (free at
//     download, via the same trial_video_free flag) and 2 AI Motion frames.
//     Package pools are LIFETIME, not monthly — stored in the same
//     kling_motion_usage / video_quota_usage tables under a fixed
//     period_start of 1970-01-01 (LIFETIME_PERIOD).
//   - create/regenerate refuse accounts whose trial or package window has
//     ended (no_active_subscription). Free pool frames and included videos
//     never reach debit-credit.js, so this has to be checked here too.
//   - callDebitCredit sends INTERNAL_API_KEY (debit-credit.js now requires
//     it for server-to-server calls, and for every refund).
//
// ── KLING MOTION POOL MODEL (July 13, 2026 — REPLACES the old
// generation-count-gated "first 3 Kling frames free on generation #1
// only" rule) ─────────────────────────────────────────────────────────
//
//   - Ken Burns frames: still free at generation, still only cost a flat
//     1 Image at download (see BASE_VIDEO_COST). Unchanged.
//   - Kling Motion frames: every subscriber gets a flat MONTHLY pool of
//     free Kling frames by tier (MONTHLY_KLING_ALLOTMENT: 10 Solo / 24
//     Team / 80 Brokerage), use-it-or-lose-it — does NOT roll over like
//     the Image allocation does. This pool is drawn down by EVERY Kling
//     frame in ANY generation event (action=create OR action=regenerate),
//     for ANY video that subscriber creates that month, in request order.
//     Once it's empty, every further Kling frame that billing period
//     costs KLING_IMAGE_COST_PER_FRAME (5) Images — charged the moment
//     Generate/Regenerate is clicked, synchronously, before the job is
//     dispatched to Railway. Never refundable for user-side reasons, only
//     for genuine platform failures (see calculateKlingCharge and its
//     call sites' catch blocks).
//   - There is NO MORE distinction between "generation #1" and "any later
//     iteration" for Kling billing — see calculateKlingCharge's header
//     comment. generation_count on video_jobs still tracks how many times
//     a job has been (re)generated, but it's now purely a display/
//     bookkeeping field, not a billing branch.
//   - The monthly video-creation quota (MONTHLY_VIDEO_LIMIT: 5/12/40) is
//     a SEPARATE, independent resource from the Kling pool — see
//     checkVideoQuota's comment. It no longer hard-blocks video creation;
//     it's tracked purely for reporting ("video #6 of 5 included").
//
// action=frames      — returns staged images for a listing, for the agent's
//                       photo selection UI
// action=create      — FIRST generation of a video. Charges Images for any
//                       Kling frames beyond the subscriber's remaining
//                       monthly pool balance — see calculateKlingCharge.
//                       Ken Burns and the flat assembly fee are NOT charged
//                       here; those wait for action=download. If the Image
//                       debit fails (insufficient balance), the job is never
//                       created and Railway is never called.
// action=regenerate  — any generation after the first. Increments
//                       generation_count. Draws from the SAME shared
//                       monthly Kling pool as action=create — no special
//                       "no allowance left" branch anymore. Same
//                       debit-before-dispatch pattern as action=create.
// action=status      — polls Supabase for job status/progress. Deliberately
//                       does NOT return the finished output URLs — see
//                       action=download for why.
// action=download    — charges the flat assembly fee + any Ken Burns frame
//                       cost (Kling was already charged at generation, see
//                       above). Charges once on first download, idempotent
//                       for repeat downloads, and is the only place the
//                       real output URLs are ever returned. ALSO consumes
//                       one slot from the plan's monthly video-creation
//                       quota-reporting counter — see consumeVideoQuotaSlot.
//                       Video quota, Kling pool, and Image balance are all
//                       independent; running out of one does not block
//                       the others.
//
// CRITICAL: This function reads from listings/staged_images (existing
// PRO tables) but only ever WRITES to video_jobs/video_job_frames (new
// tables). Credit debits reuse the exact same ledger pattern as
// debit-credit.js — do not invent new credit math here.
//
// SCHEMA CHANGE NEEDED before this deploys — see migration note near
// MAX_FRAMES_PER_JOB below: video_jobs needs a new generation_count column
// (integer, default 0) and a video_quota_charged_at column (timestamp,
// nullable) alongside the existing credits_used/credits_charged_at. ALSO
// needs a new `kling_motion_usage` table — see getKlingPoolStatus's
// comment for the exact shape.

const https = require("https");
const crypto = require("crypto");

// MIGRATED (Aug 25, 2026 — Cloudinary→S3 finished-video migration):
// replaces the Cloudinary SDK exception this file used to carry. S3
// presigning is native to @aws-sdk/s3-request-presigner (already a
// dependency elsewhere in this repo, e.g. compliance-page.js's own
// copy of this same helper) — no equivalent "easy to get subtly wrong
// by hand" risk the old Cloudinary exception comment warned about, so
// no special-case native-https requirement here either.
//
// job.output_16x9_url / job.output_9x16_url in Supabase now store a
// raw S3 KEY (e.g. "smart-stage-video-finals/<projectId>/video_16x9_
// <ts>.mp4"), not a URL — column names are legacy from the Cloudinary
// era and misleading now, but left as-is to avoid a schema migration
// as part of this change.
const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const s3 = new S3Client({
  region: process.env.S3_REGION,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  },
});

// ── signVideoUrl — mints a short-lived presigned URL for a video stored
// in the private smart-stage-video-finals/ S3 prefix (NOT covered by the
// bucket's public-read policy — see s3Upload.js on the Railway side).
// rawKey is the stored S3 key — it has no working URL on its own (the
// prefix isn't public), so every consumer needs to pass it through this
// first, same requirement as the old Cloudinary version.
//
// This is the actual mechanism preventing access before payment for the
// Download flow specifically (see downloadVideoJob below — the debit
// happens immediately before this is called) — a plain public URL would
// let someone grab the video without ever being charged. For the other
// two call sites (getJobStatus, Pabbly delivery email) the video is
// already paid for by the time this runs; the short expiry there is
// about limiting exposure/reuse window, not gating payment.
//
// NEW (Sep 21, 2026 — real bug: NoSuchKey on compliance page + gallery):
// some video_jobs rows (from the Aug 22-23 Cloudinary→S3 migration
// backfill, confirmed via AWS CLI head-object — the objects themselves
// migrated fine) had their output_16x9_url/output_9x16_url column
// written as a full S3 URL instead of the bare key this column is
// supposed to hold. Passed straight into GetObjectCommand's Key, a full
// URL string doesn't match any real object, and got doubled into the
// bucket base URL again by the presign step downstream — producing a
// NoSuchKey error whose Key was the whole URL, twice. This normalizes
// any full URL (S3 or otherwise) back down to a bare key before signing,
// so both this legacy-row case and true bare-key rows sign correctly,
// with no Supabase cleanup required.
function normalizeS3Key(rawKey) {
  if (!rawKey) return rawKey;
  if (rawKey.startsWith("http://") || rawKey.startsWith("https://")) {
    try {
      const u = new URL(rawKey);
      let key = decodeURIComponent(u.pathname.replace(/^\//, ""));
      if (key.startsWith("http://") || key.startsWith("https://")) {
        key = normalizeS3Key(key); // handles the doubled case
      }
      return key;
    } catch {
      return rawKey;
    }
  }
  return rawKey;
}

// expirySeconds: how long the minted URL stays valid — deliberately
// different per caller (see each call site):
//   - live preview (getJobStatus):      1 hour
//   - download response:                24 hours (the actual payment gate)
//   - Pabbly delivery email:            30 days (has to survive being
//                                        opened long after the fact)
async function signVideoUrl(rawKey, expirySeconds) {
  if (!rawKey) return null;
  const key = normalizeS3Key(rawKey);
  try {
    return await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key }),
      { expiresIn: expirySeconds }
    );
  } catch (err) {
    console.error(`signVideoUrl failed for ${rawKey}:`, err.message);
    return null;
  }
}


// ── SUPABASE HELPER (same pattern as project-manage.js) ──────────────────

function supabase(method, table, body, queryParams = "") {
  return new Promise((resolve, reject) => {
    const url     = new URL(`${process.env.SUPABASE_URL}/rest/v1/${table}${queryParams}`);
    const bodyStr = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: url.hostname,
      path:     url.pathname + url.search,
      method,
      headers: {
        "apikey":        process.env.SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type":  "application/json",
        "Prefer":        "return=representation",
        ...(bodyStr ? { "Content-Length": Buffer.byteLength(bodyStr) } : {})
      }
    }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data || "[]") }); }
        catch { resolve({ status: res.statusCode, data }); }
      });
    });
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// ── END CARD PAYLOAD (Oct 2026) ───────────────────────────────────────────
// Railway draws the video end card as an overlay (panel over the last seconds + the AB 723
// compliance QR for the final second). It needs the compliance-page URL and which variant to
// draw. Branded = CTA + agent name/DRE/brokerage/headshot/logo from the Marketing Profile.
// Unbranded (MLS-safe) = address + details only: no CTA, name, DRE, brokerage, headshot or logo.
// Variant: caller's endCardVariant if given, else "branded" only when the profile is complete
// (name + DRE + brokerage), otherwise "unbranded". Never throws — a failure here must not block
// the render; Railway falls back to its legacy end card and logs [QR MISSING].
const { brandingForUser } = require("./lib/marketing-profile-lib");
const { formatDetailsLine } = require("./lib/listing-details-lib");

// Oct 17, 2026 — Listing Details: beds/baths/sqft/year built (no price) come from the
// listing row. Sent as ONE string so Railway's two-line layout puts it on the lower
// detail line (a multi-item array would promote the first item to the big "price" line).
// Never throws; no saved details = empty array, same as before.
async function listingDetailsForEndCard(listingId) {
  if (!listingId) return [];
  try {
    const r = await supabase("GET", "listings", null, `?id=eq.${encodeURIComponent(listingId)}&select=beds,baths,sqft,year_built&limit=1`);
    const line = formatDetailsLine(r.data?.[0]);
    return line ? [line.replace(/ bd\b/, " Bd").replace(/ ba\b/, " Ba").replace(/ sq ft\b/, " Sq Ft")] : [];
  } catch (e) {
    console.warn("listingDetailsForEndCard failed (end card continues without details):", e.message);
    return [];
  }
}

async function buildEndCardPayload({ userId, projectId, listingId, requestedVariant }) {
  const out = {};
  try {
    if (projectId) {
      const base = (process.env.SITE_URL || "https://smartstagepro.com").replace(/\/+$/, "");
      out.qrUrl = `${base}/compliance/${projectId}`;
    }
    const b = await brandingForUser(userId);
    const complete = !!(b.hasProfile && b.licensedName && b.dreNumber && b.brokerageName);
    const variant = requestedVariant === "branded" || requestedVariant === "unbranded"
      ? (requestedVariant === "branded" && !complete ? "unbranded" : requestedVariant)
      : (complete ? "branded" : "unbranded");
    out.endCard = {
      variant,
      details: await listingDetailsForEndCard(listingId),
      ...(variant === "branded" ? {
        brand: {
          licensedName: b.licensedName, dre: b.dreNumber, brokerage: b.brokerageName,
          primary: b.brandPrimary, secondary: b.brandSecondary, border: b.brandBorder,
          logoUrl: b.logoUrl || "", headshotUrl: b.headshotUrl || "",
        },
      } : {}),
    };
  } catch (e) {
    console.warn("buildEndCardPayload failed (render continues with legacy end card):", e.message);
  }
  return out;
}

// ── RAILWAY DISPATCH ──────────────────────────────────────────────────────

function dispatchToRailway(payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${process.env.RAILWAY_RENDER_URL}/render`);
    const bodyStr = JSON.stringify(payload);

    const req = https.request({
      hostname: url.hostname,
      path:     url.pathname,
      method:   "POST",
      headers: {
        "Content-Type":     "application/json",
        "x-railway-secret": process.env.RAILWAY_SECRET,
        "Content-Length":   Buffer.byteLength(bodyStr),
      }
    }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => resolve({ status: res.statusCode, data }));
    });
    req.on("error", reject);
    req.write(bodyStr);
    req.end();
  });
}

// ── CREDIT DEBIT (calls debit-credit.js — same path image staging uses) ──
//
// CHANGE: video-job.js used to write directly to credit_ledger via its own
// getCurrentCreditBalance()/debitVideoCredits() pair, duplicating logic that
// already existed in debit-credit.js — and missing debit-credit.js's
// active-subscription/trial check entirely (a user with a cancelled
// subscription but leftover credit balance could still generate videos,
// even though the same user staging a single image would be blocked).
//
// This now calls debit-credit.js directly over HTTP, so video jobs get the
// exact same balance check, subscription/trial check, and ledger write that
// image staging already uses — one implementation, not two diverging ones.

// CHANGE (Image Economy v2): added isRefund parameter, passed straight
// through to debit-credit.js's new isRefund handling. Used ONLY by the
// narrow platform-failure refund paths in createVideoJob/regenerateVideoJob
// — see those functions' catch blocks. cost is always passed as a positive
// magnitude here regardless of direction; isRefund is what tells
// debit-credit.js to credit instead of debit.

function callDebitCredit(userId, cost, reason, isRefund = false) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${process.env.SITE_URL}/.netlify/functions/debit-credit`);
    const bodyStr = JSON.stringify({ userId, cost, reason, isRefund });

    const req = https.request({
      hostname: url.hostname,
      path:     url.pathname,
      method:   "POST",
      headers: {
        "Content-Type":   "application/json",
        "Content-Length": Buffer.byteLength(bodyStr),
        "x-internal-key": require("./lib/internal-call-lib").internalKey(url),
      }
    }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data || "{}") }); }
        catch { resolve({ status: res.statusCode, data }); }
      });
    });
    req.on("error", reject);
    req.write(bodyStr);
    req.end();
  });
}

// Base cost per finished video (covers Cloudinary storage, Mubert music,
// FFmpeg assembly/compute). Flat regardless of room count AND regardless of
// how many output formats are delivered for Ken Burns-only jobs.
//
// CHANGE (Image Economy v2): was 2, now 1 — matches the spec's "flat 1
// Image at download" rule exactly, separate from any Kling charges (which
// no longer touch this constant at all — see calculateKlingCharge).
//
// UPDATED (Oct 15, 2026 — native 9:16): in clean-copy mode (every frame has an
// unbadged twin, see getCleanCopyInfo) Railway renders 9:16 NATIVELY from the
// full-resolution photo — a second Ken Burns pass with a subject-aware window —
// instead of cropping the 16:9 master. That adds Railway compute (roughly one extra
// Ken Burns render per room) but never a second Kling call, so both formats stay
// inside the flat 1 Image. Legacy jobs (no clean copies) still use the old crop.
//
// AI motion jobs may now deliver both formats in clean-copy mode: 16:9 gets the
// Kling clips, 9:16 renders those rooms as native Ken Burns — see
// validateFormatChoiceForAiMotion below for the eligibility rule.
const BASE_VIDEO_COST = 1;

// Max images/frames per video job. Bounded by render time (Railway processes
// frames sequentially, not in parallel — see renderPipeline.js's for loop)
// and by what a real listing needs.
//
// CHANGE (Image Economy v2): raised from 15 to 20 — ~20 frames produces an
// approximately 75-second video, per the locked spec. Enforced server-side
// here, not just as a frontend UI limit, so a malformed or scripted request
// can't bypass it and overload Railway.
const STANDARD_MAX_FRAMES = 20;
// UX-001: 30 scenes is limited to the demo account until a full 30-scene render is validated in production (Sam, Dec 25, 2026).
const MAX_FRAMES_PER_JOB = 30;
const { isDemoAccount } = require("./lib/demo-account");
// The 3 s AI Motion build (short prompts, 3 s clips): the demo account always, everyone once its release switch is 'live'.
async function usesNewMotion(userId) {
  return (await isDemoAccount(userId)) || (await require("./lib/release-switch").isReleased("ai_motion_3s"));
}
// The subscriber's written script is what gets spoken (demo until released). Runs before any charge or database write.
async function approvedScript({ userId, listingId, frames, wantsNarration, approved }) {
  if (!wantsNarration || !(await usesNewMotion(userId))) return null;
  if (!(await isDemoAccount(userId)) && !(await require("./lib/release-switch").isReleased("script_writer"))) return null;
  return require("./lib/approved-narration").approve({ userId, listingId, frames, approved });
}
async function frameLimit(userId) {
  return (await isDemoAccount(userId)) ? MAX_FRAMES_PER_JOB : STANDARD_MAX_FRAMES;
}

// ── IMAGE ECONOMY v2 — KLING CHARGE MODEL ────────────────────────────────
//
// Kling frames are no longer priced as a flat per-frame add-on inside
// calculateCreditCost(). They're now charged SEPARATELY and IMMEDIATELY at
// generation time (action=create or action=regenerate), never at download.
// See calculateKlingCharge below for the actual formula.
//
// Ken Burns frames are unaffected by any of this — they stay folded into
// the flat BASE_VIDEO_COST charged at download (see calculateDownloadCost).

// ── KLING MOTION POOL (July 13, 2026 — replaces the old free-3 model) ───
//
// REPLACES the generation-count-gated "first 3 Kling frames on generation
// #1 only" rule entirely. Every subscriber now gets a flat monthly pool of
// free Kling Motion frames, tied to subscription tier, use-it-or-lose-it —
// deliberately does NOT roll over like the Image allocation does (Sam's
// explicit call: this is a "how much real Kling cost can I absorb for
// free this billing cycle" bucket, not a savings account).
//
// The pool is drawn down by EVERY Kling frame in ANY generation event —
// action=create OR action=regenerate, for ANY video that user creates
// that month — in the order requests come in. There is no more
// distinction between "first generation" and "iteration" for billing
// purposes: a frame is either covered by remaining pool balance or it
// isn't, full stop. Once the pool hits zero, every further Kling frame
// that billing period costs KLING_IMAGE_COST_PER_FRAME Images, whether
// it's a brand-new video or the fifth iteration of an existing one.
//
// This also closes a real gap the old model had: because the free-3
// allowance was scoped to "generation #1 of a video_jobs row," nothing
// stopped a user from re-triggering it by starting new video jobs against
// the same listing. A pool scoped to the subscriber/month instead of the
// video/generation can't be farmed that way — it's one shared bucket
// regardless of how many videos or listings it's spent across.
// UPDATED (Sep 11, 2026, Sam's explicit call): 15/36/120 → 10/24/80.
// Formula: 2 included AI Motion frames × each tier's MONTHLY_VIDEO_LIMIT
// (Solo 5, Team 12, Brokerage 40) — matches the same reduction from 3 to
// 2 included AI Motion frames per video applied to autoSelect.js's
// MAX_AUTO_SELECTED_AI_MOTION_FRAMES and the landing page copy, so the
// pool total, the per-video default, and what the site promises all agree.
// This is also the Solo-tier cut first discussed Sep 9 and confirmed
// still unapplied as of Sep 10 — landing here now, alongside Team/
// Brokerage moving from a 3-per-video basis to the same 2-per-video basis.
const MONTHLY_KLING_ALLOTMENT = {
  individual_agent: 10,   // Solo (5 videos/mo × 2)
  team_member:      24,   // Team (12 videos/mo × 2)
  team_lead:        24,   // Team (12 videos/mo × 2)
  broker_admin:     80,   // Brokerage (40 videos/mo × 2)
};
// Trial/Demo account allotment (Sam's decision, Aug 16 2026): "1 free video
// with 1 AI Motion included" — NOT the full Solo allotment a trial user's
// role (individual_agent) would otherwise map to. Checked via
// subscription_status === 'trial', which is orthogonal to role — role stays
// 'individual_agent' for the whole trial (see seed_trial_credits()), so a
// role-only lookup would have silently given trial users the full paid
// Solo quota (5 videos / 10 AI Motion frames) instead of the 1/1 promised
// on the pricing page.
// CHANGE (Sep 24, 2026): trial is now 1 free video, Ken Burns only — no AI
// Motion at all (see the trial block in createVideoJob/regenerateVideoJob).
const TRIAL_VIDEO_LIMIT = 1;
const TRIAL_KLING_ALLOTMENT = 0;

// Listing Package ($59) — per package purchased, lifetime (not monthly).
const PACKAGE_VIDEOS_PER_PACKAGE = 1;
const PACKAGE_KLING_PER_PACKAGE  = 2;
const LIFETIME_PERIOD = "1970-01-01"; // period_start used for package pools
const TRIAL_LENGTH_MS = 30 * 24 * 60 * 60 * 1000;

// One read of everything plan-related, used by the pool/quota/access
// checks below. packageCount/firstPackageAt only matter for 'package'.
async function getPlanContext(userId) {
  const userRes = await supabase("GET", "users", null,
    `?id=eq.${userId}&select=role,subscription_status,created_at,package_access_expires_at`);
  const u = userRes.data?.[0] || {};
  const status = u.subscription_status || null;
  const isTrial = status === "trial";
  const isPackage = status === "package";

  let packageCount = 0;
  let firstPackageAt = null;
  if (isPackage) {
    const pk = await supabase("GET", "listing_packages", null,
      `?user_id=eq.${userId}&select=purchased_at&order=purchased_at.asc`);
    const rows = Array.isArray(pk.data) ? pk.data : [];
    packageCount = rows.length;
    firstPackageAt = rows[0]?.purchased_at || null;
  }

  let accessOk;
  if (status === "active" || status === "past_due") accessOk = true;
  else if (isTrial) accessOk = !u.created_at || (Date.now() - new Date(u.created_at).getTime()) <= TRIAL_LENGTH_MS;
  else if (isPackage) accessOk = !!u.package_access_expires_at && new Date(u.package_access_expires_at).getTime() > Date.now();
  else accessOk = false;

  return { role: u.role, status, isTrial, isPackage, packageCount, firstPackageAt, accessOk };
}

// Which period row a pool/quota reads and writes for this plan.
function poolPeriodFor(ctx) {
  return ctx.isPackage ? LIFETIME_PERIOD : currentPeriodStart();
}

// Is this new video one of the plan's included (free-at-download) videos?
// Trial: first video this period. Package: fewer included videos used since
// the first package purchase than packages bought.
async function isIncludedFreeVideo(userId, ctx, quotaBefore) {
  if (ctx.isTrial) return quotaBefore.used === 0;
  if (ctx.isPackage && ctx.packageCount > 0 && ctx.firstPackageAt) {
    const r = await supabase("GET", "video_jobs", null,
      `?user_id=eq.${userId}&trial_video_free=eq.true&created_at=gte.${encodeURIComponent(ctx.firstPackageAt)}&select=id`);
    const used = Array.isArray(r.data) ? r.data.length : 0;
    return used < ctx.packageCount * PACKAGE_VIDEOS_PER_PACKAGE;
  }
  return false;
}

// Shared create/regenerate gate: window still open, and no AI Motion on trial.
function planGateError(ctx, frames) {
  if (!ctx.accessOk) return { error: "no_active_subscription" };
  if (ctx.isTrial && frames.some(usesAiMotion)) {
    return {
      error: "ai_motion_not_in_trial",
      message: "AI Motion isn't included in the free trial — switch these frames to Ken Burns, or get a Listing Package or subscription to use AI Motion.",
    };
  }
  return null;
}
const KLING_IMAGE_COST_PER_FRAME = 5; // every Kling frame once the monthly pool is exhausted, no exceptions

// Per-frame cost for the DOWNLOAD-TIME charge only. Kling frames are
// deliberately absent from this map now — they're charged at generation,
// never again at download. Including them here would double-charge.
const PER_FRAME_COST = {
  ken_burns: 0, // CHANGE: Ken Burns is now bundled into the flat
                // BASE_VIDEO_COST at download, not charged per-frame —
                // "Ken Burns video = 1 Image" means the whole video, not
                // 1 Image per frame. Kept as an explicit 0 (rather than
                // removing the key) so calculateDownloadCost's loop logic
                // doesn't need a special case — multiplying by 0 is the
                // cleanest way to express "no per-frame charge."
};

// ── KLING MOTION POOL — usage tracking (mirrors checkVideoQuota/
// consumeVideoQuotaSlot's exact period-based, non-rollover pattern below,
// just against a separate `kling_motion_usage` table so it never gets
// confused with the video-creation quota, which is a different resource
// entirely) ────────────────────────────────────────────────────────────
//
// SCHEMA NOTE: assumes a new `kling_motion_usage` table:
//   user_id (uuid), period_start (date, first of the current month),
//   frames_used (integer, default 0)
// One row per user per month, same shape as video_quota_usage. Not yet
// created — add via migration before this ships.

async function getKlingPoolStatus(userId, ctxIn = null) {
  const ctx = ctxIn || await getPlanContext(userId);
  // Fallback (unknown/missing role) matches Solo's own allotment, kept in
  // sync with the Sep 11, 2026 10/24/80 update above.
  const limit = ctx.isTrial   ? TRIAL_KLING_ALLOTMENT
              : ctx.isPackage ? ctx.packageCount * PACKAGE_KLING_PER_PACKAGE
              : (MONTHLY_KLING_ALLOTMENT[ctx.role] ?? 10);

  const periodStart = poolPeriodFor(ctx);
  const usageRes = await supabase("GET", "kling_motion_usage", null,
    `?user_id=eq.${userId}&period_start=eq.${periodStart}&select=frames_used`
  );
  const used = usageRes.data?.[0]?.frames_used || 0;

  return { used, limit, remaining: Math.max(0, limit - used) };
}

// Increments frames_used by exactly the number of frames this generation
// event actually drew from the pool (framesFromPool below) — NOT the
// total Kling frame count, since some of those frames may already be
// billed in Images instead. Upserts the period row same as
// consumeVideoQuotaSlot.
async function consumeKlingPoolFrames(userId, framesToConsume) {
  if (!framesToConsume || framesToConsume <= 0) return;
  const periodStart = poolPeriodFor(await getPlanContext(userId));
  const existingRes = await supabase("GET", "kling_motion_usage", null,
    `?user_id=eq.${userId}&period_start=eq.${periodStart}&select=id,frames_used`
  );
  const existing = existingRes.data?.[0];

  if (existing) {
    await supabase("PATCH", "kling_motion_usage",
      { frames_used: existing.frames_used + framesToConsume },
      `?id=eq.${existing.id}`
    );
  } else {
    await supabase("POST", "kling_motion_usage", {
      user_id:      userId,
      period_start: periodStart,
      frames_used:  framesToConsume,
    });
  }
}

// Refund path for pool frames — mirrors the Image-refund pattern in
// createVideoJob/regenerateVideoJob's catch blocks, but pool consumption
// never goes through debit-credit.js (it's not an Image transaction at
// all), so it needs its own explicit refund here rather than getting one
// for free from callDebitCredit's isRefund path.
async function refundKlingPoolFrames(userId, framesToRefund) {
  if (!framesToRefund || framesToRefund <= 0) return;
  const periodStart = poolPeriodFor(await getPlanContext(userId));
  const existingRes = await supabase("GET", "kling_motion_usage", null,
    `?user_id=eq.${userId}&period_start=eq.${periodStart}&select=id,frames_used`
  );
  const existing = existingRes.data?.[0];
  if (!existing) return; // nothing to refund against — shouldn't happen, but don't create a negative row
  await supabase("PATCH", "kling_motion_usage",
    { frames_used: Math.max(0, existing.frames_used - framesToRefund) },
    `?id=eq.${existing.id}`
  );
}

// CHANGE (July 13, 2026): calculateKlingChargeForGeneration is now
// calculateKlingCharge — no more generationCount parameter, since the pool
// NEW (July 18, 2026 — Sam's confirmation: "LTX draws from the same AI
// Motion Pool credits. All AI movements used will be charged against the
// credit pool or image balance"). f.useAiMotion means specifically
// "Kling" — that's load-bearing for Railway's renderPipeline.js dispatch
// order (frame.useAiMotion routes to Kling FIRST, before the Reveal/Ken
// Burns branches even get checked), so it can't be redefined without
// breaking that routing. This helper is the one place every billing/
// eligibility check below agrees with every other one instead of several
// separate ad-hoc checks drifting out of sync with each other over time.
//
// FULL KLING REVERT (Sep 10, 2026): the f.ltxMotionPreset disjunct that
// used to live in this function's return is gone — that field no longer
// exists anywhere in the frame payload (see build-video-demo.html; the
// standalone AI Motion dropdown has billed as f.useAiMotion since the
// Sep 9 redirect already, so this was already dead weight for standalone
// frames specifically, kept only for the Reveal case, which is now
// removed too since revealEngine drives Reveal billing directly below).
function usesAiMotion(f) {
  // SIMPLIFIED (July 19, 2026, Sam's explicit correction): billing for a
  // reveal frame is decided ENTIRELY by which engine is active
  // (f.revealEngine), never by which of the 3 reveal presets or which
  // specific End Motion was picked. "When AI Motion is checked it
  // controls all the billing... they select Ken Burns, Room reveal, and
  // a movement — this is all Ken Burns [free]." Replaces the earlier,
  // wrong revealPreset === "ai_motion_reveal" check (that 4th preset no
  // longer exists at all).
  //
  // DIAGNOSTIC (July 19, 2026 — confirmed real bug, first real render):
  // a reveal frame with revealEngine missing/invalid silently bills as
  // Ken Burns (free) here — matching renderPipeline.js's identical
  // silent-default behavior, which is the actual root cause of that
  // render's "0 Images" quote despite the frame clearly being intended
  // as AI Motion. Loud now, same reasoning as that file's fix.
  //
  // "ltx" → "kling" (Sep 10, 2026 full Kling revert) — see
  // renderPipeline.js and build-video-demo.html for the matching rename.
  if (f.useRevealEffect && f.revealEngine !== "kling" && f.revealEngine !== "ken_burns") {
    console.error(
      `[REVEAL ENGINE MISSING — BILLING] frame with useRevealEffect=true has revealEngine="${f.revealEngine}" ` +
      `(expected "kling" or "ken_burns"). Billing as Ken Burns (free) by default — if this frame was meant to be ` +
      `AI Motion, it will neither call Kling nor be charged. Check reveal_engine column/wiring in video-job.js.`
    );
  }
  const usesAiMotionReveal = !!f.useRevealEffect && f.revealEngine === "kling";
  return !!f.useAiMotion || usesAiMotionReveal;
}

// applies identically to create AND regenerate. Async now, since it needs
// a real read of this user's current pool balance. Returns everything the
// caller needs to both debit Images (imageCost) AND decrement the pool
// (framesFromPool) — these are two separate operations against two
// separate stores (credit_ledger vs kling_motion_usage) and must both
// happen, which is why both counts come back rather than just a total.
async function calculateKlingCharge(frames, userId) {
  // FIX (July 18, 2026) — was frames.filter(f => f.useAiMotion), which
  // silently excluded every LTX-selected frame from the pool entirely —
  // meaning LTX motion would have rendered fully free, a real revenue
  // leak, not caught by any error or warning anywhere. This function's
  // name still says "Kling" (a real naming-drift issue, left as-is
  // rather than doing a wider rename in the same pass as a billing fix),
  // but what it actually computes now is the shared AI Motion Pool
  // charge across both engines, matching Sam's explicit instruction.
  const klingFrameCount = frames.filter(usesAiMotion).length;
  if (klingFrameCount === 0) {
    return { imageCost: 0, framesFromPool: 0, framesBilled: 0, poolRemainingBefore: null, poolLimit: null };
  }

  const pool = await getKlingPoolStatus(userId);
  const framesFromPool = Math.min(klingFrameCount, pool.remaining);
  const framesBilled = klingFrameCount - framesFromPool;

  return {
    imageCost:           framesBilled * KLING_IMAGE_COST_PER_FRAME,
    framesFromPool,
    framesBilled,
    poolRemainingBefore: pool.remaining,
    poolLimit:           pool.limit,
  };
}

// ── PER-FRAME BILLING FLAG (for refund logic — bug 2g) ───────────────────
// calculateKlingCharge only returns aggregate counts — it doesn't record
// WHICH specific frames were pool-covered vs billed. That distinction
// matters once a job finishes and some Kling-requested frames silently
// fell back to Ken Burns: we need to know, per frame, whether it was
// actually charged before refunding it. Computed here, once, in the same
// array order used to compute framesFromPool above (first framesFromPool
// Kling frames encountered are pool-covered; the rest are billed) and
// written to video_job_frames. NOT recomputed later from the aggregate
// count — single source of truth, written once.
function computeKlingBilledFlags(frames, framesFromPool) {
  let klingFramesSeen = 0;
  return frames.map(f => {
    // FIX (July 18, 2026) — same usesAiMotion() fix as calculateKlingCharge
    // above; this MUST agree with that function's counting order exactly,
    // or the per-frame billed flags written to video_job_frames would be
    // inconsistent with the aggregate framesFromPool/framesBilled totals
    // that were actually charged.
    if (!usesAiMotion(f)) return false; // never billed as an AI Motion frame at all
    klingFramesSeen++;
    return klingFramesSeen > framesFromPool;
  });
}

// ── BOOKEND OVERRIDE SURCHARGE (NEW — July 21, 2026 auto-selection design) ──
// autoSelect.js's default plan always puts Ken Burns (or, narration-off +
// Exterior Enhancement available, the earned-free Kling exterior
// transformation) on position 1 and the last position — genuinely free,
// same flat AI Motion Pool rules as any other frame. A user CAN override
// either bookend to AI Motion instead (autoSelect.js does not block this —
// only its own DEFAULT proposal is constrained). When they do, AND
// narration is on for this video, that frame's real fal.ai cost is
// materially higher than a normal 6s AI Motion frame — see ltxMotion.js's
// generateLtxContinuationClip: a frame carrying introOutroPaddingSeconds
// requests ~14-16s instead of the 6s floor, at $0.06/s, meaning roughly
// $0.84-$0.96 real cost instead of $0.36 — a delta of $0.48-$0.60 that the
// flat KLING_IMAGE_COST_PER_FRAME (customer-facing, duration-independent)
// does not recover at all today. This function is the one new billing
// rule needed to close that gap: an explicit surcharge specifically for a
// narrated bookend override, so the real infra-cost difference stops being
// silently absorbed by the business on every video that does this.
//
// DECISION (Oct 21, 2026, Sam): NO surcharge. An AI Motion bookend frame
// is billed exactly like any other AI Motion frame — free while the
// monthly pool covers it, the standard per-frame Image charge once the
// pool is depleted. The 3-Image placeholder above was never itemized on
// the Review Cost screen (users consented to a total that didn't add up),
// and the real per-clip cost delta is absorbed instead. Kept at 0 rather
// than deleting the function so create / regenerate / quote all keep
// one code path; set a non-zero amount here only together with an
// itemized line in build-video-demo.html's cost breakdown.
const BOOKEND_OVERRIDE_SURCHARGE_IMAGES = 0;

// A bookend frame counts as an "override" for surcharge purposes only when
// BOTH true: (1) it's actually using AI Motion (not Ken Burns, not the
// free earned exterior-transformation case), AND (2) narration is on for
// this video (no narration → no padding requested at all → no real cost
// delta to recover, per ltxMotion.js's own duration logic).
function computeBookendOverrideCharge(frames, wantsNarration) {
  if (!wantsNarration || !frames || frames.length === 0) {
    return { bookendSurchargeCount: 0, bookendImageCost: 0, bookendPositions: [] };
  }

  const first = frames[0];
  const last = frames[frames.length - 1];
  const candidates = frames.length === 1 ? [first] : [first, last];
  const positions = frames.length === 1 ? [1] : [1, frames.length];

  let count = 0;
  const flaggedPositions = [];
  candidates.forEach((f, idx) => {
    if (usesAiMotion(f)) {
      count++;
      flaggedPositions.push(positions[idx]);
    }
  });

  return {
    bookendSurchargeCount: count,
    bookendImageCost: count * BOOKEND_OVERRIDE_SURCHARGE_IMAGES,
    bookendPositions: flaggedPositions, // e.g. [1] or [1, N] or [N] — which position(s) triggered it, for the quote UI to point at
  };
}


// Trial/Demo account's single free video (see TRIAL_VIDEO_LIMIT/
// TRIAL_KLING_ALLOTMENT above) costs 0 Images at download, not the usual
// flat BASE_VIDEO_COST every paid tier pays — "1 free video" means free,
// not "still costs an Image but the quota lets you make one." The 1
// included AI Motion frame is already free by virtue of TRIAL_KLING_
// ALLOTMENT=1 keeping it inside the (free) pool rather than triggering
// KLING_IMAGE_COST_PER_FRAME overage — this only needs to separately waive
// the flat per-video fee. A dedicated lightweight query (not reused from
// checkVideoQuota/getKlingPoolStatus) because regenerateVideoJob doesn't
// otherwise fetch subscription_status at all, and calculateKlingCharge
// skips its own user query entirely when a video has zero AI Motion
// frames — neither path can be relied on to always have this available.
async function isTrialUser(userId) {
  const res = await supabase("GET", "users", null, `?id=eq.${userId}&select=subscription_status`);
  return res.data?.[0]?.subscription_status === "trial";
}

// Charged once, at action=download, regardless of how many times the video
// was generated/regenerated before this point (Kling was already paid for
// at each of those generation events — this only covers Ken Burns + the
// flat assembly fee). Ken Burns frames currently cost 0 each per
// PER_FRAME_COST — the entire Ken Burns contribution to this video is the
// flat BASE_VIDEO_COST, per the locked "Ken Burns video = 1 Image" rule.
function calculateDownloadCost(frames, isTrial = false) {
  if (isTrial) return 0; // trial/demo account's 1 free video — see isTrialUser's header comment
  let cost = BASE_VIDEO_COST;
  for (const frame of frames) {
    // FIX (July 18, 2026) — same reasoning as above: an LTX frame isn't a
    // Ken Burns frame, so it must not get the flat ken_burns per-frame
    // rate added here either (that would double up — it's already
    // charged through the AI Motion Pool/overage path via
    // calculateKlingCharge, adding the Ken Burns rate on top would be
    // billing it twice under two different line items).
    if (!usesAiMotion(frame)) cost += PER_FRAME_COST.ken_burns;
  }
  return cost;
}

// ── NARRATION (July 2026, audio build) ───────────────────────────────────
//
// CHANGE (July 2026 postmortem): the actual generation work — Claude
// script call, ElevenLabs TTS, Cloudinary upload — moved OUT of this file
// entirely, into generate-narration-background.js (a real Netlify
// Background Function, up to 15 min runtime) plus check-narration.js for
// polling. Real logs showed the old inline version taking 37+ seconds;
// Netlify hard-caps SYNCHRONOUS functions at 26 seconds no matter what
// `timeout` is set to in netlify.toml, so that chain could never reliably
// finish inside this function. See generate-narration-background.js's
// header comment for the full postmortem.
//
// build-video-demo.html now runs that background+poll cycle EARLIER, as
// soon as the user picks a narration voice in Step 3 — well before
// Generate/Regenerate is ever clicked. By the time createVideoJob or
// regenerateVideoJob runs, narration (if requested) already exists at a
// real Cloudinary URL; this file's only remaining job is BILLING — free
// vs charged — which is a single fast Supabase/debit-credit round trip,
// not a multi-API-call chain. That's why this section is so much shorter
// than it used to be.
//
// Per-video billing, NOT a monthly pool like Kling — the FIRST narration
// on any given video_jobs row is free (narration_free_used starts false
// on every job); every narration after that, on that SAME video, costs
// NARRATION_IMAGE_COST Images.
//
// Real-cost basis (see July 13 pricing conversation): a single narration
// generation costs Sam roughly $0.13–$0.40 in real ElevenLabs character
// spend — meaningfully LESS than a single Kling frame (~$0.42).
// NARRATION_IMAGE_COST is priced accordingly: cheaper than the 5-Images
// Kling rate, not more expensive, unlike VideoTour.ai's ratio.
const NARRATION_IMAGE_COST = 3;

// CHANGE (July 14, 2026 — footage-grounded narration rebuild): gated on
// wantsNarration (a plain boolean choice) rather than narrationAudioUrl
// presence. Narration generation moved from "before this call, in
// Netlify" to "during the Railway render itself" (see narrationGen.js) —
// there IS no pre-generated audio to check for anymore by the time this
// function runs. Billing now happens upfront, same "pay before you see
// the result" pattern Kling already uses, since the actual content and
// final cost genuinely aren't known until after rendering.
async function resolveNarrationBilling({ userId, existingFreeUsed, wantsNarration }) {
  if (!wantsNarration) {
    return { requested: false, narrationImagesCharged: 0, narrationFreeUsedAfter: existingFreeUsed };
  }

  const cost = existingFreeUsed ? NARRATION_IMAGE_COST : 0;

  if (cost > 0) {
    const debitResult = await callDebitCredit(userId, cost, "narration_generation");
    if (debitResult.status === 402) {
      return {
        requested: true,
        error: debitResult.data?.code === "NO_SUB" ? "no_active_subscription" : "insufficient_credits",
        required: cost,
        balance: debitResult.data?.balance,
      };
    }
    if (debitResult.status !== 200) {
      throw new Error(`Narration debit failed (status ${debitResult.status}): ${JSON.stringify(debitResult.data)}`);
    }
  }

  return {
    requested: true,
    narrationImagesCharged: cost,
    narrationFreeUsedAfter: true,
  };
}


// ── ACTION: FRAMES ───────────────────────────────────────────────────────
// Returns ALL images available for a listing's video tour — both staged
// rooms (from Smart Stage PRO's staging engine) and externally-referenced
// professional photography (MLS/Drive/agent's own site). Populates the
// agent's photo selection UI with everything in one place, matching the
// "find everything in one dashboard" platform goal.
//
// COMPLIANCE NOTE: the two sources are tagged with `source` so downstream
// code (and the frontend) can always tell them apart. staged_images carry
// AB 723 disclosure obligations; external_photos never do, since nothing
// was virtually altered. Never merge these into a single undifferentiated
// list without preserving that distinction — see external_photos table
// comment in the schema for the full reasoning.

// ── CLEAN COPIES (native 9:16 + fixed badge overlay) ─────────────────────
// Generate Final (index.html) now also saves an UNBADGED twin of every staged Final
// into a private S3 prefix, linked on staged_images (clean_s3_key, badge_type — see
// add_clean_copy_columns.sql). When EVERY frame of a job has one (staged frames) or is
// an external photo (never altered → no badge), Railway renders in "clean-copy mode":
// the AB 723 badge is a fixed overlay in both 16:9 and 9:16, and 9:16 is rendered
// natively from the full photo instead of cropped from the 16:9 master.
//
// Returns Map<imageUrl, { url, badgeType }>. A staged frame with no clean copy (older
// Final) is simply absent from the map → Railway sees no badgeType for it → the whole
// job falls back to the legacy baked-badge / center-crop behaviour. Never throws.
// v3: rows are read only from the job's own listing. A photo found only under another listing gets no clean copy (legacy path),
// and two rows for one URL that disagree are not chosen between.
// Dec 31, 2026 (demo only): a Hero Shot can reach its staged row without the clean copy being linked, and that one photo
// switched the label overlay off for the whole video. The delivered final's private clean copy is used instead. The label
// type follows the Hero's parent room: "Virtually Staged" if that room was staged, otherwise "Digitally Enhanced".
async function heroCleanFallback(row, listingId, userId) {
  const m = /^final:(.+)$/.exec(String(row.hero_claim || ""));
  if (!m || !userId) return null;
  const res = await supabase("GET", "hero_finals", null,
    `?user_id=eq.${userId}&draft_id=eq.${encodeURIComponent(m[1])}&state=eq.delivered&select=final_clean_key`);
  const key = res.status === 200 && res.data?.[0]?.final_clean_key;
  if (!key) return null;
  let badgeType = "digitally_enhanced";
  if (row.parent_room_label) {
    const parent = await supabase("GET", "staged_images", null,
      `?listing_id=eq.${listingId}&room_type=eq.${encodeURIComponent(row.parent_room_label)}&badge_type=eq.virtually_staged&select=id&limit=1`);
    if (parent.status === 200 && parent.data?.length) badgeType = "virtually_staged";
  }
  const url = await require("./lib/hero-store").signedGet(key, 12 * 3600);
  return url ? { url, badgeType } : null;
}

async function getCleanCopyInfo(rows, listingId, demoUserId) {
  const info = new Map();
  try {
    if (!listingId) return info;
    const urls = [...new Set(rows.map(r => r.image_url).filter(Boolean))];
    if (urls.length === 0) return info;
    const inList = urls.map(u => `"${String(u).replace(/"/g, "")}"`).join(",");
    const res = await supabase("GET", "staged_images", null,
      `?cloudinary_staged_url=in.(${encodeURIComponent(inList)})&select=cloudinary_staged_url,clean_s3_key,badge_type,listing_id,hero_claim,parent_room_label`
    );
    if (res.status !== 200 || !Array.isArray(res.data)) {
      console.warn("getCleanCopyInfo: staged_images query failed (legacy video path will be used):", res.status);
      return info;
    }
    for (const u of urls) {
      const all = res.data.filter(r => r.cloudinary_staged_url === u);
      const own = all.filter(r => r.listing_id === listingId);
      const row = own[0];
      if (all.length && (!own.length || own.some(r => r.clean_s3_key !== row.clean_s3_key || r.badge_type !== row.badge_type))) continue;
      if (!row) {
        // Not a staged_images row → an external photo; nothing was altered, so no badge.
        info.set(u, { url: u, badgeType: "none" });
      } else if (row.clean_s3_key && row.badge_type) {
        // 12h: long enough for the Railway queue + Kling polling; the clean prefix is never public.
        const signed = await signVideoUrl(row.clean_s3_key, 12 * 3600);
        if (signed) info.set(u, { url: signed, badgeType: row.badge_type });
      } else if (demoUserId) {
        const hero = await heroCleanFallback(row, listingId, demoUserId);
        if (hero) info.set(u, hero);
      }
    }
  } catch (err) {
    console.warn("getCleanCopyInfo failed (legacy video path will be used):", err.message);
  }
  return info;
}

const { stagedFramesFrom } = require("./lib/listing-frames");
const { prepareInventoryFrames, resolveForDispatch } = require("./lib/inventory-scene");
// supabase() adapter for the inventory helpers: path like "/media_assets?..." -> { status, data }
const invGet = (path) => supabase("GET", path.split("?")[0].replace(/^\//, ""), null, "?" + path.split("?")[1]);
const { rpc: inventoryRpc } = require("./lib/hero-orders-db");
// GAP-001: a listing is "active" only after the operator activates it (and a frozen listing can never be). Inactive = exact legacy behaviour.
async function listingRegistryActive(listingId) {
  try { const r = await inventoryRpc("listing_registry_active", { p_listing: listingId }); const f = await inventoryRpc("listing_is_frozen", { p_listing: listingId });
        return !!(r.ok && r.data === true && !(f.ok && f.data === true)); } catch (e) { return false; }
}

// A Hero Shot whose clean copy is on its delivered final, not linked on its staged row, can still be rendered in both
// formats (demo until released). Never throws; leaves the frames as they were if anything cannot be read.
async function markHeroCleanReady(stagedFrames, listingId) {
  try {
    if (!stagedFrames.some(f => f.isHeroShot && !f.nativeVerticalReady)) return;
    const owner = (await supabase("GET", "listings", null, `?id=eq.${listingId}&select=user_id`)).data?.[0]?.user_id;
    if (!owner || !(await usesNewMotion(owner))) return;
    const res = await supabase("GET", "staged_images", null,
      `?listing_id=eq.${listingId}&hidden=eq.false&clean_s3_key=is.null&hero_claim=not.is.null&select=id,hero_claim,parent_room_label`);
    for (const row of Array.isArray(res.data) ? res.data : []) {
      const frame = stagedFrames.find(f => f.id === row.id);
      if (frame && !frame.nativeVerticalReady && (await heroCleanFallback(row, listingId, owner))) frame.nativeVerticalReady = true;
    }
  } catch (e) { console.warn("markHeroCleanReady:", e.message); }
}

async function getFramesForListing(listingId) {
  // room_type column added to staged_images July 15, 2026 (confirmed via
  // direct schema inspection this time, not guessed) — selecting and
  // mapping it the same way external_photos already does below.
  //
  // hidden=eq.false added July 24, 2026 — staged_images has no concept of a
  // hide-image.js soft-hide until this filter exists. A hidden image is
  // pulled from the public compliance page and the My Listings dashboard,
  // but this query is a COMPLETELY SEPARATE read path (this table, not
  // Netlify Blobs) — without this filter, a hidden image was still fully
  // selectable for a PRO Plus video. Requires the `hidden` column to exist
  // on staged_images (see hide-image.js's matching PATCH) — if that
  // migration hasn't run yet, this query will fail and getFramesForListing
  // degrades to an empty gallery per the defensive check below, not a
  // silent bypass of the filter.
  const [stagedResult, externalResult] = await Promise.all([
    supabase("GET", "staged_images", null,
      `?listing_id=eq.${listingId}&hidden=eq.false&select=id,mode,room_type,cloudinary_original_url,cloudinary_staged_url,created_at,is_hero_shot,parent_room_label,badge_type,source_asset_id&order=created_at.asc`
    ),
    supabase("GET", "external_photos", null,
      `?listing_id=eq.${listingId}&select=id,image_url,room_type,source_label,created_at&order=created_at.asc`
    ),
  ]);

  // DEFENSIVE (added after a real break — an unverified column name in
  // this query's select= param caused Supabase to return an error object
  // instead of rows, and (stagedResult.data || []).map threw on it,
  // surfacing a raw JS TypeError directly to the user in the photo
  // picker with no useful explanation. Guarding on both status and
  // Array.isArray now — any future query issue (bad column, timeout,
  // Supabase outage) degrades to an empty gallery with a real server-
  // side log to debug from, instead of breaking the whole step.
  if (stagedResult.status !== 200 || !Array.isArray(stagedResult.data)) {
    console.error(`getFramesForListing: staged_images query failed for listing ${listingId} — status ${stagedResult.status}:`, stagedResult.data);
  }
  if (externalResult.status !== 200 || !Array.isArray(externalResult.data)) {
    console.error(`getFramesForListing: external_photos query failed for listing ${listingId} — status ${externalResult.status}:`, externalResult.data);
  }

  // Which staged rows have a clean copy (separate, non-fatal query — if the migration
  // hasn't run yet this just yields "nobody is ready", never breaks the gallery).
  let cleanReadyIds = new Set();
  try {
    const cleanRes = await supabase("GET", "staged_images", null,
      `?listing_id=eq.${listingId}&hidden=eq.false&clean_s3_key=not.is.null&select=id`);
    if (cleanRes.status === 200 && Array.isArray(cleanRes.data)) cleanReadyIds = new Set(cleanRes.data.map(r => r.id));
  } catch (e) { /* non-fatal */ }

  // GAP-001 (Dec 21, 2026): the label is derived from the row's own badge/mode, never hard-coded; an unknown status stays "Status unverified".
  const stagedFrames = stagedFramesFrom(stagedResult.data, cleanReadyIds, { legacy: !(await listingRegistryActive(listingId)) });

  await markHeroCleanReady(stagedFrames, listingId);

  const externalFrames = (Array.isArray(externalResult.data) ? externalResult.data : []).map(row => ({
    id:            row.id,
    source:        "external",
    nativeVerticalReady: true, // never altered → no badge, always eligible
    imageUrl:       row.image_url,
    roomType:       row.room_type,
    sourceLabel:    row.source_label || "Professional Photography",
    createdAt:      row.created_at,
  }));

  const heroMeta = require("./lib/hero-meta");
  const heroAssets = await heroMeta.heroIndex(heroMeta.serviceGet, [listingId]);
  const withHero = heroMeta.attach(stagedFrames, heroAssets, listingId, (f) => f.id);

  // Saved Camera Ready photographs are NOT returned here: this action is unauthenticated, and private photos are only ever signed by the
  // authenticated listing-asset function.
  return { stagedFrames: withHero, externalFrames };
}

// ── ACTION: ADD EXTERNAL PHOTO ───────────────────────────────────────────
// Lets an agent attach a photo they already have hosted elsewhere (MLS,
// Google Drive, their own site) to a listing, purely as a video-assembly
// input. Smart Stage PRO does not store or manage the file itself — only
// the URL reference. No AB 723 implications, since nothing is altered.

async function addExternalPhoto({ listingId, userId, imageUrl, roomType, sourceLabel }) {
  if (!imageUrl) throw new Error("Missing imageUrl");

  const result = await supabase("POST", "external_photos", {
    listing_id:       listingId,
    added_by_user_id: userId,
    image_url:        imageUrl,
    room_type:        roomType || null,
    source_label:     sourceLabel || null,
  });

  const row = result.data?.[0];
  if (!row) throw new Error("Failed to add external photo");

  return { added: true, id: row.id };
}

// ── AI MOTION ELIGIBILITY (mirrors klingMotion.js enforceScopeRules) ─────
// This is intentionally duplicated, not shared code — video-job.js (Netlify)
// and klingMotion.js (Railway) are separate deploys with separate trust
// boundaries. The Netlify check exists so a frame can never be BILLED for
// AI motion it isn't actually eligible for; the Railway check exists as a
// final, independent guard regardless of what Netlify validated. Both must
// stay in sync if this rule ever changes — see the reasoning in
// klingMotion.js's enforceScopeRules comment for the full explanation of
// why "known pair vs. single image" is the real safety boundary, not
// "interior vs. exterior."

// SINGLE_IMAGE_INTERIOR_ALLOWED_PRESETS must mirror klingMotion.js's
// allowlist of the same name exactly — see that file's header comment for
// the full compliance reasoning (resolved: same disclosed-alteration
// category as a virtual pool or a wall removal, not a different risk).
// Applies regardless of whether the source frame is a staged image or an
// agent's external/professional photo — disclosure attaches to what Kling
// generates, not to whether the underlying photo was ever staged.
//
// SYNC FIX (July 2026): this had drifted out of sync with klingMotion.js —
// 7 new presets (cinematic_push, luxury_drift, floating_camera_drift,
// parallax_push, architectural_glide, crane_up, crane_down) were added to
// klingMotion.js's allowlist but never mirrored here, meaning every one of
// them would have been rejected at this Netlify pre-validation layer before
// Railway ever saw the request — a real, silent request-shape mismatch, not
// a hypothetical one.
//
// SYNC FIX (July 9, 2026): pull_back_wide (then still named "room_reveal"),
// living_room_ambient, and corner_to_corner_drift cleared in klingMotion.js
// after Sam's fal.ai Playground verification — mirrored here for the same
// reason as above.
//
// SYNC FIX (July 9, 2026, same session): pan_zoom_reveal added to
// klingMotion.js's allowlist — mirrored here too, same reason.
//
// RENAMED (Sep 10, 2026): "room_reveal" → "pull_back_wide" everywhere this
// preset is referenced, to stop colliding with the unrelated opener+wipe+
// continuation feature (also historically called "Room Reveal" in the
// UI) — see klingMotion.js's matching rename comment for the full reason.
const SINGLE_IMAGE_INTERIOR_ALLOWED_PRESETS = new Set([
  "orbit_arc",
  "rack_focus",
  "fireplace_flicker",
  "cinematic_push",
  "luxury_drift",
  "floating_camera_drift",
  "parallax_push",
  "architectural_glide",
  "crane_up",
  "crane_down",
  "pull_back_wide",
  "living_room_ambient",
  "corner_to_corner_drift",
  "pan_zoom_reveal",
]);

// Presets restricted to open-concept/great-room spaces when used without a
// known pair — mirrors OPEN_PLAN_ONLY_PRESETS in klingMotion.js. See that
// file for the full reasoning (pull_back_wide observed inventing a doorway
// on a small enclosed room, July 9, 2026, back when this preset was still
// named "room_reveal").
const OPEN_PLAN_ONLY_PRESETS = new Set(["pull_back_wide"]);

function validateAiMotionEligibility(frames) {
  for (const frame of frames) {
    if (!frame.useAiMotion) continue;

    const hasKnownPair = !!(frame.isBeforeAfter && frame.beforeUrl);
    const isExterior = frame.roomType === "exterior";
    const isAllowedSingleImageInteriorPreset =
      !!frame.motionPreset && SINGLE_IMAGE_INTERIOR_ALLOWED_PRESETS.has(frame.motionPreset);

    if (!hasKnownPair && !isExterior && !isAllowedSingleImageInteriorPreset) {
      throw new Error(`AI Motion on "${frame.roomLabel || frame.roomType}" has no movement that works with a single photo. Pick a movement from the list, or switch that photo to Ken Burns.`);
    }

    if (
      !hasKnownPair &&
      !isExterior &&
      OPEN_PLAN_ONLY_PRESETS.has(frame.motionPreset) &&
      !frame.isOpenPlan
    ) {
      throw new Error(`The movement chosen for "${frame.roomLabel || frame.roomType}" only works on an open plan room or a before/after pair. Pick a different movement, or use Ken Burns.`);
    }
  }
}

// ── FORMAT RESTRICTION FOR AI MOTION ─────────────────────────────────────
// Ken Burns clips can safely bundle both 16:9 and 9:16 for one price — see
// BASE_VIDEO_COST comment, confirmed via assemble.js that the 9:16 version
// is just a cheap center crop of the same rendered frames. Kling-generated
// clips are real AI motion with composition Kling chose, not us — blindly
// center-cropping that to 9:16 risks cutting off whatever Kling actually
// rendered (a fireplace sitting off-center, a window view, etc.). So any
// job containing AI motion must commit to exactly one format up front,
// rather than risk an automatic crop that could look broken on the premium
// feature. Enforced server-side so a frontend bug that omits `formats`
// can't silently default to two formats for an AI motion job.

async function validateFormatChoiceForAiMotion(frames, formats, listingId, userId) {
  // CHANGED (Oct 15, 2026 — native 9:16): AI Motion jobs may now deliver BOTH formats.
  // 16:9 gets the Kling clips; 9:16 re-renders those same rooms as native Ken Burns from
  // the full photo (nearest equivalent move — no second Kling call, no extra cost).
  // That requires every frame to have a clean copy (see getCleanCopyInfo); otherwise the
  // legacy rule stands, because without it 9:16 would be an auto-crop of Kling output.
  const hasAiMotion = frames.some(usesAiMotion);
  if (!hasAiMotion || formats.length <= 1) return;
  // The same Hero Shot clean copy the render itself uses (heroCleanFallback), so the check and the render agree.
  const info = await getCleanCopyInfo(frames.map(f => ({ image_url: f.imageUrl })), listingId,
    userId && (await usesNewMotion(userId)) ? userId : null);
  const allReady = frames.every(f => f.assetId || info.has(f.imageUrl));   // GAP-001: saved Camera Ready photos are never altered, so they need no clean copy
  if (!allReady) {
    throw new Error(
      "This AI Motion video includes rooms finalized before native 9:16 was available — choose a single format, or re-run Generate Final on those rooms."
    );
  }
}

// ── ACTION: CREATE (generation #1 ONLY) ──────────────────────────────────
//
// CHANGE (Image Economy v2): this used to be entirely free — credits were
// only ever a stored quote here, charged later at download. That's gone.
// Kling frames now charge Images RIGHT HERE, synchronously, BEFORE any
// video_jobs/video_job_frames rows are created and before Railway is ever
// called. This is the actual fix for the original risk this redesign
// exists to solve: a user must not be able to trigger real, billed Kling
// generations without first having the Images to pay for them.
//
// Order of operations matters a lot in this function — see inline comments.

const { heroKenBurnsOnly } = require("./lib/hero-kenburns");
const { stripRevealIneligible } = require("./lib/motion-eligibility");

async function createVideoJob({ listingId, projectId, userId, frames, formats, musicStyle, wantsNarration, voiceKey, endCardVariant, callerId, approved }) {
  if (!frames || frames.length === 0) throw new Error("No frames provided");
  frames = stripRevealIneligible(heroKenBurnsOnly(frames)); // Hero Shots are Ken Burns only; neither Hero Shots nor AI Recomposed photos use Room Reveal

  // CHANGE: resolve projectId from the listing record if the caller didn't
  // supply one. video_jobs.project_id is NOT NULL, and — more importantly
  // than satisfying that constraint — every video MUST be tied to a real
  // compliance project (the same szregsolo_..._MMDDYY id the AB 723
  // compliance page and QR code already use for this property), per the
  // locked decision: videos need to show up on the same compliance page as
  // their source images, not exist as orphaned, unlinked rows. Confirmed
  // via direct Postgres error (23502, "null value in column project_id")
  // that callers cannot be trusted to always supply this — listingId alone
  // is what the frontend naturally has at hand, so derive projectId from
  // it rather than push that burden onto every caller.
  if (!projectId) {
    if (!listingId) throw new Error("listingId or projectId is required");
    const listingRes = await supabase("GET", "listings", null,
      `?id=eq.${listingId}&select=project_id`
    );
    const resolvedProjectId = listingRes.data?.[0]?.project_id;
    if (!resolvedProjectId) {
      throw new Error(
        `Listing ${listingId} has no project_id on file — cannot create a video without a compliance project to attach it to. Create the listing's project first (project-manage.js?action=create).`
      );
    }
    projectId = resolvedProjectId;
  }

  // GAP-001: saved Camera Ready photos are validated for ownership (against the SIGNED-IN caller) and stored by stable id, never by signed URL. Called once.
  const requested = frames;   // the photos as the subscriber's screen named them, for the script check
  frames = await prepareInventoryFrames(frames, listingId, userId, invGet, callerId);

  // Reject oversized jobs before anything else touches Supabase, Railway,
  // or the Image balance — cheapest possible rejection point.
  const maxFrames = frames.length > STANDARD_MAX_FRAMES ? await frameLimit(userId) : STANDARD_MAX_FRAMES;
  if (frames.length > maxFrames) {
    throw new Error(
      `Too many frames: ${frames.length} requested, ${maxFrames} max per video.`
    );
  }

  // Reject ineligible AI motion requests before any rows are touched or any
  // Images are charged — see validateAiMotionEligibility for why this check
  // exists independently of the one inside klingMotion.js on the Railway side.
  validateAiMotionEligibility(frames);

  // AI motion jobs must commit to one format — see comment above
  // validateFormatChoiceForAiMotion for why (composition risk, not cost).
  await validateFormatChoiceForAiMotion(frames, formats, listingId, userId);

  // CHANGE (July 13, 2026): the video-creation quota (5/12/40) no longer
  // hard-blocks action=create. Per Sam's direction: once a subscriber has
  // used their included videos for the month, further videos should still
  // be creatable — they just don't get any special treatment beyond
  // normal Kling Motion Pool / Image billing, which already applies
  // uniformly regardless of quota status. checkVideoQuota is now called
  // purely for reporting (used/limit numbers returned to the frontend so
  // it can show "video #6 of 5 included" type messaging) — it no longer
  // gates anything. consumeVideoQuotaSlot below still runs unconditionally
  // after a successful create, so the used/limit numbers stay accurate.
  const script = await approvedScript({ userId, listingId, frames: requested, wantsNarration, approved });
  if (script && script.error) return script;

  // Sep 24, 2026: trial/package window + trial Ken-Burns-only gate —
  // before anything is charged, created, or dispatched.
  const planCtx = await getPlanContext(userId);
  const gateErr = planGateError(planCtx, frames);
  if (gateErr) return gateErr;

  const quotaBefore = await checkVideoQuota(userId, planCtx);

  // CHANGE (July 13, 2026): replaces the old generationCount-gated free-3
  // model entirely. Every Kling frame in this generation draws from the
  // subscriber's shared monthly pool first; only frames beyond the
  // remaining pool balance cost Images. See calculateKlingCharge's header
  // comment for the full reasoning — this applies identically whether
  // this is a brand-new video or the user's tenth video this month.
  const klingCharge = await calculateKlingCharge(frames, userId);

  // NEW (July 21, 2026, auto-selection design) — must be computed and
  // debited HERE too, not just in quoteGeneration's preview, or the quote
  // screen would show a surcharge the user never actually gets charged —
  // see computeBookendOverrideCharge's header comment for the full
  // reasoning behind this rule.
  const bookendCharge = computeBookendOverrideCharge(frames, wantsNarration);
  const totalAiMotionCost = klingCharge.imageCost + bookendCharge.bookendImageCost;

  // ── THE GUARDRAIL ────────────────────────────────────────────────────
  // If there's anything to charge (i.e. Kling frames beyond the remaining
  // pool, and/or a bookend override surcharge), debit it NOW, before any
  // video_jobs row exists and before Railway is ever contacted. If the
  // user can't afford it, this returns immediately and NOTHING downstream
  // happens — no row, no Railway call, no risk, and no pool consumption
  // either (that happens later, only once the job is confirmed created).
  if (totalAiMotionCost > 0) {
    const debitResult = await callDebitCredit(userId, totalAiMotionCost, "kling_generation");
    if (debitResult.status === 402) {
      return {
        error:    debitResult.data?.code === "NO_SUB" ? "no_active_subscription" : "insufficient_credits",
        required: totalAiMotionCost,
        balance:  debitResult.data?.balance,
      };
    }
    if (debitResult.status !== 200) {
      throw new Error(`Kling generation debit failed (status ${debitResult.status}): ${JSON.stringify(debitResult.data)}`);
    }
  }

  // CHANGE (July 14, 2026) — narration billing charged upfront now,
  // before the real content/audio exists — Railway generates it during
  // the render itself (see narrationGen.js). Always free here regardless
  // (existingFreeUsed is inherently false — this video_jobs row doesn't
  // exist yet).
  const narrationResult = await resolveNarrationBilling({
    userId,
    existingFreeUsed: false,
    wantsNarration: !!wantsNarration,
  });

  if (narrationResult.error) {
    return {
      error: narrationResult.error,
      required: narrationResult.required,
      balance: narrationResult.balance,
    };
  }

  // Trial/Demo account's ONE free video: only when this is genuinely their
  // first video this period (quotaBefore.used === 0, already computed
  // above) AND they're still in trial status. Every subsequent video —
  // even while still 'trial' — bills normally; quota is informational-only
  // in this codebase (see quotaBefore's July 13 comment above), so nothing
  // else stops a trial user from creating a 2nd video. Decided once, here,
  // and persisted on the row — see trial_video_free's migration comment.
  // Sep 24, 2026: also covers the Listing Package's included video(s).
  const isFreeTrialVideo = await isIncludedFreeVideo(userId, planCtx, quotaBefore);

  // From here on, if Images were charged above, they are SPENT — see the
  // header comment and Image Economy v2 §3: generation-time Kling charges
  // are never refundable for user-side reasons (didn't like the result,
  // changed their mind, etc.). The only refund case is a genuine platform
  // failure between the debit above and a successful Railway dispatch
  // below — see the catch block, which refunds ONLY in that narrow window.
  let job;
  try {
    // Create the job row. generation_count starts at 1 — this IS
    // generation #1. kling_images_charged tracks the running total spent
    // on Kling across this job's whole lifetime (this generation plus any
    // future regenerations), kept separate from credits_used (the
    // still-deferred download-time flat fee) so the two never get confused.
    const jobResult = await supabase("POST", "video_jobs", {
      listing_id:              listingId,
      user_id:                 userId,
      project_id:              projectId,
      status:                  "queued",
      formats,
      music_style:             musicStyle || null,
      generation_count:        1,
      kling_images_charged:    totalAiMotionCost,
      credits_used:            calculateDownloadCost(frames, isFreeTrialVideo), // deferred — see downloadVideoJob
      trial_video_free:        isFreeTrialVideo,
      // CHANGE (July 14, 2026): these start null now, always — narration
      // is generated DURING the Railway render (see narrationGen.js), not
      // before this row is even created. video-notify.js fills these in
      // once Railway reports back, same pattern already used for the
      // output video URLs themselves.
      narration_audio_url:     null,
      narration_script:        null,
      narration_free_used:     narrationResult.narrationFreeUsedAfter,
      narration_images_charged: narrationResult.narrationImagesCharged,
    });

    // CHANGE: log the real Supabase response when this fails, instead of
    // swallowing it into a generic message — exactly the same class of
    // silent-failure bug found twice already in project-manage.js this
    // session. Surface the actual status/body so the thrown error is
    // diagnosable from the Netlify log without needing a second round trip.
    job = jobResult.data?.[0];
    if (!job) {
      console.error(
        "video_jobs insert failed — status:", jobResult.status,
        "| response:", JSON.stringify(jobResult.data),
        "| projectId received:", projectId, "| listingId:", listingId
      );
      throw new Error(`Failed to create video_jobs row (status ${jobResult.status}): ${JSON.stringify(jobResult.data)}`);
    }

    // Job row confirmed created — consume the video quota slot (reporting
    // only now, see comment above checkVideoQuota call) AND the Kling
    // pool frames this generation drew down. Same "only after everything
    // else has actually succeeded" ordering as before: if the INSERT above
    // had failed, neither counter gets touched for a video that was never
    // created.
    await consumeVideoQuotaSlot(userId);
    await consumeKlingPoolFrames(userId, klingCharge.framesFromPool);

    // Create frame rows, preserving sequence order
    const klingBilledFlags = computeKlingBilledFlags(frames, klingCharge.framesFromPool);
    const frameRows = frames.map((f, i) => ({
      job_id:           job.id,
      staged_image_id:  f.stagedImageId || null,
      image_url:        f.imageUrl,
      ...(frames.some(x => x.assetId) ? { asset_id: f.assetId || null } : {}),   // GAP-001: stable identifier. A bulk insert needs the same keys on every row; requests with none add no key
      before_url:       f.beforeUrl || null,
      is_before_after:  !!f.isBeforeAfter,
      use_ai_motion:    !!f.useAiMotion,
      room_type:        f.roomType || "default",
      room_label:       f.roomLabel || null, // NEW — see displayRoomName() comment in build-video-demo.html
      // FIX (July 14, 2026 — Hero Transformation correction): was
      // "f.motionPreset || \"auto\"" unconditionally — collapsing a
      // deliberate null (Hero Transformation's "let Kling's own generic
      // transformation prompt handle it" signal) into the literal string
      // "auto". "auto" has real meaning for Ken Burns (pick a preset by
      // room type) but none for Kling — klingMotion.js has no "auto"
      // entry in KLING_MOTION_TEMPLATES, so it would still reach the
      // correct fallback prompt, just after a spurious "Unknown
      // klingMotionPreset" warning. Now only defaults to "auto" for Ken
      // Burns frames, where that default is actually meaningful; a Kling
      // frame with no preset stays null, reaching the intended fallback
      // cleanly.
      motion_preset:    f.motionPreset || (f.useAiMotion ? null : "auto"),
      duration_seconds: f.durationSeconds || null, // FIX (real render, duration fix had zero effect): was || 4.5, a hardcoded fallback that pre-empted Railway's resolveDuration()/DEFAULT_DURATIONS (real per-roomType defaults) before it ever ran, since resolveDuration only falls through when frame.durationSeconds is falsy. The frontend deliberately never sends durationSeconds (see build-video-demo.html's comment on that field) specifically so this backend default applies -- this fallback was silently overriding that intent. null now correctly reaches Railway as "no override," letting DEFAULT_DURATIONS actually take effect.
      sequence_order:   i,
      // NEW (bug 2g — refund logic) — records whether THIS specific frame
      // was actually charged, so video-notify.js can refund exactly the
      // frames that fell back to Ken Burns without re-deriving billing
      // order after the fact. See computeKlingBilledFlags above.
      kling_billed:     klingBilledFlags[i],
      // NEW — carries the real, already-working Kling continuation feature
      // (confirmed present and correct in klingMotion.js this session,
      // validated on real footage in a past session: "seamless
      // transition"). Without these three fields, addContinuationMotion
      // never reaches klingMotion.js — confirmed missing at every layer
      // (no column, no insert field, no dispatch field) before this fix.
      add_continuation_motion:       !!f.addContinuationMotion,
      continuation_preset:           f.continuationPreset || null,
      continuation_duration_seconds: f.continuationDurationSeconds || null,
      // NEW (July 9, 2026) — gates pull_back_wide (then "room_reveal") to
      // open-concept rooms only. See is_open_plan_migration.sql for the
      // full reasoning.
      is_open_plan:                  !!f.isOpenPlan,
      // NEW (Hero Shot B-Roll tagging) — carries the Cinematic Asset
      // Generator's ground-truth linkage through to Railway. is_hero_shot
      // marks the frame as a detail/B-roll crop; parent_room_label is the
      // literal room.roomName it was cropped from (set at Generate Final
      // time in Smart Stage PRO, not guessed here). autoSelect.js uses
      // parent_room_label to force-merge into the parent's roomGroup when
      // that parent frame is present in the same batch — deterministic,
      // not a Claude Vision guess.
      is_hero_shot:                  !!f.isHeroShot,
      parent_room_label:             f.parentRoomLabel || null,
      // NEW (found during before/after-pair conversation) — separate,
      // explicit opt-in for the vacant-holds-then-wipes-to-staged Ken
      // Burns reveal. Previously this fired automatically off
      // is_before_after alone, with no way for the user to decline it.
      use_reveal_effect:             !!f.useRevealEffect,
      // NEW (July 18, 2026 — CRITICAL FIX): reveal_preset and end_motion
      // were NEVER persisted here at all, in either code path. useRevealEffect
      // reached Railway correctly, but the two fields that actually SELECT
      // which Reveal Preset (classic_reveal/luxury_drift/cinematic_reveal)
      // and which End Motion continuation to use never did — meaning every
      // Reveal Preset selection was silently defaulting to classic_reveal
      // plus its first allowed End Motion on Railway's end, regardless of
      // what the user actually chose in build-video-demo.html. No error
      // anywhere; renderPipeline.js's own fallback
      // (REVEAL_PRESETS[frame.revealPreset] ? frame.revealPreset : "classic_reveal")
      // silently absorbed the missing data. Found while fixing the LTX
      // billing gap below — same root cause, same category of bug.
      reveal_preset:                 f.revealPreset || null,
      end_motion:                    f.endMotion || null,
      // FULL KLING REVERT (Sep 10, 2026) — f.ltxMotionPreset no longer
      // exists in the frame payload (build-video-demo.html never sends
      // it), so this always writes null now. Column kept as a dead,
      // harmless field rather than dropped outright — a Supabase schema
      // change wasn't part of this pass. Safe to drop in a future
      // migration once nothing reads it.
      ltx_motion_preset:             f.ltxMotionPreset || null,
      // NEW (July 19, 2026) — real, dedicated gating field for reveal
      // frames specifically. THE BILLING/GATING ENFORCEMENT POINT: which
      // engine is active decides the entire category of continuation
      // reachable for a reveal frame (Sam's explicit rule — Ken Burns
      // engine locks AI Motion out completely, AI Motion engine locks
      // standard Ken Burns out completely). Only meaningful when
      // use_reveal_effect is true; null otherwise.
      // "ltx" → "kling" (Sep 10, 2026 full Kling revert) — see
      // renderPipeline.js and build-video-demo.html for the matching rename.
      reveal_engine:                 f.useRevealEffect ? (f.revealEngine === "kling" ? "kling" : "ken_burns") : null,
    }));

    // FIX (July 14, 2026 — real diagnosis gap): this insert was never
    // checked for success at all. If it failed for ANY reason (a bad
    // value, a constraint violation, a transient Supabase error), the
    // code just continued as if nothing happened — the video_jobs row
    // already exists, Railway still gets dispatched, but with missing or
    // incomplete frame data and no error message anywhere pointing back
    // to what actually went wrong. Now verifies the insert actually
    // returned one row per frame sent, and throws a clear, specific error
    // if not — which the existing catch block already knows how to
    // handle correctly (refund + mark the job failed), it just never got
    // the chance to before now.
    const frameInsertRes = await supabase("POST", "video_job_frames", frameRows);
    if (!Array.isArray(frameInsertRes.data) || frameInsertRes.data.length !== frameRows.length) {
      console.error(
        "video_job_frames insert failed or returned an unexpected row count — status:", frameInsertRes.status,
        "| expected:", frameRows.length, "| got:", Array.isArray(frameInsertRes.data) ? frameInsertRes.data.length : typeof frameInsertRes.data,
        "| response:", JSON.stringify(frameInsertRes.data)
      );
      throw new Error(`Failed to create video_job_frames rows (status ${frameInsertRes.status}, expected ${frameRows.length} rows): ${JSON.stringify(frameInsertRes.data)}`);
    }

    // NEW (July 14, 2026) — Railway needs the real address itself now,
    // to write footage-grounded narration during the render (see
    // narrationGen.js). Only fetched when narration was actually
    // requested — no reason to spend a Supabase round trip otherwise.
    // CHANGE (this session — End Frame gap found via live test): was
    // `if (wantsNarration)` only. End Frame (lib/endFrame.js, Railway
    // side) needs the real address too, and runs independently of
    // narration — with narration off, job.address was silently staying
    // null all the way to Railway, and endFrame.js's fallback
    // ("This Home") would bake a generic placeholder into a real
    // customer's closing frame instead of erroring or skipping. Now
    // fetched unconditionally — one extra Supabase round-trip per job
    // even when neither narration nor End Frame is used, a cheap
    // tradeoff against that failure mode.
    let listingAddress = null;
    const listingRes = await supabase("GET", "listings", null, `?id=eq.${listingId}&select=address`);
    listingAddress = listingRes.data?.[0]?.address || null;

    // Dispatch to Railway.
    const demoMotion = await usesNewMotion(userId);
    const cleanInfo = await getCleanCopyInfo(frameRows, listingId, demoMotion ? userId : null);
    const heroAssets = await require("./lib/hero-meta").heroIndex(require("./lib/hero-meta").serviceGet, [listingId]);
    const invUrls = await resolveForDispatch(frameRows, listingId, invGet, (k, secs) => require("./lib/hero-store").signedGet(k, secs));   // GAP-001: re-validated, fresh 24h link at every dispatch
    const endCardPayload = await buildEndCardPayload({ userId, projectId, listingId, requestedVariant: endCardVariant });
    await dispatchToRailway({
      // Dec 30, 2026: short AI Motion prompts and 3 s clips, demo account only until Demo testing passes.
      demoMotion,
      ...endCardPayload,
      jobId:      job.id,
      projectId,
      formats,
      musicStyle: musicStyle || "default",
      // CHANGE (July 14, 2026 — footage-grounded narration rebuild):
      // narration is no longer pre-generated in Netlify before this call
      // — Railway generates it itself, DURING the render, grounded in the
      // real rendered footage (see narrationGen.js's header comment for
      // why this had to move). wantsNarration/voiceKey/address are
      // everything Railway needs to do that; there's no audio URL to
      // pass anymore because none exists yet at this point.
      wantsNarration: !!wantsNarration,
      voiceKey: voiceKey || null,
      ...(script ? { approvedNarration: script.payload } : {}),
      address: listingAddress,
      frames: frameRows.map(f => ({
        // Clean-copy mode: presigned UNBADGED image + badgeType (Railway overlays the badge).
        // No entry (older Final) → original URL, badgeType undefined → legacy path for the job.
        imageUrl:          (f.asset_id && invUrls.get(f.asset_id)) || cleanInfo.get(f.image_url)?.url || f.image_url,
        badgeType:         cleanInfo.get(f.image_url)?.badgeType,
        beforeUrl:         f.before_url,
        isBeforeAfter:     f.is_before_after,
        useAiMotion:       f.use_ai_motion,
        roomType:          f.room_type,
        roomLabel:         f.room_label, // NEW — footage-grounded narration, see narrationGen.js
        // NEW (Hero Shot B-Roll tagging) — same explicit-picklist pattern
        // as every fix above in this dispatch block: a field not named
        // here is silently dropped before Railway ever sees it. isHeroShot
        // and parentRoomLabel are read by narrationGen.js's word-budget
        // logic on the far side.
        isHeroShot:        !!f.is_hero_shot,
        parentRoomLabel:   f.parent_room_label,
        ...(heroAssets.has(f.staged_image_id) ? { heroAsset: heroAssets.get(f.staged_image_id) } : {}),
        motionPreset:      f.motion_preset,    // Ken Burns reads this field name
        klingMotionPreset: f.motion_preset,    // FIX: Kling reads THIS name instead —
                                                 // confirmed via klingMotion.js's
                                                 // enforceScopeRules()/buildPrompt(), both
                                                 // read frame.klingMotionPreset, never
                                                 // frame.motionPreset. Without this line,
                                                 // every Kling-bound frame arrived with
                                                 // klingMotionPreset permanently undefined,
                                                 // which is the exact, confirmed cause of
                                                 // every "(none — generic default)" log line
                                                 // seen on real test jobs this session.
        durationSeconds:   f.duration_seconds,
        sequenceOrder:     f.sequence_order,
        // NEW — same fix as klingMotionPreset above, same root cause
        // (a real backend capability with no path to actually request it).
        // klingMotion.js's applyKlingMotion() checks frame.addContinuationMotion
        // directly; without forwarding it here, the continuation feature
        // remains unreachable regardless of the schema/insert fix above.
        addContinuationMotion:       f.add_continuation_motion,
        continuationPreset:          f.continuation_preset,
        continuationDurationSeconds: f.continuation_duration_seconds,
        // NEW (July 9, 2026) — same root cause again: klingMotion.js's
        // enforceScopeRules() checks frame.isOpenPlan directly for the
        // pull_back_wide gate (named "room_reveal" at the time this was
        // written). Without forwarding it here, EVERY pull_back_wide
        // request would be wrongly rejected by Railway even after passing
        // this file's own validateAiMotionEligibility() check above —
        // the flag would be silently true at the Netlify layer and
        // silently undefined by the time Railway sees it.
        isOpenPlan:                  f.is_open_plan,
        useRevealEffect:              f.use_reveal_effect,
        // NEW (July 18, 2026) — see the frameRows insert comment for the
        // full diagnosis: these two were never forwarded to Railway at
        // all before this fix, despite reveal_preset/end_motion columns
        // now existing in the insert above them.
        revealPreset:                f.reveal_preset,
        endMotion:                   f.end_motion,
        // FULL KLING REVERT (Sep 10, 2026) — ltxMotionPreset is read back
        // here but renderPipeline.js no longer has a code path that reads
        // it (the standalone frame.ltxMotionPreset branch was removed);
        // this will always be null now. Harmless dead field, kept for the
        // same reason as the ltx_motion_preset column above.
        ltxMotionPreset:             f.ltx_motion_preset,
        // "ltx" → "kling" (Sep 10, 2026 full Kling revert) — read back for
        // renderPipeline.js's reveal branch gating check
        // (frame.revealEngine === "kling").
        revealEngine:                f.reveal_engine,
      })),
    });

    return {
      created: true,
      jobId: job.id,
      generationCount: 1,
      klingImagesCharged: totalAiMotionCost,
      bookendSurchargeCharged: bookendCharge.bookendImageCost,
      klingFramesFromPool: klingCharge.framesFromPool,
      quotedDownloadCost: job.credits_used,
      // Reporting only — does not gate anything. Lets the frontend show
      // "video #N of {limit} included this month" once this create call
      // pushes used past limit.
      videoQuotaUsed:  quotaBefore.used + 1,
      videoQuotaLimit: quotaBefore.limit,
      narrationRequested: narrationResult.requested,
      // CHANGE (July 14, 2026): narration is generated DURING the Railway
      // render now — nothing to report as "generated" yet at this point,
      // only whether it was requested and charged. The frontend will see
      // the real result (script + audio) once the job completes, via
      // action=status/video-notify.js, same as the video itself.
      narrationImagesCharged: narrationResult.narrationImagesCharged,
    };

  } catch (err) {
    console.error("createVideoJob failed:", err.message, { jobId: job?.id });

    // CHANGE: refund path. This did not exist in the old free-until-download
    // model because nothing was ever charged before this point. Now it's
    // possible to have successfully debited Images above and THEN hit a
    // failure creating rows or reaching Railway — a pure platform failure,
    // not a user decision, so this is the one case where a refund is
    // correct rather than "no refunds, ever" (Image Economy v2 §7).
    if (totalAiMotionCost > 0) {
      try {
        await callDebitCredit(userId, totalAiMotionCost, "kling_generation_refund_dispatch_failed", true);
      } catch (refundErr) {
        // Refund itself failed — log loudly. This is the one scenario that
        // genuinely needs a "contact support" fallback, since the user was
        // charged for a video that never got created.
        console.error(
          "CRITICAL: Kling debit refund failed after dispatch failure — manual ledger correction needed.",
          { userId, amount: totalAiMotionCost, originalError: err.message, refundError: refundErr.message }
        );
      }
    }

    // NEW (July 13, 2026) — pool consumption isn't an Image transaction,
    // so it doesn't get refunded automatically by the block above. If
    // consumeKlingPoolFrames already ran (i.e. we got past job creation)
    // before this failure, credit those frames back to the pool too —
    // same "genuine platform failure, not a user decision" reasoning.
    if (job?.id && klingCharge.framesFromPool > 0) {
      try {
        await refundKlingPoolFrames(userId, klingCharge.framesFromPool);
      } catch (refundErr) {
        console.error(
          "CRITICAL: Kling pool refund failed after dispatch failure — manual correction needed.",
          { userId, frames: klingCharge.framesFromPool, originalError: err.message, refundError: refundErr.message }
        );
      }
    }

    // NEW (audio build) — narration debit refund, same reasoning as the
    // Kling refund above: resolveNarrationBilling may have already
    // debited Images before this failure happened.
    if (narrationResult.narrationImagesCharged > 0) {
      try {
        await callDebitCredit(userId, narrationResult.narrationImagesCharged, "narration_refund_dispatch_failed", true);
      } catch (refundErr) {
        console.error(
          "CRITICAL: Narration debit refund failed after dispatch failure — manual ledger correction needed.",
          { userId, amount: narrationResult.narrationImagesCharged, originalError: err.message, refundError: refundErr.message }
        );
      }
    }

    if (job?.id) {
      await supabase("PATCH", "video_jobs",
        { status: "failed", error_message: err.message },
        `?id=eq.${job.id}`
      );
      return { error: "dispatch_failed", jobId: job.id };
    }
    throw err; // no job row exists at all — outer handler returns a clean 500
  }
}

// ── ACTION: REGENERATE (any generation after the first) ──────────────────
//
// NEW (Image Economy v2). Same job, same listing/project — the user is
// going back into an existing video_jobs row to change something and
// re-render.
//
// CHANGE (July 13, 2026): no more special-cased "included allowance is
// gone" behavior here — see calculateKlingCharge's header comment. This
// function now draws from the exact same shared monthly Kling Motion Pool
// that createVideoJob does; whether a frame is free or billed depends
// only on how much pool balance is left this billing period, never on
// whether this is generation #1 or #5.
//
// This does NOT touch the monthly video-creation quota at all — only
// action=create does that. A user can regenerate the same video as many
// times as their Kling pool + Image balance allow without using up
// another one of their plan's monthly video-creation slots.

async function regenerateVideoJob({ jobId, userId, frames, formats, musicStyle, wantsNarration, voiceKey, endCardVariant, callerId, approved }) {
  if (!jobId || !userId) throw new Error("Missing jobId or userId");
  if (!frames || frames.length === 0) throw new Error("No frames provided");
  frames = stripRevealIneligible(heroKenBurnsOnly(frames)); // Hero Shots are Ken Burns only; neither Hero Shots nor AI Recomposed photos use Room Reveal

  const maxFrames = frames.length > STANDARD_MAX_FRAMES ? await frameLimit(userId) : STANDARD_MAX_FRAMES;
  if (frames.length > maxFrames) {
    throw new Error(
      `Too many frames: ${frames.length} requested, ${maxFrames} max per video.`
    );
  }

  const existingRes = await supabase("GET", "video_jobs", null,
    `?id=eq.${jobId}&select=id,user_id,listing_id,project_id,generation_count,kling_images_charged,narration_free_used,trial_video_free`
  );
  const existing = existingRes.data?.[0];
  if (!existing) return { error: "job_not_found" };
  if (existing.user_id !== userId) return { error: "forbidden" };

  const requested = frames;
  frames = await prepareInventoryFrames(frames, existing.listing_id, userId, invGet, callerId);   // GAP-001: stable id, ownership re-validated
  validateAiMotionEligibility(frames);
  await validateFormatChoiceForAiMotion(frames, formats, existing.listing_id, userId);

  // Sep 24, 2026: same plan gate as createVideoJob.
  const regenGateErr = planGateError(await getPlanContext(userId), frames);
  if (regenGateErr) return regenGateErr;

  const script = await approvedScript({ userId, listingId: existing.listing_id, frames: requested, wantsNarration, approved });
  if (script && script.error) return script;

  const nextGenerationCount = (existing.generation_count || 1) + 1;

  // CHANGE (July 13, 2026): same pool-aware charge calculation as
  // createVideoJob — no more automatic "every frame is billed" branch.
  // If the subscriber still has pool balance left this month (e.g. they
  // used fewer Kling frames than average on earlier videos), an iteration
  // can still draw from it same as a first generation would.
  const klingCharge = await calculateKlingCharge(frames, userId);

  // NEW (July 21, 2026) — same reasoning as createVideoJob's identical
  // addition: must be computed and debited here too, or an iteration
  // would silently skip the bookend surcharge createVideoJob applies.
  const bookendCharge = computeBookendOverrideCharge(frames, wantsNarration);
  const totalAiMotionCost = klingCharge.imageCost + bookendCharge.bookendImageCost;

  if (totalAiMotionCost > 0) {
    const debitResult = await callDebitCredit(userId, totalAiMotionCost, "kling_generation_iteration");
    if (debitResult.status === 402) {
      return {
        error:    debitResult.data?.code === "NO_SUB" ? "no_active_subscription" : "insufficient_credits",
        required: totalAiMotionCost,
        balance:  debitResult.data?.balance,
      };
    }
    if (debitResult.status !== 200) {
      throw new Error(`Kling iteration debit failed (status ${debitResult.status}): ${JSON.stringify(debitResult.data)}`);
    }
  }

  // CHANGE (July 14, 2026 — footage-grounded narration rebuild): cost
  // still depends on whether THIS video has ever generated narration
  // before (existing.narration_free_used), not on generation_count — but
  // narration itself now generates DURING the Railway render (see
  // narrationGen.js), grounded in the real re-rendered footage, not
  // pre-generated in Netlify beforehand. Note: narration is NOT carried
  // over automatically between generations — if wantsNarration isn't
  // sent true on this call, this render ships without narration even if
  // a prior generation had one, same as formats/musicStyle already work
  // (fully re-specified every call, never cached).
  const narrationResult = await resolveNarrationBilling({
    userId,
    existingFreeUsed: !!existing.narration_free_used,
    wantsNarration: !!wantsNarration,
  });

  if (narrationResult.error) {
    return {
      error: narrationResult.error,
      required: narrationResult.required,
      balance: narrationResult.balance,
    };
  }

  try {
    // Update the job row: bump generation_count, accumulate the running
    // Kling spend total, refresh the deferred download-time quote (frame
    // mix may have changed), reset status to queued for the new render.
    await supabase("PATCH", "video_jobs", {
      status:               "queued",
      formats,
      music_style:          musicStyle || null,
      generation_count:     nextGenerationCount,
      kling_images_charged: (existing.kling_images_charged || 0) + totalAiMotionCost,
      credits_used:         calculateDownloadCost(frames, !!existing.trial_video_free),
      narration_audio_url:      null,
      narration_script:         null,
      narration_free_used:      narrationResult.narrationFreeUsedAfter,
      narration_images_charged: narrationResult.narrationImagesCharged,
      // credits_charged_at and video_quota_charged_at are deliberately NOT
      // touched here — if this job was already downloaded once before
      // (re-edited after the fact), this regeneration does not re-charge
      // the flat download fee or re-consume a video quota slot. The next
      // action=download call for THIS job will see credits_charged_at is
      // already set and skip straight to idempotent URL hand-back, same
      // as before. If you want a re-download after a regenerate to charge
      // again, that's a deliberate product decision still open — flag it.
    }, `?id=eq.${jobId}`);

    // Job row confirmed updated — consume the Kling pool frames this
    // iteration drew down. Same "only after the write actually succeeded"
    // ordering as createVideoJob.
    await consumeKlingPoolFrames(userId, klingCharge.framesFromPool);

    // Replace frame rows entirely — old sequence may not match new one.
    await supabase("DELETE", "video_job_frames", null, `?job_id=eq.${jobId}`);

    const klingBilledFlags = computeKlingBilledFlags(frames, klingCharge.framesFromPool);
    const frameRows = frames.map((f, i) => ({
      job_id:           jobId,
      staged_image_id:  f.stagedImageId || null,
      image_url:        f.imageUrl,
      ...(frames.some(x => x.assetId) ? { asset_id: f.assetId || null } : {}),   // GAP-001: stable identifier. A bulk insert needs the same keys on every row; requests with none add no key
      before_url:       f.beforeUrl || null,
      is_before_after:  !!f.isBeforeAfter,
      use_ai_motion:    !!f.useAiMotion,
      room_type:        f.roomType || "default",
      room_label:       f.roomLabel || null, // NEW — see displayRoomName() comment in build-video-demo.html
      // FIX (July 14, 2026 — Hero Transformation correction): was
      // "f.motionPreset || \"auto\"" unconditionally — collapsing a
      // deliberate null (Hero Transformation's "let Kling's own generic
      // transformation prompt handle it" signal) into the literal string
      // "auto". "auto" has real meaning for Ken Burns (pick a preset by
      // room type) but none for Kling — klingMotion.js has no "auto"
      // entry in KLING_MOTION_TEMPLATES, so it would still reach the
      // correct fallback prompt, just after a spurious "Unknown
      // klingMotionPreset" warning. Now only defaults to "auto" for Ken
      // Burns frames, where that default is actually meaningful; a Kling
      // frame with no preset stays null, reaching the intended fallback
      // cleanly.
      motion_preset:    f.motionPreset || (f.useAiMotion ? null : "auto"),
      duration_seconds: f.durationSeconds || null, // FIX (real render, duration fix had zero effect): was || 4.5, a hardcoded fallback that pre-empted Railway's resolveDuration()/DEFAULT_DURATIONS (real per-roomType defaults) before it ever ran, since resolveDuration only falls through when frame.durationSeconds is falsy. The frontend deliberately never sends durationSeconds (see build-video-demo.html's comment on that field) specifically so this backend default applies -- this fallback was silently overriding that intent. null now correctly reaches Railway as "no override," letting DEFAULT_DURATIONS actually take effect.
      sequence_order:   i,
      kling_billed:     klingBilledFlags[i],
      add_continuation_motion:       !!f.addContinuationMotion,
      continuation_preset:           f.continuationPreset || null,
      continuation_duration_seconds: f.continuationDurationSeconds || null,
      // NEW (July 9, 2026) — gates pull_back_wide (then "room_reveal") to
      // open-concept rooms only. See is_open_plan_migration.sql for the
      // full reasoning.
      is_open_plan:                  !!f.isOpenPlan,
      // NEW (Hero Shot B-Roll tagging) — carries the Cinematic Asset
      // Generator's ground-truth linkage through to Railway. is_hero_shot
      // marks the frame as a detail/B-roll crop; parent_room_label is the
      // literal room.roomName it was cropped from (set at Generate Final
      // time in Smart Stage PRO, not guessed here). autoSelect.js uses
      // parent_room_label to force-merge into the parent's roomGroup when
      // that parent frame is present in the same batch — deterministic,
      // not a Claude Vision guess.
      is_hero_shot:                  !!f.isHeroShot,
      parent_room_label:             f.parentRoomLabel || null,
      // NEW (found during before/after-pair conversation) — separate,
      // explicit opt-in for the vacant-holds-then-wipes-to-staged Ken
      // Burns reveal. Previously this fired automatically off
      // is_before_after alone, with no way for the user to decline it.
      use_reveal_effect:             !!f.useRevealEffect,
      // NEW (July 18, 2026 — CRITICAL FIX): reveal_preset and end_motion
      // were NEVER persisted here at all, in either code path. useRevealEffect
      // reached Railway correctly, but the two fields that actually SELECT
      // which Reveal Preset (classic_reveal/luxury_drift/cinematic_reveal)
      // and which End Motion continuation to use never did — meaning every
      // Reveal Preset selection was silently defaulting to classic_reveal
      // plus its first allowed End Motion on Railway's end, regardless of
      // what the user actually chose in build-video-demo.html. No error
      // anywhere; renderPipeline.js's own fallback
      // (REVEAL_PRESETS[frame.revealPreset] ? frame.revealPreset : "classic_reveal")
      // silently absorbed the missing data. Found while fixing the LTX
      // billing gap below — same root cause, same category of bug.
      reveal_preset:                 f.revealPreset || null,
      end_motion:                    f.endMotion || null,
      // FULL KLING REVERT (Sep 10, 2026) — f.ltxMotionPreset no longer
      // exists in the frame payload (build-video-demo.html never sends
      // it), so this always writes null now. Column kept as a dead,
      // harmless field rather than dropped outright — a Supabase schema
      // change wasn't part of this pass. Safe to drop in a future
      // migration once nothing reads it.
      ltx_motion_preset:             f.ltxMotionPreset || null,
      // NEW (July 19, 2026) — real, dedicated gating field for reveal
      // frames specifically. THE BILLING/GATING ENFORCEMENT POINT: which
      // engine is active decides the entire category of continuation
      // reachable for a reveal frame (Sam's explicit rule — Ken Burns
      // engine locks AI Motion out completely, AI Motion engine locks
      // standard Ken Burns out completely). Only meaningful when
      // use_reveal_effect is true; null otherwise.
      // "ltx" → "kling" (Sep 10, 2026 full Kling revert) — see
      // renderPipeline.js and build-video-demo.html for the matching rename.
      reveal_engine:                 f.useRevealEffect ? (f.revealEngine === "kling" ? "kling" : "ken_burns") : null,
    }));

    // FIX (July 14, 2026 — real diagnosis gap): this insert was never
    // checked for success at all. If it failed for ANY reason (a bad
    // value, a constraint violation, a transient Supabase error), the
    // code just continued as if nothing happened — the video_jobs row
    // already exists, Railway still gets dispatched, but with missing or
    // incomplete frame data and no error message anywhere pointing back
    // to what actually went wrong. Now verifies the insert actually
    // returned one row per frame sent, and throws a clear, specific error
    // if not — which the existing catch block already knows how to
    // handle correctly (refund + mark the job failed), it just never got
    // the chance to before now.
    const frameInsertRes = await supabase("POST", "video_job_frames", frameRows);
    if (!Array.isArray(frameInsertRes.data) || frameInsertRes.data.length !== frameRows.length) {
      console.error(
        "video_job_frames insert failed or returned an unexpected row count — status:", frameInsertRes.status,
        "| expected:", frameRows.length, "| got:", Array.isArray(frameInsertRes.data) ? frameInsertRes.data.length : typeof frameInsertRes.data,
        "| response:", JSON.stringify(frameInsertRes.data)
      );
      throw new Error(`Failed to create video_job_frames rows (status ${frameInsertRes.status}, expected ${frameRows.length} rows): ${JSON.stringify(frameInsertRes.data)}`);
    }

    // NEW (July 14, 2026) — same address lookup as createVideoJob, using
    // existing.listing_id (already selected above) since regenerate
    // doesn't receive listingId directly as a parameter.
    // Same fix as createVideoJob above — End Frame needs this regardless
    // of wantsNarration; see that comment for the full reasoning.
    let listingAddress = null;
    const listingRes = await supabase("GET", "listings", null, `?id=eq.${existing.listing_id}&select=address`);
    listingAddress = listingRes.data?.[0]?.address || null;

    const demoMotion = await usesNewMotion(userId);
    const cleanInfo = await getCleanCopyInfo(frameRows, existing.listing_id, demoMotion ? userId : null);
    const heroAssets = await require("./lib/hero-meta").heroIndex(require("./lib/hero-meta").serviceGet, [existing.listing_id]);
    const invUrls = await resolveForDispatch(frameRows, existing.listing_id, invGet, (k, secs) => require("./lib/hero-store").signedGet(k, secs));   // GAP-001: same on regenerate
    const endCardPayload = await buildEndCardPayload({ userId, projectId: existing.project_id, listingId: existing.listing_id, requestedVariant: endCardVariant });
    await dispatchToRailway({
      // Dec 30, 2026: short AI Motion prompts and 3 s clips, demo account only until Demo testing passes.
      demoMotion,
      ...endCardPayload,
      jobId,
      // Oct 18, 2026: this dispatch omitted projectId, so Railway stored the
      // finished files under smart-stage-video-finals/undefined/. Pass it
      // exactly as createVideoJob does.
      projectId: existing.project_id,
      formats,
      musicStyle: musicStyle || "default",
      wantsNarration: !!wantsNarration,
      voiceKey: voiceKey || null,
      ...(script ? { approvedNarration: script.payload } : {}),
      address: listingAddress,
      frames: frameRows.map(f => ({
        // Clean-copy mode: presigned UNBADGED image + badgeType (Railway overlays the badge).
        // No entry (older Final) → original URL, badgeType undefined → legacy path for the job.
        imageUrl:          (f.asset_id && invUrls.get(f.asset_id)) || cleanInfo.get(f.image_url)?.url || f.image_url,
        badgeType:         cleanInfo.get(f.image_url)?.badgeType,
        beforeUrl:         f.before_url,
        isBeforeAfter:     f.is_before_after,
        useAiMotion:       f.use_ai_motion,
        roomType:          f.room_type,
        roomLabel:         f.room_label, // NEW — footage-grounded narration, see narrationGen.js
        // NEW (Hero Shot B-Roll tagging) — same explicit-picklist pattern
        // as every fix above in this dispatch block: a field not named
        // here is silently dropped before Railway ever sees it. isHeroShot
        // and parentRoomLabel are read by narrationGen.js's word-budget
        // logic on the far side.
        isHeroShot:        !!f.is_hero_shot,
        parentRoomLabel:   f.parent_room_label,
        ...(heroAssets.has(f.staged_image_id) ? { heroAsset: heroAssets.get(f.staged_image_id) } : {}),
        motionPreset:      f.motion_preset,    // Ken Burns reads this field name
        klingMotionPreset: f.motion_preset,    // FIX: Kling reads THIS name — see
                                                 // matching comment in createVideoJob
                                                 // above for the full explanation.
        durationSeconds:   f.duration_seconds,
        sequenceOrder:     f.sequence_order,
        addContinuationMotion:       f.add_continuation_motion,
        continuationPreset:          f.continuation_preset,
        continuationDurationSeconds: f.continuation_duration_seconds,
        // NEW (July 9, 2026) — see matching comment in createVideoJob above.
        isOpenPlan:                  f.is_open_plan,
        useRevealEffect:              f.use_reveal_effect,
        // NEW (July 18, 2026) — see the frameRows insert comment for the
        // full diagnosis: these two were never forwarded to Railway at
        // all before this fix, despite reveal_preset/end_motion columns
        // now existing in the insert above them.
        revealPreset:                f.reveal_preset,
        endMotion:                   f.end_motion,
        // FULL KLING REVERT (Sep 10, 2026) — ltxMotionPreset is read back
        // here but renderPipeline.js no longer has a code path that reads
        // it (the standalone frame.ltxMotionPreset branch was removed);
        // this will always be null now. Harmless dead field, kept for the
        // same reason as the ltx_motion_preset column above.
        ltxMotionPreset:             f.ltx_motion_preset,
        // "ltx" → "kling" (Sep 10, 2026 full Kling revert) — read back for
        // renderPipeline.js's reveal branch gating check
        // (frame.revealEngine === "kling").
        revealEngine:                f.reveal_engine,
      })),
    });

    return {
      created: true,
      jobId,
      generationCount: nextGenerationCount,
      klingImagesCharged: totalAiMotionCost,
      bookendSurchargeCharged: bookendCharge.bookendImageCost,
      klingFramesFromPool: klingCharge.framesFromPool,
      narrationRequested: narrationResult.requested,
      narrationImagesCharged: narrationResult.narrationImagesCharged,
    };

  } catch (err) {
    console.error("regenerateVideoJob failed:", err.message, { jobId });

    // Same refund-on-platform-failure logic as createVideoJob — see that
    // function's catch block for the full reasoning.
    if (totalAiMotionCost > 0) {
      try {
        await callDebitCredit(userId, totalAiMotionCost, "kling_iteration_refund_dispatch_failed", true);
      } catch (refundErr) {
        console.error(
          "CRITICAL: Kling iteration debit refund failed after dispatch failure — manual ledger correction needed.",
          { userId, jobId, amount: totalAiMotionCost, originalError: err.message, refundError: refundErr.message }
        );
      }
    }

    // NEW (July 13, 2026) — refund pool frames too, same reasoning as
    // createVideoJob's catch block. Only refund if the PATCH above
    // actually succeeded before this failure (consumeKlingPoolFrames only
    // ran after that point) — best-effort guard, not perfectly precise,
    // but this whole path is already the narrow "genuine platform
    // failure" case, not the common path.
    if (klingCharge.framesFromPool > 0) {
      try {
        await refundKlingPoolFrames(userId, klingCharge.framesFromPool);
      } catch (refundErr) {
        console.error(
          "CRITICAL: Kling pool refund failed after dispatch failure — manual correction needed.",
          { userId, jobId, frames: klingCharge.framesFromPool, originalError: err.message, refundError: refundErr.message }
        );
      }
    }

    // NEW (audio build) — narration debit refund, same reasoning as above.
    if (narrationResult.narrationImagesCharged > 0) {
      try {
        await callDebitCredit(userId, narrationResult.narrationImagesCharged, "narration_refund_dispatch_failed", true);
      } catch (refundErr) {
        console.error(
          "CRITICAL: Narration debit refund failed after dispatch failure — manual ledger correction needed.",
          { userId, jobId, amount: narrationResult.narrationImagesCharged, originalError: err.message, refundError: refundErr.message }
        );
      }
    }

    await supabase("PATCH", "video_jobs",
      { status: "failed", error_message: err.message },
      `?id=eq.${jobId}`
    );
    return { error: "dispatch_failed", jobId };
  }
}

// ── VIDEO QUOTA (monthly INCLUDED video count — Solo 5 / Team 12 /
// Brokerage 40) ──────────────────────────────────────────────────────────
//
// CHANGE (July 13, 2026): no longer a hard gate. Per Sam's direction,
// exceeding this no longer blocks action=create — it's purely a reporting
// number now ("video #6 of 5 included this month"), separate from the
// Kling Motion Pool, which is what actually determines Kling billing
// regardless of how many videos have been created. Still tracked via the
// same video_quota_usage table/consumeVideoQuotaSlot mechanism as before,
// just no longer read as an allow/deny signal in createVideoJob.
//
// Completely independent from both the Image ledger and the Kling Motion
// Pool — three separate resources, each tracked in its own table.
//
// SCHEMA NOTE: this assumes a new `video_quota_usage` table:
//   user_id (uuid), period_start (date, first of the current month),
//   videos_downloaded (integer, default 0)
// One row per user per month. Not yet created — add via migration before
// this ships. monthly_video_limit comes from TIER_ALLOCATION-style lookup,
// mirrored here rather than imported from debit-credit.js since that file
// has no video-specific concept today; consider consolidating both
// allocation tables into one shared config file in a follow-up pass so
// Image allocation and video quota can't silently drift out of sync.
const MONTHLY_VIDEO_LIMIT = {
  individual_agent: 5,   // Solo
  team_member:      12,  // Team
  team_lead:         12,  // Team
  broker_admin:      40,  // Brokerage
};

function currentPeriodStart() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

// Returns { allowed: true, remaining } or { allowed: false, used, limit }.
// CHANGE (July 13, 2026): `allowed` is kept for backward compatibility but
// is no longer read by createVideoJob as a gate — see comment above. Does
// NOT increment anything — see consumeVideoQuotaSlot for the actual
// decrement.
async function checkVideoQuota(userId, ctxIn = null) {
  const ctx = ctxIn || await getPlanContext(userId);
  const limit = ctx.isTrial   ? TRIAL_VIDEO_LIMIT
              : ctx.isPackage ? ctx.packageCount * PACKAGE_VIDEOS_PER_PACKAGE
              : (MONTHLY_VIDEO_LIMIT[ctx.role] ?? 5);

  const periodStart = poolPeriodFor(ctx);
  const usageRes = await supabase("GET", "video_quota_usage", null,
    `?user_id=eq.${userId}&period_start=eq.${periodStart}&select=videos_downloaded`
  );
  const used = usageRes.data?.[0]?.videos_downloaded || 0;

  return used >= limit
    ? { allowed: false, used, limit }
    : { allowed: true, remaining: limit - used, used, limit };
}

// Increments the count, upserting the period row if it doesn't exist yet
// this month. Called only after every other download condition (status
// complete, not already charged, Image debit succeeded) has passed.
async function consumeVideoQuotaSlot(userId) {
  const periodStart = poolPeriodFor(await getPlanContext(userId));
  const existingRes = await supabase("GET", "video_quota_usage", null,
    `?user_id=eq.${userId}&period_start=eq.${periodStart}&select=id,videos_downloaded`
  );
  const existing = existingRes.data?.[0];

  if (existing) {
    await supabase("PATCH", "video_quota_usage",
      { videos_downloaded: existing.videos_downloaded + 1 },
      `?id=eq.${existing.id}`
    );
  } else {
    await supabase("POST", "video_quota_usage", {
      user_id:           userId,
      period_start:      periodStart,
      videos_downloaded: 1,
    });
  }
}

// ── ACTION: DOWNLOAD ─────────────────────────────────────────────────────
// Charges the flat assembly fee (+ any download-time Ken Burns cost, which
// is currently always 0 per PER_FRAME_COST — see calculateDownloadCost) and
// consumes one monthly video quota slot. Kling was already fully paid for
// at generation/regeneration time — this never touches Kling cost again.
// Charges once, on first download, idempotent for any later re-download of
// the same job. This is also the only place the real output URLs get
// returned — see getJobStatus below, which deliberately does NOT include
// them, so polling status alone can never hand over the finished file
// before it's been paid for.
//
// CHANGE (Image Economy v2): video quota check now happens BEFORE the
// Image debit, not after — if the user is out of video quota for the
// month, fail fast without touching the Image ledger at all. If quota is
// fine but Images are insufficient, fail there next, before either is
// actually consumed. Only once both checks pass do we debit Images AND
// consume a quota slot, in that order — see inline comments for why that
// order specifically.

// Fire-and-forget Pabbly delivery email — same body shape/pattern as the
// version this replaces in video-notify.js, just triggered from a
// different, later moment (see downloadVideoJob's header comment for why).
// A Pabbly outage here must never fail the download response itself — the
// charge has already succeeded by the time this runs, so the user has
// genuinely paid and gotten their result either way.
function triggerPabblyDelivery({ jobId, userId, listingId, output16x9Url, output9x16Url }) {
  (async () => {
    try {
      const [userRes, listingRes] = await Promise.all([
        supabase("GET", "users", null, `?id=eq.${userId}&select=email,full_name`),
        listingId
          ? supabase("GET", "listings", null, `?id=eq.${listingId}&select=address`)
          : Promise.resolve({ data: [] }),
      ]);
      const recipientEmail = userRes.data?.[0]?.email;
      const recipientName  = userRes.data?.[0]?.full_name || "";
      const address         = listingRes.data?.[0]?.address || "";

      if (!recipientEmail) {
        console.warn(`Video job ${jobId}: no email on file for user ${userId} — delivery email skipped.`);
        return;
      }
      if (!process.env.PABBLY_VIDEO_DELIVERY_WEBHOOK_URL) return;

      // 30-day signed URLs — this link has to survive being opened long
      // after the fact (email, not a live session), unlike the 1hr/24hr
      // windows used elsewhere in this file.
      const [signed16x9, signed9x16] = await Promise.all([
        signVideoUrl(output16x9Url, 60 * 60 * 24 * 30),
        signVideoUrl(output9x16Url, 60 * 60 * 24 * 30),
      ]);
      const pabblyUrl = new URL(process.env.PABBLY_VIDEO_DELIVERY_WEBHOOK_URL);
      const pabblyBody = JSON.stringify({
        jobId,
        recipientEmail,
        recipientName,
        propertyAddress: address,
        output16x9Url: signed16x9,
        output9x16Url: signed9x16,
        deliveredAt: new Date().toISOString(),
      });
      await new Promise((resolve) => {
        const req = https.request({
          hostname: pabblyUrl.hostname,
          path:     pabblyUrl.pathname + pabblyUrl.search,
          method:   "POST",
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(pabblyBody) },
        }, (res) => { res.on("data", () => {}); res.on("end", resolve); });
        req.on("error", (err) => {
          console.error(`Video job ${jobId}: Pabbly delivery webhook failed (non-fatal): ${err.message}`);
          resolve();
        });
        req.write(pabblyBody);
        req.end();
      });
      console.log(`Video job ${jobId}: Pabbly delivery email triggered for ${recipientEmail}.`);
    } catch (err) {
      console.error(`Video job ${jobId}: Pabbly delivery lookup/send error (non-fatal): ${err.message}`);
    }
  })();
}

async function downloadVideoJob({ jobId, userId }) {
  if (!jobId || !userId) throw new Error("Missing jobId or userId");

  const jobRes = await supabase("GET", "video_jobs", null,
    `?id=eq.${jobId}&select=id,user_id,status,output_16x9_url,output_9x16_url,output_16x9_unbranded_url,output_9x16_unbranded_url,credits_used,credits_charged_at,listing_id`
  );
  const job = jobRes.data?.[0];

  if (!job) return { error: "job_not_found" };
  if (job.user_id !== userId) return { error: "forbidden" };
  if (job.status !== "complete") return { error: "not_ready", status: job.status };

  // Already charged — idempotent, just hand back fresh signed URLs again.
  // No debit, no quota consumption, no Pabbly re-send — all of that
  // already happened on the first download. Signed fresh every call
  // (not cached) since a re-download request might come well after the
  // first one's 24-hour window expired.
  if (job.credits_charged_at) {
    const [signed16x9, signed9x16, signed16x9U, signed9x16U] = await Promise.all([
      signVideoUrl(job.output_16x9_url, 60 * 60 * 24),
      signVideoUrl(job.output_9x16_url, 60 * 60 * 24),
      signVideoUrl(job.output_16x9_unbranded_url, 60 * 60 * 24),
      signVideoUrl(job.output_9x16_unbranded_url, 60 * 60 * 24),
    ]);
    return {
      downloadReady: true,
      output16x9Url: signed16x9,
      output9x16Url: signed9x16,
      // Unbranded (MLS) versions: same single charge covers both. null when not rendered.
      output16x9UnbrandedUrl: signed16x9U,
      output9x16UnbrandedUrl: signed9x16U,
    };
  }

  // Video quota was already checked and consumed at Generate time (see
  // createVideoJob) — Download no longer touches it at all. Only Images
  // (the flat download-time fee) get checked/charged here now.
  //
  // FIX (Aug 16, 2026, found while building trial_video_free): a trial
  // user's free video has credits_used === 0, but debit-credit.js rejects
  // any cost < 1 outright (400, "Missing userId or cost") — it was never
  // designed to be called for a genuinely free charge. Every other
  // 0-cost path in this file (see resolveNarrationBilling) already
  // guards with `if (cost > 0)` before calling debit-credit.js; this one
  // didn't, so a trial user's free download would have hard-failed
  // instead of succeeding for free. Skipping the call entirely when
  // there's nothing to charge — same pattern, applied here too.
  let debitResult = { status: 200, data: { balance: null } };
  if (job.credits_used > 0) {
    debitResult = await callDebitCredit(userId, job.credits_used, "video_download");
  }

  if (debitResult.status === 402) {
    return {
      error:    debitResult.data?.code === "NO_SUB" ? "no_active_subscription" : "insufficient_credits",
      required: job.credits_used,
      balance:  debitResult.data?.balance,
    };
  }
  if (debitResult.status !== 200) {
    throw new Error(`Credit debit failed (status ${debitResult.status}): ${JSON.stringify(debitResult.data)}`);
  }

  await supabase("PATCH", "video_jobs",
    { credits_charged_at: new Date().toISOString() },
    `?id=eq.${jobId}`
  );

  // CHANGE (July 2026 — signed-delivery security fix): Pabbly delivery
  // moved here from video-notify.js's render-complete handler. This is
  // the first point a real download charge has actually succeeded —
  // firing the email here (instead of at render-complete, before any
  // payment) closes the same pre-payment-link-exposure gap the raw
  // preview URL had. Fire-and-forget — never blocks or fails the
  // download response itself.
  triggerPabblyDelivery({
    jobId,
    userId,
    listingId: job.listing_id,
    output16x9Url: job.output_16x9_url,
    output9x16Url: job.output_9x16_url,
  });

  const [downloadSigned16x9, downloadSigned9x16, downloadSigned16x9U, downloadSigned9x16U] = await Promise.all([
    signVideoUrl(job.output_16x9_url, 60 * 60 * 24),
    signVideoUrl(job.output_9x16_url, 60 * 60 * 24),
    signVideoUrl(job.output_16x9_unbranded_url, 60 * 60 * 24),
    signVideoUrl(job.output_9x16_unbranded_url, 60 * 60 * 24),
  ]);
  return {
    downloadReady: true,
    output16x9Url: downloadSigned16x9,
    output9x16Url: downloadSigned9x16,
    output16x9UnbrandedUrl: downloadSigned16x9U,
    output9x16UnbrandedUrl: downloadSigned9x16U,
  };
}

// ── ACTION: QUOTE (read-only — never charges anything) ──────────────────
//
// NEW (Image Economy v2 §6). This is the function the frontend's
// mandatory pre-generation confirmation screen calls — it has to show the
// exact Image cost and resulting balance BEFORE the user clicks Generate
// Video or Iterate, since both of those now charge real, non-refundable
// Images the instant they're clicked. This endpoint computes the same
// numbers createVideoJob/regenerateVideoJob would charge, but touches
// nothing — no debit, no row creation, no Railway call, no pool
// consumption.
//
// jobId is optional: omit it for a brand-new video, pass an existing
// jobId to quote an iteration. CHANGE (July 13, 2026): jobId no longer
// changes the PRICING here — generationCount is now purely informational
// (what to label the confirmation screen), since the Kling Motion Pool
// applies identically to create and regenerate. Only the subscriber's
// current pool balance determines the price.

async function quoteGeneration({ jobId, userId, frames, wantsNarration }) {
  if (!frames || frames.length === 0) throw new Error("No frames provided");

  let generationCount = 1;
  let narrationFreeUsed = false;
  if (jobId) {
    const existingRes = await supabase("GET", "video_jobs", null,
      `?id=eq.${jobId}&select=user_id,generation_count,narration_free_used`
    );
    const existing = existingRes.data?.[0];
    if (!existing) return { error: "job_not_found" };
    if (existing.user_id !== userId) return { error: "forbidden" };
    generationCount = (existing.generation_count || 1) + 1;
    narrationFreeUsed = !!existing.narration_free_used;
  }

  const klingCharge = await calculateKlingCharge(frames, userId);
  // FIX (July 18, 2026) — same usesAiMotion() fix as calculateKlingCharge
  // itself; this is the exact number build-video-demo.html's cost
  // breakdown displays as "AI Motion frames," so it must count LTX
  // selections the same way calculateKlingCharge's internal count does,
  // or the displayed frame count and the actual charged amount would
  // silently disagree with each other.
  const klingFrameCount = frames.filter(usesAiMotion).length;

  // NEW (July 21, 2026, auto-selection design) — see
  // computeBookendOverrideCharge's header for the full reasoning. Only
  // fires when a user has overridden position 1 and/or the last position
  // to AI Motion AND narration is on for this video.
  const bookendCharge = computeBookendOverrideCharge(frames, wantsNarration);

  // Narration quote — side-effect-free, mirrors resolveNarrationBilling's
  // cost math without actually debiting. CHANGE (July 14, 2026): takes a
  // plain wantsNarration boolean now — narration isn't pre-generated in
  // the frontend anymore (see resolveNarrationBilling's header comment),
  // so there's no audio URL to check for at quote time either.
  const narrationImageCost = wantsNarration ? (narrationFreeUsed ? NARRATION_IMAGE_COST : 0) : 0;

  // Read current balance directly from the ledger — deliberately NOT
  // going through debit-credit.js for this, since that file's only
  // balance-check path requires a cost argument and is built to debit on
  // success. Reading the ledger directly here keeps this endpoint truly
  // side-effect-free.
  const ledgerRes = await supabase("GET", "credit_ledger", null,
    `?user_id=eq.${userId}&order=created_at.desc&limit=1&select=balance_after`
  );
  const currentBalance = ledgerRes.data?.[0]?.balance_after ?? null;
  const totalCost = klingCharge.imageCost + narrationImageCost + bookendCharge.bookendImageCost;

  return {
    generationCount,
    isIteration: generationCount > 1,
    klingFrameCount,
    framesFromPool:     klingCharge.framesFromPool,
    billableKlingFrames: klingCharge.framesBilled,
    klingImageCost:      klingCharge.imageCost,
    poolRemainingBefore: klingCharge.poolRemainingBefore,
    poolLimit:           klingCharge.poolLimit,
    narrationRequested:   wantsNarration,
    narrationFreeUsed:    narrationFreeUsed,
    narrationImageCost:   narrationImageCost,
    bookendSurchargeCount: bookendCharge.bookendSurchargeCount,
    bookendImageCost:      bookendCharge.bookendImageCost,
    bookendPositions:      bookendCharge.bookendPositions,
    totalImageCost:       totalCost,
    currentBalance,
    balanceAfter: currentBalance !== null ? currentBalance - totalCost : null,
    wouldExceedBalance: currentBalance !== null ? totalCost > currentBalance : null,
  };
}

// ── ACTION: STATUS ───────────────────────────────────────────────────────

function fetchRailwayQueue(jobId) {
  return new Promise((resolve) => {
    if (!process.env.RAILWAY_RENDER_URL) return resolve(null);
    let url;
    try { url = new URL(`${process.env.RAILWAY_RENDER_URL}/queue/${encodeURIComponent(jobId)}`); } catch { return resolve(null); }
    const req = https.request({
      hostname: url.hostname, path: url.pathname, method: "GET",
      headers: { "x-railway-secret": process.env.RAILWAY_SECRET },
    }, (res) => {
      let d = ""; res.on("data", (c) => (d += c));
      res.on("end", () => { try { const j = JSON.parse(d); resolve(res.statusCode === 200 ? { state: j.state, ahead: j.ahead, running: j.running, waiting: j.waiting } : null); } catch { resolve(null); } });
    });
    req.setTimeout(3000, () => req.destroy());
    req.on("error", () => resolve(null));
    req.end();
  });
}

async function getJobStatus(jobId) {
  // CHANGE (July 10, 2026): output_16x9_url/output_9x16_url ARE included
  // here, by design — the Kling charge happens at Generate, not Download
  // (see calculateKlingCharge), so by the time a job reaches "complete,"
  // the real cost is already paid. Gating the video behind Download
  // doesn't protect revenue; Download is a separate flat fee for formal
  // export/compliance-page-attachment, not for "unlocking" paid-for
  // content. The point of showing the real video here is letting the
  // user genuinely watch what they got and decide Download vs. Iterate
  // BEFORE committing — iterating loses frame selection/ordering/motion
  // assignments, so that decision needs the real result. No watermark —
  // Sam's explicit call, no separate "free draft" tier for video.
  //
  // CHANGE (July 2026 — signed-delivery security fix; storage migrated
  // Aug 25, 2026 from Cloudinary to S3, mechanism unchanged): the DB
  // still stores the raw S3 key — it has no working URL on its own (the
  // prefix isn't public). What actually goes out over the wire here is a
  // freshly minted 1-hour presigned URL — long enough to cover one real
  // viewing session, short enough that a URL grabbed out of dev tools or
  // a saved network log is dead well before it could be reused later.
  // This is what closes the gap the raw-key version had without undoing
  // the July 10 decision above: the user still watches the real, full
  // result live.
  const r = await supabase("GET", "video_jobs", null,
    `?id=eq.${jobId}&select=id,status,thumbnail_url,output_16x9_url,output_9x16_url,output_16x9_unbranded_url,output_9x16_unbranded_url,credits_used,credits_charged_at,generation_count,kling_images_charged,narration_script,error_message,created_at,completed_at`
  );
  const job = r.data?.[0];
  if (!job) return null;

  const [statusSigned16x9, statusSigned9x16, statusSigned16x9U, statusSigned9x16U] = await Promise.all([
    signVideoUrl(job.output_16x9_url, 60 * 60),
    signVideoUrl(job.output_9x16_url, 60 * 60),
    signVideoUrl(job.output_16x9_unbranded_url, 60 * 60),
    signVideoUrl(job.output_9x16_unbranded_url, 60 * 60),
  ]);

  // Oct 18, 2026: while the job is waiting for / in a render, ask Railway where
  // it stands in the shared render queue so the page can say "N ahead". Best
  // effort only: any failure just means no queue note.
  let queue = null;
  if (job.status === "queued" || job.status === "processing") {
    try { queue = await fetchRailwayQueue(jobId); } catch (_) { queue = null; }
  }

  return {
    ...job,
    queue,
    output_16x9_url: statusSigned16x9,
    output_9x16_url: statusSigned9x16,
    output_16x9_unbranded_url: statusSigned16x9U,
    output_9x16_unbranded_url: statusSigned9x16U,
  };
}

// ── HANDLER ──────────────────────────────────────────────────────────────

exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers, body: "" };

  const action = event.queryStringParameters?.action;

  try {
    if (action === "balance") {
      // NEW (July 10, 2026) — the video-builder UI needs to show a real
      // Image balance on load, before any frames exist to quote against.
      // debit-credit.js can't answer this: it's POST-only and requires a
      // cost argument, built to debit on success, not to peek. quoteGeneration
      // below has the exact same problem in reverse — it requires frames.
      // Reusing the identical side-effect-free ledger read already proven
      // there, just without the Kling cost math attached to it.
      const userId = event.queryStringParameters?.userId;
      if (!userId) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing userId" }) };
      const ledgerRes = await supabase("GET", "credit_ledger", null,
        `?user_id=eq.${userId}&order=created_at.desc&limit=1&select=balance_after`
      );
      const currentBalance = ledgerRes.data?.[0]?.balance_after ?? null;

      // NEW (July 13 fix) — the front end also needs the real video quota
      // (used/limit/remaining) to show accurately, since the quota slot is
      // now consumed at Generate (action=create), not at Download — see
      // checkVideoQuota's July 10 comment. Reusing that exact function here
      // rather than re-deriving the used/limit math a second time; this call
      // is read-only (checkVideoQuota never mutates), so it's safe to call
      // from a GET-style balance check with no side effects.
      const planCtx = await getPlanContext(userId);
      const quota = await checkVideoQuota(userId, planCtx);
      const klingPool = await getKlingPoolStatus(userId, planCtx);
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          balance: currentBalance,
          planStatus:      planCtx.status,
          aiMotionAllowed: !planCtx.isTrial,
          videoQuotaUsed:  quota.used,
          videoQuotaLimit: quota.limit,
          klingPoolUsed:   klingPool.used,
          klingPoolLimit:  klingPool.limit,
        }),
      };
    }

    if (action === "frames") {
      const listingId = event.queryStringParameters?.listingId;
      if (!listingId) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing listingId" }) };
      const { stagedFrames, externalFrames } = await getFramesForListing(listingId);
      // Oct 17, 2026 — saved listing details (no price) so the video/Reel builders can prefill.
      // Oct 17, 2026 — also the address and a minimal branding summary for the Reel intake form
      // (address is shown read-only; the summary tells the agent whether a Branded version can be
      // made). Name/DRE/brokerage are already public on the compliance page.
      let listingDetails = null, listingAddress = null, brandingSummary = null;
      try {
        const ld = await supabase("GET", "listings", null, `?id=eq.${encodeURIComponent(listingId)}&select=address,user_id,beds,baths,sqft,year_built&limit=1`);
        const row = ld.data?.[0] || null;
        if (row) {
          listingAddress = row.address || null;
          listingDetails = { beds: row.beds ?? null, baths: row.baths ?? null, sqft: row.sqft ?? null, year_built: row.year_built ?? null };
          try {
            const b = await brandingForUser(row.user_id);
            brandingSummary = {
              complete: !!(b.hasProfile && b.licensedName && b.dreNumber && b.brokerageName),
              licensedName: b.hasProfile ? (b.licensedName || "") : "",
              dre: b.dreNumber || "",
              brokerage: b.brokerageName || "",
            };
          } catch (be) { console.warn("frames: branding summary failed (non-fatal):", be.message); }
        }
      } catch (e) { console.warn("frames: listing details fetch failed (non-fatal):", e.message); }
      return { statusCode: 200, headers, body: JSON.stringify({ stagedFrames, externalFrames, listingDetails, listingAddress, brandingSummary }) };
    }

    if (action === "add-external-photo") {
      const body = JSON.parse(event.body || "{}");
      const { listingId, userId, imageUrl, roomType, sourceLabel } = body;
      if (!listingId || !imageUrl) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing listingId or imageUrl" }) };
      }
      const result = await addExternalPhoto({ listingId, userId, imageUrl, roomType, sourceLabel });
      return { statusCode: 200, headers, body: JSON.stringify(result) };
    }

    // Updates the room tag of a saved upload. Login token required.
    if (action === "update-external-photo") {
      const { requireUser, canAccessListing, UUID_RE } = require("./lib/reel-auth-lib");
      const auth = await requireUser(event);
      if (auth.error) return { statusCode: auth.error.status, headers, body: JSON.stringify(auth.error.body) };
      const body = JSON.parse(event.body || "{}");
      const photoId = String(body.photoId || "");
      const roomType = String(body.roomType || "").slice(0, 120);
      if (!UUID_RE.test(photoId) || !roomType) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing photoId or roomType" }) };
      }
      const pr = await supabase("GET", "external_photos", null, `?id=eq.${photoId}&select=listing_id&limit=1`);
      const photo = Array.isArray(pr.data) ? pr.data[0] : null;
      if (!photo) return { statusCode: 404, headers, body: JSON.stringify({ error: "Photo not found" }) };
      const lr = await supabase("GET", "listings", null, `?id=eq.${photo.listing_id}&select=id,user_id,team_id,brokerage_id&limit=1`);
      if (!(await canAccessListing(auth.user.id, Array.isArray(lr.data) ? lr.data[0] : null))) {
        return { statusCode: 403, headers, body: JSON.stringify({ error: "You don't have access to this photo." }) };
      }
      const upd = await supabase("PATCH", "external_photos", { room_type: roomType }, `?id=eq.${photoId}`);
      if (upd.status >= 300) throw new Error("Could not update photo");
      return { statusCode: 200, headers, body: JSON.stringify({ updated: true }) };
    }

    // Oct 21, 2026 — remove an uploaded professional photo that was only "picked",
    // never used. Login token required (same rules as the Reel endpoints). A photo
    // already used by any Video or Reel is refused (409) so compliance pages and
    // finished videos never lose their "original" image.
    if (action === "remove-external-photo") {
      const { requireUser, canAccessListing, UUID_RE } = require("./lib/reel-auth-lib");
      const auth = await requireUser(event);
      if (auth.error) return { statusCode: auth.error.status, headers, body: JSON.stringify(auth.error.body) };
      const body = JSON.parse(event.body || "{}");
      const photoId = String(body.photoId || "");
      if (!UUID_RE.test(photoId)) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing photoId" }) };
      }
      const pr = await supabase("GET", "external_photos", null, `?id=eq.${photoId}&select=id,listing_id,image_url&limit=1`);
      const photo = Array.isArray(pr.data) ? pr.data[0] : null;
      if (!photo) return { statusCode: 200, headers, body: JSON.stringify({ removed: true, alreadyGone: true }) };
      const lr = await supabase("GET", "listings", null, `?id=eq.${photo.listing_id}&select=id,user_id,team_id,brokerage_id&limit=1`);
      const listing = Array.isArray(lr.data) ? lr.data[0] : null;
      if (!(await canAccessListing(auth.user.id, listing))) {
        return { statusCode: 403, headers, body: JSON.stringify({ error: "You don't have access to this photo." }) };
      }
      const inUse = { error: "This photo is already used in a video or Reel, so it can't be removed.", code: "photo_in_use" };
      // Reels reference photos by id in reel_jobs.source_photos.
      const rr = await supabase("GET", "reel_jobs", null, `?listing_id=eq.${photo.listing_id}&select=source_photos`);
      if (rr.status >= 300) throw new Error("Could not check Reel usage");
      const usedByReel = (Array.isArray(rr.data) ? rr.data : []).some(j =>
        Array.isArray(j.source_photos) && j.source_photos.some(p => p && p.id === photoId));
      if (usedByReel) return { statusCode: 409, headers, body: JSON.stringify(inUse) };
      // Videos copy the image URL into video_job_frames.
      const vr = await supabase("GET", "video_job_frames", null, `?image_url=eq.${encodeURIComponent(photo.image_url)}&select=id&limit=1`);
      if (vr.status >= 300) throw new Error("Could not check Video usage");
      if (Array.isArray(vr.data) && vr.data.length) return { statusCode: 409, headers, body: JSON.stringify(inUse) };
      const del = await supabase("DELETE", "external_photos", null, `?id=eq.${photoId}`);
      if (del.status >= 300) throw new Error("Could not remove photo");
      return { statusCode: 200, headers, body: JSON.stringify({ removed: true }) };
    }

    if (action === "autoSelect") {
      // CHANGED (this session — real bug found via browser console:
      // "Unexpected token '<', <HE... is not valid JSON"). This used to
      // call generateAutoSelection() inline and await it here — a single
      // Claude Vision call analyzing every photo in the listing (up to 30,
      // MAX_FRAMES) and reasoning through order/grouping/structure/motion
      // for each one is genuinely slow, and real-world testing (11 photos)
      // blew past Netlify's synchronous function timeout. Netlify itself
      // then returns its own HTML timeout page instead of anything this
      // function's own error handling ever sees — hence the frontend
      // trying to JSON.parse an HTML page. Same root cause narration hit
      // (see generate-narration-background.js's header), same fix: this is
      // now a dispatcher that fires autoSelect-background.js (a real
      // Background Function, 15-minute ceiling) and returns immediately
      // with a jobId — the actual Claude call happens over there now.
      // Frontend polls check-autoSelect.js for the result, same shape
      // check-narration.js already uses.
      const body = JSON.parse(event.body || "{}");
      const { frames, narrationEnabled, hasExteriorEnhancement, userId } = body;
      if (!frames || !frames.length) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing frames" }) };
      }
      if (!process.env.ANTHROPIC_API_KEY) {
        return { statusCode: 500, headers, body: JSON.stringify({ error: "Auto-selection is not configured (missing ANTHROPIC_API_KEY)" }) };
      }

      // NEW (this session — Sam's rule: automatic AI Motion is capped at
      // 3 frames per video by plan inclusion, but that's a CEILING, not a
      // guarantee — if the subscriber's real monthly pool has fewer than
      // 3 left, autoSelect.js needs to know that lower real number, not
      // just the flat 3. Reuses getKlingPoolStatus exactly as action=
      // balance already does — same read, no new query shape.
      let poolRemaining = null;
      if (userId) {
        try {
          const poolStatus = await getKlingPoolStatus(userId);
          poolRemaining = poolStatus.remaining;
        } catch (err) {
          console.error("autoSelect: failed to read pool balance, letting autoSelect.js fall back to its own default cap:", err.message);
        }
      }

      // Demo account: the Open Plan walkthrough order. Decided here from the signed-in account, never by the page.
      const walkthrough = !!userId && await isDemoAccount(userId);

      const jobId = `as-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const siteUrl = selfBase(event, process.env.URL || `https://${event.headers.host}`);

      try {
        // Fire-and-forget by convention, not by skipping the await: a
        // Background Function returns its 202 near-instantly regardless of
        // how long the handler actually runs afterward, so this await
        // resolves fast — it is NOT waiting for generateAutoSelection()
        // to finish, only for Netlify to accept the dispatch.
        await fetch(`${siteUrl}/.netlify/functions/autoSelect-background`, {
          method: "POST", redirect: "error",
          headers: { "Content-Type": "application/json", "x-internal-key": require("./lib/internal-call-lib").internalKey(`${siteUrl}/.netlify/functions/autoSelect-background`) },
          body: JSON.stringify({ jobId, frames, narrationEnabled, hasExteriorEnhancement, poolRemaining, walkthrough }),
        });
      } catch (err) {
        console.error("autoSelect dispatch failed:", err.message);
        return { statusCode: 500, headers, body: JSON.stringify({ error: "Auto-selection failed to start", detail: err.message }) };
      }

      return { statusCode: 200, headers, body: JSON.stringify({ jobId }) };
    }

    if (action === "quote") {
      const body = JSON.parse(event.body || "{}");
      const { jobId, userId, wantsNarration } = body;
      const frames = stripRevealIneligible(heroKenBurnsOnly(body.frames)); // the quote prices what will really run
      if (!userId || !frames) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing required fields" }) };
      }
      const result = await quoteGeneration({ jobId, userId, frames, wantsNarration: !!wantsNarration });
      const QUOTE_STATUS_CODES = { job_not_found: 404, forbidden: 403 };
      const statusCode = result.error ? (QUOTE_STATUS_CODES[result.error] || 500) : 200;
      return { statusCode, headers, body: JSON.stringify(result) };
    }

    if (action === "create") {
      const body = JSON.parse(event.body || "{}");
      const { listingId, projectId, userId, frames, formats, musicStyle, wantsNarration, voiceKey, endCardVariant, approvedScript: approved } = body;
      if (!listingId || !userId || !frames) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing required fields" }) };
      }
      // GAP-001: saved Camera Ready photos are private. A request that names one must carry the signed-in user's token and that user must be
      // the one the request is for. (Legacy requests, which name no saved photo, are handled exactly as before.)
      let callerId = null;
      if (Array.isArray(frames) && frames.some((f) => f && f.assetId)) {
        const me = await require("./lib/hero-auth").authUser(event);
        if (!me) return { statusCode: 401, headers, body: JSON.stringify({ error: "Please sign in again to use your saved photos.", code: "UNAUTHORIZED" }) };
        callerId = me.id;
      }
      const result = await createVideoJob({
        listingId, projectId, userId, frames, endCardVariant, callerId, approved,
        formats: formats || ["16x9", "9x16"],
        musicStyle,
        wantsNarration: !!wantsNarration,
        voiceKey: voiceKey || null,
      });
      // CHANGE (Image Economy v2): create now CAN fail on payment — if
      // there are more than 3 Kling frames, Images are debited here before
      // anything is created. insufficient_credits/no_active_subscription
      // are real possible outcomes now, not just dispatch_failed.
      const CREATE_STATUS_CODES = {
        insufficient_credits:   402,
        no_active_subscription: 402,
        ai_motion_not_in_trial: 403,
        dispatch_failed:        500,
        script_review:          409,
      };
      const statusCode = result.error ? (CREATE_STATUS_CODES[result.error] || 500) : 200;
      return { statusCode, headers, body: JSON.stringify(result) };
    }

    if (action === "regenerate") {
      const body = JSON.parse(event.body || "{}");
      const { jobId, userId, frames, formats, musicStyle, wantsNarration, voiceKey, endCardVariant, approvedScript: approved } = body;
      if (!jobId || !userId || !frames) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing required fields" }) };
      }
      // GAP-001: saved Camera Ready photos are private. A request that names one must carry the signed-in user's token and that user must be
      // the one the request is for. (Legacy requests, which name no saved photo, are handled exactly as before.)
      let callerId = null;
      if (Array.isArray(frames) && frames.some((f) => f && f.assetId)) {
        const me = await require("./lib/hero-auth").authUser(event);
        if (!me) return { statusCode: 401, headers, body: JSON.stringify({ error: "Please sign in again to use your saved photos.", code: "UNAUTHORIZED" }) };
        callerId = me.id;
      }
      const result = await regenerateVideoJob({
        jobId, userId, frames, endCardVariant, callerId, approved,
        formats: formats || ["16x9", "9x16"],
        musicStyle,
        wantsNarration: !!wantsNarration,
        voiceKey: voiceKey || null,
      });
      const REGENERATE_STATUS_CODES = {
        job_not_found:           404,
        forbidden:                403,
        insufficient_credits:     402,
        no_active_subscription:  402,
        ai_motion_not_in_trial:  403,
        dispatch_failed:          500,
        script_review:            409,
      };
      const statusCode = result.error ? (REGENERATE_STATUS_CODES[result.error] || 500) : 200;
      return { statusCode, headers, body: JSON.stringify(result) };
    }

    if (action === "download") {
      const body = JSON.parse(event.body || "{}");
      const { jobId, userId } = body;
      if (!jobId || !userId) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing jobId or userId" }) };
      }
      const result = await downloadVideoJob({ jobId, userId });
      const DOWNLOAD_STATUS_CODES = {
        job_not_found:           404,
        forbidden:                403,
        not_ready:                409, // job exists but isn't complete yet
        insufficient_credits:     402,
        no_active_subscription:  402,
        video_quota_exceeded:    403, // distinct from payment errors — this
                                       // is a plan-limit block, not a
                                       // balance problem; frontend should
                                       // show "upgrade plan" not "buy Images"
      };
      const statusCode = result.error ? (DOWNLOAD_STATUS_CODES[result.error] || 500) : 200;
      return { statusCode, headers, body: JSON.stringify(result) };
    }

    if (action === "pending") {
      // NEW — videos the user started but hasn't downloaded yet (still
      // rendering, or finished and waiting for review/Download). Lets the
      // builder resume on return and PRO show an "awaiting download"
      // banner. Download is what attaches a video to the compliance page
      // (credits_charged_at is set at Download), so null = not yet
      // downloaded. Lookup is by userId, same convention as "balance".
      const userId = event.queryStringParameters?.userId;
      const listingId = event.queryStringParameters?.listingId;
      if (!userId) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing userId" }) };
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      let q = `?user_id=eq.${encodeURIComponent(userId)}&status=in.(queued,processing,complete)&credits_charged_at=is.null&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=10&select=id,listing_id,status,formats,generation_count,created_at,completed_at`;
      if (listingId) q += `&listing_id=eq.${encodeURIComponent(listingId)}`;
      const r = await supabase("GET", "video_jobs", null, q);
      const jobs = Array.isArray(r.data) ? r.data : [];
      const ids = [...new Set(jobs.map(j => j.listing_id).filter(Boolean))];
      const addr = {};
      if (ids.length) {
        const lr = await supabase("GET", "listings", null, `?id=in.(${ids.map(encodeURIComponent).join(",")})&select=id,address`);
        for (const l of (lr.data || [])) addr[l.id] = l.address;
      }
      return { statusCode: 200, headers, body: JSON.stringify({
        jobs: jobs.map(j => ({ ...j, address: addr[j.listing_id] || null })),
      }) };
    }

    if (action === "status") {
      const jobId = event.queryStringParameters?.jobId;
      if (!jobId) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing jobId" }) };
      const job = await getJobStatus(jobId);
      if (!job) return { statusCode: 404, headers, body: JSON.stringify({ error: "Job not found" }) };
      return { statusCode: 200, headers, body: JSON.stringify(job) };
    }

    // Demo account only: record the approved script and report the fit. Charges nothing and creates no job.
    if (action === "narration-check" || action === "narration-check-status") {
      const body = JSON.parse(event.body || "{}");
      if (!body.userId || !(await isDemoAccount(body.userId))) return { statusCode: 403, headers, body: JSON.stringify({ error: "Not available on this account." }) };
      const check = require("./lib/narration-check");
      let sent;
      if (action === "narration-check") {
        const { listingId, frames, voiceKey, approvedScript: approved } = body;
        if (!listingId || !Array.isArray(frames) || !frames.length || !voiceKey) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing required fields" }) };
        const run = stripRevealIneligible(heroKenBurnsOnly(frames));   // the frames a render would really use
        const script = await require("./lib/approved-narration").approve({ userId: body.userId, listingId, frames: run, approved });
        if (!script) return { statusCode: 409, headers, body: JSON.stringify({ error: "script_review", message: "Write a script first." }) };
        if (script.error) return { statusCode: 409, headers, body: JSON.stringify(script) };
        sent = await check.start({ demoMotion: true, wantsNarration: true, voiceKey, approvedNarration: script.payload, frames: check.lengthFrames(run) });
      } else {
        if (!/^[0-9a-f]{32}$/.test(String(body.checkId))) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing check" }) };
        sent = await check.status(body.checkId);
      }
      if (!sent.data || sent.status >= 300) return { statusCode: 502, headers, body: JSON.stringify({ error: "The video engine did not answer. Try again." }) };
      return { statusCode: 200, headers, body: JSON.stringify(sent.data) };
    }

    return { statusCode: 400, headers, body: JSON.stringify({ error: "Unknown action: " + action }) };

  } catch (err) {
    console.error("video-job error:", err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};

// Phase 0a (Dec 22, 2026): sign-in and ownership are checked before the handler runs. See lib/guard.js.
exports.handler = require("./lib/guard").protect(exports.handler, {
  check: async ({ userId, body, query }) => {
    const g = require("./lib/guard");
    const action = query.action;
    if (["balance", "pending"].includes(action) && query.userId !== userId) throw g.notYours();
    if (["create", "regenerate", "download", "quote"].includes(action) && body.userId !== userId) throw g.notYours();
    // Check both places a listing id can arrive, so one can't stand in for the other.
    for (const listingId of [body.listingId, query.listingId]) if (listingId) await g.assertListingId(userId, listingId);
    if (["create", "regenerate"].includes(action) && Array.isArray(body.frames)) {
      await g.assertStagedUrls(userId, body.frames.map((f) => f && f.imageUrl));
    }
    if (body.projectId) await g.assertProjectId(userId, body.projectId);
    const jobId = action === "status" ? query.jobId : ["regenerate", "download", "quote"].includes(action) ? body.jobId : null;
    if (jobId) await g.assertVideoJob(userId, jobId);
  },
});

exports._getCleanCopyInfo = getCleanCopyInfo;
exports._validateFormatChoice = validateFormatChoiceForAiMotion;
exports._markHeroCleanReady = markHeroCleanReady;   // for tests
exports._frameLimit = frameLimit;
exports._createVideoJob = createVideoJob;
exports._regenerateVideoJob = regenerateVideoJob;

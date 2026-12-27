// stage-openai.js — Job dispatcher
// Fires stage-openai-background and returns jobId immediately
// Image conversion to PNG happens in background function
//
// CHANGE (Oct 1, 2026 — draft monitoring + abuse protection). This endpoint used to
// be fully anonymous: no login check, and it trusted the caller's `quality`.
// Now:
//  • The caller's Supabase login token is read (same pattern as debit-credit.js).
//    STAGE_AUTH_MODE = "log" (DEFAULT) lets unauthenticated calls through but marks
//    them, so you can see in staging_usage whether any legit flow isn't sending a
//    token before you flip to "enforce", which rejects them with 401.
//  • Quality is no longer taken from the client. The server decides it:
//    env STAGE_QUALITY (default "low").
//  • Optional draft limits (OFF unless the env vars are set):
//      STAGE_DRAFT_LIMIT_PER_IMAGE  — max completed drafts per photo per user
//      STAGE_DRAFT_LIMIT_PER_MONTH  — max completed drafts per user, rolling 30 days
//      STAGE_LIMIT_EXEMPT_USER_IDS  — comma-separated user ids that skip both limits
//    Limits fail OPEN: if the usage table can't be read, staging is never blocked.
//  • Context (kind, projectId, imageKey) from the page is passed through so the
//    background function can record who staged what (table: staging_usage).
//  • The trigger to the background function now carries the shared INTERNAL_API_KEY
//    header (same secret debit-credit.js already uses) so the background function
//    can refuse direct calls once STAGE_BG_REQUIRE_KEY=true is set there.

const https = require("https");
const { selfBase } = require("./lib/self-dispatch-lib");   // Nov 5, 2026: background jobs stay on the deploy that received the request
const sharp = require("sharp");
const { withTvRule } = require("./lib/tv-screen-rule");
const { STAGING_KINDS } = require("./lib/image-model");
const { heroPromptFor } = require("./lib/hero-style");
const { HERO_STYLES } = require("./lib/hero-credit-rules");
const { rpc: heroRpc } = require("./lib/hero-orders-db");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY;

const AUTH_MODE = (process.env.STAGE_AUTH_MODE || "enforce").toLowerCase(); // "log" | "enforce"
const QUALITY   = ["low", "medium", "high"].includes(process.env.STAGE_QUALITY) ? process.env.STAGE_QUALITY : "low";
const LIMIT_PER_IMAGE = parseInt(process.env.STAGE_DRAFT_LIMIT_PER_IMAGE || "0", 10) || 0;
const LIMIT_PER_MONTH = parseInt(process.env.STAGE_DRAFT_LIMIT_PER_MONTH || "0", 10) || 0;
const EXEMPT_IDS = new Set((process.env.STAGE_LIMIT_EXEMPT_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean));

// Compress image if needed — keeps payload under Netlify's 6MB limit
// and reduces OpenAI processing time on large inputs
// Target: max 1536px on longest side, max 1.5MB file size
// 768px is the standard input size. Platform admins' (PLATFORM_ADMIN_USER_IDS) Hero Shots send up to
// 1536px (Dec 14, 2026 trial); an admin can ask for 768 or 1024 per request to compare.
const DEFAULT_INPUT_DIM = 768;
const isPlatformAdmin = (userId) => !!userId && (process.env.PLATFORM_ADMIN_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean).includes(userId);
function inputDimFor(userId, kind, ctx) {
  if (kind !== "hero") return DEFAULT_INPUT_DIM;
  // Dec 17, 2026: every Hero Shot is sent at 1536px. Only an administrator can ask for 768 or 1024 to compare.
  const asked = ctx && ctx.inputDim;
  return isPlatformAdmin(userId) && (asked === DEFAULT_INPUT_DIM || asked === 1024) ? asked : LARGE_DIMS[0];
}

async function prepareImage(imageBase64, mimeType, targetMaxDim = DEFAULT_INPUT_DIM) {
  const buffer = Buffer.from(imageBase64, "base64");
  const meta = await sharp(buffer).metadata();
  const sizeKB = Math.round(buffer.length / 1024);
  const maxDim = Math.max(meta.width || 0, meta.height || 0);

  console.log(`Image input: ${meta.width}x${meta.height} ${sizeKB}KB format=${meta.format} channels=${meta.channels} hasAlpha=${meta.hasAlpha} orientation=${meta.orientation||'none'}`);

  // Netlify function-to-function payload limit is ~300KB
  // Target: max 1024px longest side, max 200KB — ensures payload stays under 280KB
  const TARGET_MAX_DIM = targetMaxDim;  // Background function payload limit ~100KB — keep well under
  const TARGET_MAX_KB  = targetMaxDim > DEFAULT_INPUT_DIM ? 150 : 80;

  const needsResize = maxDim > TARGET_MAX_DIM || sizeKB > TARGET_MAX_KB;
  const hasAlpha    = meta.hasAlpha || meta.channels === 4;
  const hasRotation = meta.orientation && meta.orientation !== 1;
  const isPNG       = meta.format === 'png';

  if (needsResize || hasAlpha || hasRotation || isPNG) {
    let pipeline = sharp(buffer)
      .rotate()
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .resize(TARGET_MAX_DIM, TARGET_MAX_DIM, { fit: "inside", withoutEnlargement: true });

    const normalized = await pipeline
      .jpeg({ quality: 85, mozjpeg: false })
      .toBuffer();

    const normMeta = await sharp(normalized).metadata();
    console.log(`Image normalized: ${normMeta.width}x${normMeta.height} ${Math.round(normalized.length/1024)}KB → JPEG`);
    return { base64: normalized.toString("base64"), mimeType: "image/jpeg" };
  }

  console.log(`Image OK: ${meta.width}x${meta.height} ${sizeKB}KB — no normalization needed`);
  return { base64: imageBase64, mimeType };
}

// ── Virtual staging input and room rules (all users from Dec 14, 2026) ──
//  1. Virtual staging input up to 1536px, stepped down until the whole background
//     request is under LARGE_MAX_BYTES (Netlify's background limit is 256KB).
//     If the hand-off fails, retries at 1152px, then the standard 768px input.
//  2. Wall-controls rule added to vacant staging prompts.
const LARGE_MAX_BYTES = 240000;
const LARGE_DIMS      = [1536, 1344, 1152, 1024, 896];
const LARGE_QUALITIES = [85, 80, 75, 70];
const HANDOFF_DIMS    = [1536, 1152];   // tried in this order before the standard input
const VACANT_KINDS    = new Set(["stage", "restage", "clean_stage"]);
const WALL_CONTROLS_RULE =
  "WALL CONTROLS: Light switches, thermostats and other functional wall controls stay exactly where they are. " +
  "Hung pictures, mirrors and decor must sit fully above light switches, thermostats and outlets so they remain usable in their current location. " +
  "Resize the art, or the furniture below it, so the arrangement fits, such as a smaller picture centered over a console. " +
  "Size all furniture and props to fit the available space.";
const TV_COVER_RULE =
  "A mounted TV covers any outlet box behind it; nothing behind the TV shows through the screen.";

// Placed right after the style furnishing list (which ends before OUTPUT REQUIREMENTS).
const OPTIONAL_PROPS_RULE =
  "Greenery and styling accessories are available to use but are not mandatory. If the room and zone instructions say not to place an item, do not place it.";
const withOptionalProps = (prompt) => {
  const at = prompt.indexOf("\n\nOUTPUT REQUIREMENTS");
  return at < 0 ? `${prompt}\n\n${OPTIONAL_PROPS_RULE}` : `${prompt.slice(0, at)}\n\n${OPTIONAL_PROPS_RULE}${prompt.slice(at)}`;
};

async function prepareLargeImage(imageBase64, maxBase64Length, maxDim) {
  const buffer = Buffer.from(imageBase64, "base64");
  for (const dim of LARGE_DIMS.filter(d => d <= maxDim)) {
    for (const quality of LARGE_QUALITIES) {
      const { data, info } = await sharp(buffer)
        .rotate()
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .resize(dim, dim, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: false })
        .toBuffer({ resolveWithObject: true });
      const base64 = data.toString("base64");
      if (base64.length <= maxBase64Length) {
        return { base64, mimeType: "image/jpeg", dim, quality, width: info.width, height: info.height };
      }
    }
  }
  return null;
}

// ── Login check (same approach as debit-credit.js) ────────────────────────────
function verifyJWT(authHeader) {
  return new Promise((resolve) => {
    if (!SUPABASE_URL || !SERVICE_KEY) { resolve(null); return; }
    if (!authHeader || !authHeader.startsWith("Bearer ")) { resolve(null); return; }
    const jwt = authHeader.split(" ")[1];
    const url = new URL(`${SUPABASE_URL}/auth/v1/user`);
    const req = https.request({
      hostname: url.hostname, path: url.pathname, method: "GET",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${jwt}` },
    }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try { const p = JSON.parse(data); resolve(res.statusCode === 200 && p.id ? p : null); }
        catch { resolve(null); }
      });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(5000, () => { req.destroy(); resolve(null); });
    req.end();
  });
}

// ── Count rows in staging_usage (for the optional limits). Returns null on any
// problem so callers can fail open. ───────────────────────────────────────────
function countUsage(query) {
  return new Promise((resolve) => {
    if (!SUPABASE_URL || !SERVICE_KEY) { resolve(null); return; }
    const url = new URL(`${SUPABASE_URL}/rest/v1/staging_usage?select=id&status=eq.done&${query}`);
    const req = https.request({
      hostname: url.hostname, path: url.pathname + url.search, method: "GET",
      headers: {
        apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`,
        Prefer: "count=exact", Range: "0-0", "Range-Unit": "items",
      },
    }, (res) => {
      res.on("data", () => {});
      res.on("end", () => {
        const m = /\/(\d+)$/.exec(String(res.headers["content-range"] || ""));
        resolve(res.statusCode < 300 && m ? parseInt(m[1], 10) : null);
      });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(5000, () => { req.destroy(); resolve(null); });
    req.end();
  });
}


// Dec 17, 2026: a subscriber's Hero Shot render must be paid for. Reads this user's Hero Shot debits (3-credit batches and 1-credit
// redrafts) from the last three hours and the Hero renders already completed since, and refuses a render nobody paid for.
// Returns null when allowed or when the lookups fail (the same fail-open stance as the optional limits above).
function sbGetJson(path, extraHeaders) {
  return new Promise((resolve) => {
    if (!SUPABASE_URL || !SERVICE_KEY) { resolve(null); return; }
    const url = new URL(`${SUPABASE_URL}/rest/v1/${path}`);
    const req = https.request({ hostname: url.hostname, path: url.pathname + url.search, method: "GET",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, ...(extraHeaders || {}) } }, (res) => {
      let d = ""; res.on("data", c => d += c);
      res.on("end", () => { try { resolve(res.statusCode < 300 ? JSON.parse(d) : null); } catch { resolve(null); } });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(5000, () => { req.destroy(); resolve(null); });
    req.end();
  });
}
// A subscriber's Hero render is authorised by the order the server holds for its composition: one job per style, one bounded recovery.
// Nothing is inferred from other activity. If authorisation cannot be read, the render pauses and nothing is charged.
async function heroAuthorize(userId, ho, style) {
  if (!ho || !ho.cropId || ![1, 2].includes(Number(ho.attempt)))
    return { statusCode: 402, code: "HERO_NOT_PAID", error: "Generate Hero Shots from the selector to pay for this composition first." };
  const r = await heroRpc("hero_authorize_job", { p_user: userId, p_crop: ho.cropId, p_style: style, p_attempt: Number(ho.attempt) });
  if (!r.ok) return { statusCode: 503, code: "HERO_AUTH_UNAVAILABLE", error: "Rendering is paused for a moment. Nothing was charged. Please try again." };
  if (r.data && r.data.ok) return null;
  const code = (r.data && r.data.code) || "HERO_NOT_PAID";
  return { statusCode: code === "HERO_NOT_PAID" ? 402 : 429, code, error: (r.data && r.data.error) || "This render is not authorised." };
}

async function triggerBackground(payload, siteUrl) {
  // Hero Shot has its own renderer so the staging header never reaches it.
  const body = Buffer.from(JSON.stringify(payload));
  console.log(`Triggering background: payload ${Math.round(body.length / 1024)}KB`);
  const url = new URL(payload.kind === "hero"
    ? `${siteUrl}/.netlify/functions/hero-openai-background`
    : `${siteUrl}/.netlify/functions/stage-openai-background`);
  const headers = {
    "Content-Type": "application/json",
    "Content-Length": body.length,
  };
  // Shared secret so the background function can tell this call came from here.
  headers["x-internal-key"] = require("./lib/internal-call-lib").internalKey(url);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: url.hostname,
      path: url.pathname,
      method: "POST",
      headers,
    }, (res) => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const responseBody = Buffer.concat(chunks).toString("utf8").slice(0, 500);
        console.log(`Background response: status=${res.statusCode} body=${responseBody}`);
        resolve(res.statusCode);
      });
    });
    req.on("error", (err) => {
      console.error(`Background trigger network error: ${err.message}`);
      reject(err);
    });
    req.write(body);
    req.end();
  });
}

const clip = (v, n) => (typeof v === "string" ? v.slice(0, n) : null);

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Content-Type": "application/json",
  };

  try {
    // NOTE: `quality` in the request body is deliberately ignored — see header comment.
    const { imageBase64, mimeType, stagingPrompt, ctx, dryRun } = JSON.parse(event.body);
    // Non-generative check of the input size this caller would get. Starts no job.
    if (dryRun) {
      const caller = await verifyJWT(event.headers?.authorization || event.headers?.Authorization);
      const dim = STAGING_KINDS.has(ctx && ctx.kind) ? LARGE_DIMS[0] : inputDimFor(caller && caller.id, ctx && ctx.kind, ctx);
      return { statusCode: 200, headers, body: JSON.stringify({ dryRun: true, inputDim: dim, admin: isPlatformAdmin(caller && caller.id) }) };
    }
    if (!imageBase64)   return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing imageBase64" }) };
    if (!stagingPrompt) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing stagingPrompt" }) };

    // ── Who is calling? ──────────────────────────────────────────────────────
    const authUser = await verifyJWT(event.headers?.authorization || event.headers?.Authorization);
    if (!authUser) {
      if (AUTH_MODE === "enforce") {
        return { statusCode: 401, headers, body: JSON.stringify({ error: "Please sign in again to continue staging.", code: "UNAUTHORIZED" }) };
      }
      console.warn("stage-openai: unauthenticated request (STAGE_AUTH_MODE=log — allowing, will be recorded as authed=false)");
    }
    const userId    = authUser ? authUser.id : null;
    const kind      = clip(ctx && ctx.kind, 40);
    const projectId = clip(ctx && ctx.projectId, 120);
    const imageKey  = clip(ctx && ctx.imageKey, 200);

    // ── Optional draft limits (off unless env vars are set; fail open) ───────
    if (userId && !EXEMPT_IDS.has(userId)) {
      if (LIMIT_PER_IMAGE > 0 && imageKey) {
        const n = await countUsage(`user_id=eq.${userId}&image_key=eq.${encodeURIComponent(imageKey)}`);
        if (n !== null && n >= LIMIT_PER_IMAGE) {
          console.warn(`stage-openai: per-image draft limit hit user=${userId} key=${imageKey} count=${n}`);
          return { statusCode: 429, headers, body: JSON.stringify({
            error: `Draft limit reached for this photo (${LIMIT_PER_IMAGE} drafts). Generate Final on your best version, or contact support to raise the limit.`,
            code: "DRAFT_LIMIT" }) };
        }
      }
      if (LIMIT_PER_MONTH > 0) {
        const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const n = await countUsage(`user_id=eq.${userId}&created_at=gte.${encodeURIComponent(since)}`);
        if (n !== null && n >= LIMIT_PER_MONTH) {
          console.warn(`stage-openai: monthly draft limit hit user=${userId} count=${n}`);
          return { statusCode: 429, headers, body: JSON.stringify({
            error: `Monthly draft limit reached (${LIMIT_PER_MONTH} drafts in 30 days). Generate Final on your best versions, or contact support to raise the limit.`,
            code: "DRAFT_LIMIT" }) };
        }
      }
    }

    // Subscribers' Hero Shot renders must belong to a paid order. Administrators and exempt users are not charged.
    const heroOrdered = !!(ctx && ctx.heroOrder);   // the subscriber flow (also used by an administrator who opens it): the render must belong to a paid order
    const heroPaid = kind === "hero" && userId && (!isPlatformAdmin(userId) || heroOrdered) && !EXEMPT_IDS.has(userId);
    if (heroPaid) {
      const askedStyle = ctx && HERO_STYLES.includes(ctx.heroStyle) ? ctx.heroStyle : "standard"; // the style actually rendered is the style authorised
      const denied = await heroAuthorize(userId, ctx && ctx.heroOrder, askedStyle);
      if (denied) return { statusCode: denied.statusCode, headers, body: JSON.stringify({ error: denied.error, code: denied.code }) };
    }

    // Always use Netlify subdomain for function-to-function calls —
    // custom domain redirects break background function 202 handshake
    const siteUrl = selfBase(event, process.env.NETLIFY_URL || "https://smart-stage-pro.netlify.app");
    console.log(`Using trigger URL base: ${siteUrl}`);

    const jobId = "oai-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);

    if (heroPaid) { // tie this render to its authorised job so the render function can report delivery to the order
      const ho = ctx.heroOrder, st = ctx && HERO_STYLES.includes(ctx.heroStyle) ? ctx.heroStyle : "standard";
      await heroRpc("hero_job_attach", { p_user: userId, p_crop: ho.cropId, p_style: st, p_attempt: Number(ho.attempt), p_job: jobId });
    }

    const staging = STAGING_KINDS.has(kind);
    // Administrator experiment (Dec 15, 2026, Sam's Hero Shot spec). For the platform admin only, a Hero Shot sends the
    // new Standard prompt, or Editorial Depth of Field, built here (lib/hero-style.js) with no AB 723 header and no
    // television line. Every other Hero Shot, and every other job, keeps the prompt the page sends, unchanged.
    const heroExperiment = kind === "hero" && !!userId; // Dec 17, 2026: the calibrated Hero Shot prompt and styles are for every signed-in subscriber
    const heroAdmin = kind === "hero" && isPlatformAdmin(userId);
    const heroStyleName = heroExperiment && ctx && ["editorial_dof", "fixture_macro"].includes(ctx.heroStyle) ? ctx.heroStyle : "standard";
    if (heroStyleName !== "standard") console.log("stage-openai: hero photographic style " + heroStyleName);
    const prompt = heroExperiment
      ? heroPromptFor(heroStyleName, ctx && ctx.heroFocal)
      : (staging && VACANT_KINDS.has(kind) ? `${withOptionalProps(stagingPrompt)}\n\n${WALL_CONTROLS_RULE}\n\n${TV_COVER_RULE}` : stagingPrompt);
    const payloadFor = (image) => ({
      jobId, imageBase64: image.base64, mimeType: image.mimeType, stagingPrompt: heroExperiment ? prompt : withTvRule(prompt, kind),
      quality: QUALITY,
      heroExperiment: heroExperiment || undefined,
      heroComplexity: (heroAdmin && ctx && ["low", "medium", "high"].includes(ctx.heroComplexity)) ? ctx.heroComplexity : undefined,
      userId, authed: !!userId, kind, projectId, imageKey,
    });

    let heroSubmitted = null; // the exact image handed to the Hero renderer (after resizing and compression), for ?heroDebug=1
    let triggerStatus;
    let heroSentDim = null;   // longest side actually handed to the Hero renderer, for the test record
    const heroDim = kind === "hero" ? inputDimFor(userId, kind, ctx) : DEFAULT_INPUT_DIM;
    const largeDims = staging ? HANDOFF_DIMS
      : heroDim === LARGE_DIMS[0] ? HANDOFF_DIMS
      : heroDim > DEFAULT_INPUT_DIM ? [heroDim] : [];
    if (largeDims.length) {
      let sentDim = Infinity;   // never resend a size that is not smaller than the one that failed
      for (const maxDim of largeDims) {
        try {
          const overhead = Buffer.byteLength(JSON.stringify(payloadFor({ base64: "", mimeType: "image/jpeg" })));
          const large = await prepareLargeImage(imageBase64, LARGE_MAX_BYTES - overhead, maxDim);
          if (!large || large.dim >= sentDim) continue;
          sentDim = large.dim;
          console.log(`Job ${jobId}: large input ${large.width}x${large.height} q${large.quality} (max ${large.dim})`);
          triggerStatus = await triggerBackground(payloadFor(large), siteUrl);
          console.log(`Job ${jobId}: ${large.dim}px trigger status = ${triggerStatus}`);
          if (triggerStatus === 202) {
            if (kind === "hero") { heroSentDim = Math.max(large.width, large.height); heroSubmitted = { base64: large.base64, width: large.width, height: large.height }; }
            break;
          }
        } catch (err) {
          console.warn(`Job ${jobId}: ${maxDim}px input failed (${err.message}) — stepping down`);
        }
      }
    }

    if (triggerStatus !== 202) {
      // Compress if large — protects against subscriber uploading 10MB photos
      const { base64: readyBase64, mimeType: readyMime } = await prepareImage(imageBase64, mimeType);
      if (kind === "hero") {
        const m = await sharp(Buffer.from(readyBase64, "base64")).metadata().catch(() => ({}));
        heroSentDim = Math.max(m.width || 0, m.height || 0) || null;
        heroSubmitted = { base64: readyBase64, width: m.width || null, height: m.height || null };
      }

      // Retry up to 3 times — Netlify background functions intermittently return 500
      for (let attempt = 1; attempt <= 3; attempt++) {
        triggerStatus = await triggerBackground(payloadFor({ base64: readyBase64, mimeType: readyMime }), siteUrl);

        console.log(`Job ${jobId}: attempt ${attempt} background trigger status = ${triggerStatus}`);

        if (triggerStatus === 202) break;
        if (attempt < 3) {
          console.log(`Job ${jobId}: retrying in 2 seconds...`);
          await new Promise(r => setTimeout(r, 2000));
        }
      }
    }

    if (triggerStatus !== 202) {
      console.error(`Job ${jobId}: background trigger FAILED after 3 attempts, last status ${triggerStatus}`);
      return { statusCode: 500, headers, body: JSON.stringify({ error: `Background function trigger failed after 3 attempts: ${triggerStatus}` }) };
    }

    // Administrator Hero Shots have no order, so what was actually rendered is recorded here for the final's metadata. Record only:
    // the prompt, the image and the render are untouched, and a failure changes nothing.
    if (heroAdmin) {
      try {
        await heroRpc("hero_render_record", { p_user: userId, p_job: jobId, p_style: heroStyleName,
          p_ref: "admin:" + require("crypto").createHash("sha256").update(imageBase64).digest("hex"),
          p_project: projectId || null, p_feature: clip(ctx && ctx.heroFeature, 200) || null, p_room: clip(ctx && ctx.heroRoom, 200) || null });
      } catch (e) { console.warn("hero render not recorded:", e.message); }
      // The same source and composition record a subscriber's order carries, kept with this render job.
      try { if (ctx && ctx.heroCompliance) await require("./lib/hero-lineage").recordRender(userId, jobId, ctx.heroCompliance); }
      catch (e) { console.warn("hero composition not recorded:", e.message); }
    }

    const out = heroSentDim ? { jobId, inputDim: heroSentDim } : { jobId };
    // ?heroDebug=1, admin only: return the image actually submitted, so the test view shows what the model received.
    if (heroAdmin && ctx && ctx.heroDebug && heroSubmitted) out.submitted = heroSubmitted;
    // Administrator only: the exact text sent to the renderer (no header is added to an experiment prompt), for the evaluation record.
    if (heroAdmin) out.heroPrompt = prompt;
    return { statusCode: 200, headers, body: JSON.stringify(out) };

  } catch (err) {
    console.error("stage-openai error:", err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};

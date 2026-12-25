// agent-marketing-render.js — Netlify Function. Starts and tracks an Agent Marketing Reel render (Oct 26, 2026).
//   POST { projectId, formats?, advertisingConfirmed:true }  -> { jobId }                    starts asset preparation (background) then the render
//   POST { jobId, retry:true }                                -> { jobId }                    retries a stopped job; paid work already done is reused
//   GET  ?projectId=... -> the project's most recent render in the same shape (plus jobId), or { status: "none" }
//   GET  ?jobId=...  -> { status, step, error?, formats, usage?, videos?: { "9x16": url, "16x9": url }, checks?, warnings? }
// The durable record is the agent_marketing_jobs row. Railway keeps only a status cache; if it forgot the job, the row says what is left to do.
// Charges: see lib/agent-marketing-charge-lib.js. Taken when a Reel is started, returned if that render fails.
//   GET  ?quote=1&projectId=...&formats=9x16,16x9&lipSync=1 -> { total }   what Make my Reel would cost now
const https = require("https");
const { selfBase } = require("./lib/self-dispatch-lib");   // Nov 5, 2026: background jobs stay on the deploy that received the request
const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { supabase } = require("./lib/marketing-profile-lib");
const am = require("./lib/agent-marketing-lib");
const charges = require("./lib/agent-marketing-charge-lib");
const sceneCard = require("./lib/agent-marketing-scene-card-lib");
const { requireUser } = require("./lib/reel-auth-lib");

const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
const finals = require("./lib/agent-marketing-finals-lib");   // Dec 24, 2026: completed Reels are kept in a permanent private area
const DRAFT_PREFIX = "smart-stage-reel-drafts/";
const s3 = new S3Client({ region: process.env.S3_REGION, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY } });
const chargeRefused = (c) => c.status === 402
  ? reply(402, { error: c.code === "NO_SUB" ? "An active plan is needed to make this Reel." : `This Reel needs ${c.required} Images and you have ${c.balance}. Add Images and try again.`, code: "insufficient_credits", required: c.required })
  : reply(502, { error: "Could not process the charge. Please try again." });
// A failed render returns its charge; a finished one keeps it. Never stops the status check.
async function settle(job, userId) {
  try {
    if (job.status === "error") await charges.refund(userId, job.id);
    else if (job.status === "done") await charges.delivered(job.id);
  } catch (e) { console.error("agent-marketing settle failed:", e.message); }
}
async function presignDraft(key, secs, download) {
  if (!key || !(String(key).startsWith(DRAFT_PREFIX) || finals.isFinal(key))) return null;
  try { return await getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key, ...(download ? { ResponseContentDisposition: "attachment" } : {}) }), { expiresIn: secs }); } catch (e) { console.error("agent-marketing presign failed:", e.message); return null; }
}
function railwayGet(pathname) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${process.env.RAILWAY_RENDER_URL}${pathname}`);
    const req = https.request({ hostname: url.hostname, path: url.pathname, method: "GET", headers: { "x-railway-secret": process.env.RAILWAY_SECRET } }, (res) => {
      let d = ""; res.setEncoding("utf8"); res.on("data", (c) => (d += c)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch { /* */ } resolve({ status: res.statusCode, json: j }); });
    });
    req.setTimeout(15000, () => req.destroy(new Error("Railway request timed out")));
    req.on("error", reject); req.end();
  });
}
async function patchJob(id, fields) { await supabase("PATCH", "agent_marketing_jobs", { ...fields, updated_at: new Date().toISOString() }, `?id=eq.${encodeURIComponent(id)}`); }
// Development deploys (behind team login) cannot call their own functions: there the page starts the preparation job with the subscriber's
// own login token (same pattern as research, script mode and images). Returns true when the page must start it.
async function dispatchPrepare(jobId, retry, event, rerender) {
  if (require("./lib/self-dispatch-lib").pageDispatch(event)) return true;
  const siteUrl = selfBase(event, (process.env.SITE_URL || process.env.URL || "https://smartstagepro.com").replace(/\/+$/, ""));
  await fetch(`${siteUrl}/.netlify/functions/agent-marketing-prepare-background`, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "x-internal-key": require("./lib/internal-call-lib").internalKey(`${siteUrl}/.netlify/functions/agent-marketing-prepare-background`) }, body: JSON.stringify({ jobId, retry: !!retry, ...(rerender ? { rerender: true } : {}) }) });
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: { ...headers, "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" }, body: "" };
  if (!process.env.RAILWAY_RENDER_URL || !process.env.RAILWAY_SECRET || !process.env.INTERNAL_API_KEY) return reply(500, { error: "Reel rendering is not configured" });
  const auth = await requireUser(event);
  if (auth.error) return reply(auth.error.status, auth.error.body);
  const userId = auth.user.id;
  if (!am.isEnabledFor(userId)) return reply(404, { error: "Not found" });

  const loadJob = async (jobId) => {
    if (!/^[\w-]{6,80}$/.test(String(jobId || ""))) return { err: reply(400, { error: "Missing or invalid jobId" }) };
    const r = await supabase("GET", "agent_marketing_jobs", null, `?id=eq.${encodeURIComponent(jobId)}&select=*&limit=1`);
    const job = Array.isArray(r.data) ? r.data[0] : null;
    if (!job) return { err: reply(404, { error: "Render not found" }) };
    if (job.user_id !== userId) return { err: reply(403, { error: "This render belongs to another account" }) };
    return { job };
  };

  if (event.httpMethod === "GET") {
    const qs = event.queryStringParameters || {};
    let job, err;
    if (qs.quote) {
      if (!am.UUID_RE.test(String(qs.projectId || ""))) return reply(400, { error: "Missing or invalid projectId" });
      const own = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${qs.projectId}&user_id=eq.${userId}&select=formats,voice&limit=1`);
      const proj = Array.isArray(own.data) ? own.data[0] : null;
      if (!proj) return reply(404, { error: "Project not found" });
      const chosen = String(qs.formats || "").split(",").filter((f) => (proj.formats || []).includes(f));
      try { return reply(200, { total: (await charges.quote(qs.projectId, charges.itemsFor({ formats: await charges.formatsFor(qs.projectId, chosen), voice: proj.voice, lipSync: qs.lipSync === "1" }))).total }); }
      catch (e) { console.error("agent-marketing quote failed:", e.message); return reply(500, { error: "Could not work out the price" }); }
    }
    if (qs.projectId && !qs.jobId) {
      // The page asks for a project's latest render when it opens, so a finished or running Reel is still there on return.
      if (!am.UUID_RE.test(String(qs.projectId))) return reply(400, { error: "Missing or invalid projectId" });
      const lr = await supabase("GET", "agent_marketing_jobs", null, `?project_id=eq.${qs.projectId}&user_id=eq.${userId}&select=*&order=created_at.desc&limit=1`);
      job = Array.isArray(lr.data) ? lr.data[0] : null;
      if (!job) return reply(200, { status: "none" });
    } else ({ job, err } = await loadJob(qs.jobId));
    if (err) return err;
    try {
      if (job.status === "rendering") {
        const r = await railwayGet(`/agent-marketing-status/${encodeURIComponent(job.id)}`);
        if (r.status === 404) { await patchJob(job.id, { status: "error", error: "The renderer restarted during this render. Retry to render again without paying for images or narration twice.", step: "Stopped" }); job.status = "error"; job.error = "The renderer restarted during this render. Retry to render again without paying for images or narration twice."; }
        else if (r.json && r.json.status === "error") { await patchJob(job.id, { status: "error", error: r.json.error || "Render failed", step: "Stopped" }); job.status = "error"; job.error = r.json.error || "Render failed"; }
        else if (r.json && r.json.status === "done") { const result = { keys: r.json.result.keys || {}, checks: r.json.result.checks || {}, warnings: r.json.result.warnings || [], durationSec: r.json.result.durationSec }; await patchJob(job.id, { status: "done", result, step: "Done" }); job.status = "done"; job.result = result; }
        else if (r.json) job.step = r.json.step || job.step;
      }
      await settle(job, userId);
      // Kept on the first look at a finished Reel; later looks find it recorded and copy nothing. The scheduled job covers closed pages.
      if (job.status === "done" && job.result && !job.result.preservedAt) {
        try { await finals.preserve(job, { store: finals.s3Store(), db: supabase }); } catch (e) { console.error("agent-marketing preserve (status) failed:", e.message); }
      }
      const out = { jobId: job.id, status: job.status, step: job.step, error: job.error || null, formats: job.formats, usage: job.usage || {}, validation: job.validation ? { ok: job.validation.ok, warnings: job.validation.warnings } : null };
      if (job.status === "done" && job.result) {
        out.videos = {}; for (const [f, k] of Object.entries(finals.keysFor(job))) out.videos[f] = await presignDraft(k, 3600, !!(event.queryStringParameters || {}).download);
        out.checks = job.result.checks; out.warnings = job.result.warnings; out.durationSec = job.result.durationSec;
      }
      return reply(200, out);
    } catch (e) { console.error("agent-marketing-render status error:", e.message); return reply(200, { status: job.status, step: job.step || "Working" }); }
  }

  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  let b; try { b = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid JSON" }); }

  if (b.retry) {
    const { job, err } = await loadJob(b.jobId);
    if (err) return err;
    // Development deploys: a job whose page-started preparation never began stays "queued"; it can be started again from the page.
    const pageQueued = job.status === "queued" && require("./lib/self-dispatch-lib").pageDispatch(event);
    const rerun = b.rerender === true && job.status === "done"; // re-render a finished Reel from its saved images, narration and lip sync clips (nothing paid is made again)
    if (job.status !== "error" && !pageQueued && !rerun) return reply(409, { error: "Only a stopped render can be retried." });
    if (!rerun) { // a re-render of a finished Reel is free; a retry takes back what the failure returned
      let paid;
      try { paid = await charges.recharge(userId, job.id); } catch (e) { console.error("agent-marketing recharge failed:", e.message); paid = { ok: false, status: 502 }; }
      if (!paid.ok) return chargeRefused(paid);
    }
    else await settle(job, userId); // the finished Reel stays paid even if this re-render fails
    let page = false;
    try { page = await dispatchPrepare(job.id, true, event, rerun); } catch (e) { console.error("agent-marketing retry dispatch failed:", e.message); if (!rerun) { await patchJob(job.id, { status: "error", error: "Could not restart the render", step: "Stopped" }); await settle({ id: job.id, status: "error" }, userId); } return reply(502, { error: "Could not restart the render" }); }
    return reply(200, { jobId: job.id, ...(page ? { dispatch: true } : {}) });
  }

  if (!am.UUID_RE.test(String(b.projectId || ""))) return reply(400, { error: "Missing projectId" });
  const pr = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${b.projectId}&user_id=eq.${userId}&select=id,template,formats,music,narrative_approved_at,voice,status,narrative_approved,intake&limit=1`);
  const project = Array.isArray(pr.data) ? pr.data[0] : null;
  if (!project) return reply(404, { error: "Project not found" });
  // The confirmation keeps one field for every template; only its wording follows the Reel (a professional introduction or education Reel states no market statistics).
  if (b.advertisingConfirmed !== true) return reply(400, { error: require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template) ? "Please confirm that the statements in this Reel are accurate and that you approve it for publication." : "Please confirm that the market statistics and claims in this Reel are accurate and comply with applicable advertising requirements." });
  if (!project.narrative_approved_at) return reply(400, { error: "Approve the narration first." });
  // Nov 28, 2026 (Sam): a script edited after approval must be approved again, and a series reel renders only a storyboard that was planned for its approved words.
  if (["draft", "narrative_ready"].includes(project.status)) return reply(409, { error: "You changed this script after approving it. Approve it again and review the storyboard before rendering.", code: "reapprove" });
  if (require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template) && (am.storyboardNeeded(project.narrative_approved) || require("./lib/agent-marketing-review-overlays-lib").needed(project.template, project.narrative_approved, project.intake))) return reply(409, { error: "The scenes for this script haven't been reviewed yet. Open the storyboard, review the scenes, then render.", code: "storyboard_review" });
  let formats = Array.isArray(b.formats) && b.formats.length ? b.formats : project.formats;
  formats = am.FORMATS.filter((f) => formats.includes(f) && (project.formats || []).includes(f));
  if (!formats.length) return reply(400, { error: "Choose 9:16, 16:9 or both." });
  // one live job per project at a time
  const live = await supabase("GET", "agent_marketing_jobs", null, `?project_id=eq.${project.id}&status=in.(queued,preparing,ready,rendering)&select=id&limit=1`);
  if (Array.isArray(live.data) && live.data[0]) return reply(409, { error: "A render for this project is already running.", jobId: live.data[0].id });
  // Nov 29, 2026 (Sam): "My scene image" animates the subscriber's own approved Image of you, so it needs lip sync on and an approved Image of you in every chosen format.
  const sceneRoles = Object.entries(sceneCard.cleanCards(b.cards)).filter(([, v]) => v === "scene").map(([k]) => k);
  if (sceneRoles.length) {
    if (b.lipSync !== true) return reply(400, { error: "My scene image is animated with lip sync. Turn lip sync on, or choose another picture for that card." });
    const full = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${project.id}&user_id=eq.${userId}&select=narrative&limit=1`);
    const arows = await supabase("GET", "agent_marketing_assets", null, `?project_id=eq.${project.id}&user_id=eq.${userId}&source=eq.gpt_image_2&select=scene_index,status,asset_key,generation&order=created_at.asc&limit=200`);
    const narr = (Array.isArray(full.data) && full.data[0] && full.data[0].narrative) || {};
    for (const role of sceneRoles) { const e = sceneCard.eligible({ narrative: narr, assets: Array.isArray(arows.data) ? arows.data : [], role, formats }); if (!e.ok) return reply(409, { error: e.reason }); }
  }
  const jobId = `amj-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let paid;
  try { paid = await charges.charge(userId, project.id, jobId, charges.itemsFor({ formats: await charges.formatsFor(project.id, formats), voice: project.voice, lipSync: b.lipSync === true })); }
  catch (e) { console.error("agent-marketing charge failed:", e.message); await settle({ id: jobId, status: "error" }, userId); return reply(502, { error: "Could not process the charge. Please try again." }); }
  if (!paid.ok) return chargeRefused(paid);
  const ins = await supabase("POST", "agent_marketing_jobs", { id: jobId, project_id: project.id, user_id: userId, formats, status: "queued", step: "Queued", ...(() => {
    // Nov 29, 2026 (Sam): per card, the headshot circle (default) or the seated-at-desk picture. Anything else is ignored.
    const cards = sceneCard.cleanCards(b.cards);
    const assets = { ...(b.recompose === true ? { recompose: true } : {}), ...(b.lipSync === true ? { lipsync: { requested: true } } : {}), ...(Object.keys(cards).length ? { cards } : {}) };
    const opening = require("./lib/agent-marketing-director-lib").cleanOpening(b.opening);
    if (Object.keys(opening).length) assets.opening = opening;
    return Object.keys(assets).length ? { assets } : {};
  })() });
  if (ins.status >= 300) { console.error("agent_marketing_jobs insert failed:", ins.status, JSON.stringify(ins.data).slice(0, 200)); await settle({ id: jobId, status: "error" }, userId); return reply(500, { error: "Could not start the render" }); }
  let page = false;
  try { page = await dispatchPrepare(jobId, false, event); } catch (e) { console.error("agent-marketing dispatch failed:", e.message); await patchJob(jobId, { status: "error", error: "Could not start preparation", step: "Stopped" }); await settle({ id: jobId, status: "error" }, userId); return reply(502, { error: "Could not start the render" }); }
  return reply(200, { jobId, formats, charged: paid.images, ...(page ? { dispatch: true } : {}) });
};

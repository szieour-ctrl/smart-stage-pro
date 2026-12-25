// agent-marketing-recovery-lib.js — returns the Images for a failed Reel render with no page open (Dec 25, 2026).
// Run by the scheduled agent-marketing-preserve job. It starts from the unsettled charges, so every paid render is looked at.
"use strict";
const { supabase } = require("./marketing-profile-lib");
const charges = require("./agent-marketing-charge-lib");

const MINUTE = 60000;
const PREPARE_LIMIT = 20 * MINUTE;   // preparation is a background function that cannot run longer than 15 minutes
const RENDER_LIMIT = 180 * MINUTE;   // a render the renderer has not been able to report on for this long is treated as failed
const NO_JOB_WAIT = 10 * MINUTE;     // a charge is written just before its job
const RESTARTED = "The renderer restarted during this render. Retry to render again without paying for images or narration twice.";
const STOPPED = "This render stopped before it finished. Retry to render again without paying for images or narration twice.";

async function recover({ db = supabase, status, money = charges, now = Date.now() } = {}) {
  const out = { returned: 0, failed: 0 };
  const open = await db("GET", "agent_marketing_charges", null, `?state=eq.charged&job_id=not.is.null&select=job_id,user_id,updated_at&order=updated_at.asc&limit=500`);
  if (open.status >= 300) throw new Error(`could not list open charges (${open.status})`);
  const jobs = new Map((Array.isArray(open.data) ? open.data : []).map((r) => [r.job_id, r]));
  for (const [id, row] of jobs) {
    try {
      const q = await db("GET", "agent_marketing_jobs", null, `?id=eq.${encodeURIComponent(id)}&select=id,status,updated_at&limit=1`);
      if (q.status >= 300 || !Array.isArray(q.data)) continue;   // unknown is not failed
      const job = q.data[0];
      const age = now - Date.parse((job || row).updated_at);
      if (!job) { if (age > NO_JOB_WAIT) out.returned += await money.refund(row.user_id, id); continue; }
      let state = job.status, why = null;
      if (["queued", "preparing", "ready"].includes(state) && age > PREPARE_LIMIT) why = STOPPED;
      if (state === "rendering" && age > 2 * MINUTE) {
        const s = await status(id);
        if (s && s.status === "error") why = s.error || "Render failed";
        else if (s && s.notFound) why = RESTARTED;
        else if (!s && age > RENDER_LIMIT) why = STOPPED;   // no answer at all from the renderer
      }
      if (why) {
        // Only if the job has not moved since it was read.
        const p = await db("PATCH", "agent_marketing_jobs", { status: "error", error: String(why).slice(0, 900), step: "Stopped", updated_at: new Date(now).toISOString() }, `?id=eq.${encodeURIComponent(id)}&status=eq.${state}&updated_at=eq.${encodeURIComponent(job.updated_at)}`);
        if (p.status >= 300 || !Array.isArray(p.data) || !p.data.length) continue;
        state = "error"; out.failed++;
      }
      if (state === "error") out.returned += await money.refund(row.user_id, id);
      else if (state === "done") await money.delivered(id);
    } catch (e) { console.error(`agent-marketing recovery ${id}:`, e.message); }
  }
  return out;
}

module.exports = { recover, PREPARE_LIMIT, RENDER_LIMIT };

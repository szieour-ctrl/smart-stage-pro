// agent-marketing-preserve.js — scheduled: keeps a permanent copy of every completed Agent Marketing Reel, including one
// whose page was closed before it finished. It also preserves earlier completed Reels whose files still exist. It never
// renders, takes or returns a charge, or deletes anything. A Reel it records as finished has its charge marked delivered.
"use strict";
const https = require("https");
const { supabase } = require("./lib/marketing-profile-lib");
const finals = require("./lib/agent-marketing-finals-lib");

const BATCH = 8;

function railwayStatus(id) {
  return new Promise((resolve) => {
    try {
      const url = new URL(`${process.env.RAILWAY_RENDER_URL}/agent-marketing-status/${encodeURIComponent(id)}`);
      const req = https.request({ hostname: url.hostname, path: url.pathname, method: "GET", headers: { "x-railway-secret": process.env.RAILWAY_SECRET } }, (res) => {
        let d = ""; res.setEncoding("utf8"); res.on("data", (c) => (d += c)); res.on("end", () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
      });
      req.setTimeout(8000, () => req.destroy(new Error("timeout")));
      req.on("error", () => resolve(null)); req.end();
    } catch { resolve(null); }
  });
}

async function run({ db = supabase, store = finals.s3Store(), status = railwayStatus, now = Date.now(), delivered = (id) => require("./lib/agent-marketing-charge-lib").delivered(id) } = {}) {
  const out = { finished: 0, checked: 0, copied: 0, missing: 0 };
  // 1. A render nobody was watching: record it as finished when the renderer says so. Errors are left to the page.
  const stale = new Date(now - 2 * 60000).toISOString();
  const r = await db("GET", "agent_marketing_jobs", null, `?status=eq.rendering&updated_at=lt.${stale}&select=id&order=updated_at.desc&limit=${BATCH}`);
  for (const j of (Array.isArray(r.data) ? r.data : [])) {
    const s = await status(j.id);
    if (!s || s.status !== "done" || !s.result) continue;
    const result = { keys: s.result.keys || {}, checks: s.result.checks || {}, warnings: s.result.warnings || [], durationSec: s.result.durationSec };
    await db("PATCH", "agent_marketing_jobs", { status: "done", result, step: "Done", updated_at: new Date(now).toISOString() }, `?id=eq.${encodeURIComponent(j.id)}&status=eq.rendering`);
    try { await delivered(j.id); } catch (e) { console.error("agent-marketing preserve: could not mark charges delivered:", e.message); }
    out.finished++;
  }
  // 2. Finished Reels without a permanent copy yet, newest first.
  const q = await db("GET", "agent_marketing_jobs", null, `?status=eq.done&result->>preservedAt=is.null&select=id,project_id,status,result,updated_at&order=updated_at.desc&limit=${BATCH}`);
  if (q.status >= 300) throw new Error("could not list finished renders");
  for (const job of (Array.isArray(q.data) ? q.data : [])) {
    const x = await finals.preserve(job, { store, db });
    out.checked++; out.copied += x.copied; out.missing += x.missing;
  }
  return out;
}

exports.run = run;
exports.handler = async () => {
  try {
    const out = await run();
    if (out.finished || out.checked) console.log("agent-marketing preserve:", JSON.stringify(out));
    return { statusCode: 200, body: JSON.stringify(out) };
  } catch (e) { console.warn("agent-marketing preserve:", e.message); return { statusCode: 200, body: "{}" }; }
};

// agent-marketing-charge-lib.js — Image charges for Agent Marketing Reels (Sam, Dec 24, 2026).
//   Reel 3; second format 1 (when formats are confirmed); narration 3 in an SSP voice, 1 in the subscriber's own
//   ElevenLabs voice; Avatar (lip sync) 5. The second format is returned if it fails to render and taken again by the
//   render or retry that makes it; the rest is charged at Make my Reel and returned if that render fails. Each project is charged once per item: retries and re-renders are free.
const { supabase } = require("./marketing-profile-lib");

const PRICES = { reel: 3, second_format: 1, narration: 1, narration_ssp: 2, avatar: 5 }; // SSP voice narration = 1 + 2
const TABLE = "agent_marketing_charges";

function itemsFor({ formats, voice, lipSync }) {
  const items = ["reel"];
  if ((formats || []).length > 1) items.push("second_format");
  items.push("narration");
  if (voice !== "custom") items.push("narration_ssp");
  if (lipSync) items.push("avatar");
  return items;
}
const sum = (rows) => rows.reduce((n, r) => n + r.images, 0);
async function rowsFor(filter) {
  const r = await supabase("GET", TABLE, null, `?${filter}&select=*`);
  if (r.status >= 300) throw new Error(`charge lookup failed (${r.status})`);
  return Array.isArray(r.data) ? r.data : [];
}
async function rpc(name, args) {
  const r = await supabase("POST", `rpc/${name}`, args);
  if (r.status >= 300) throw new Error(`${name} failed (${r.status})`);
  return r.data;
}

// What these items would cost this project now (already charged items cost nothing).
async function quote(projectId, items) {
  const paid = new Set((await rowsFor(`project_id=eq.${projectId}`)).filter((r) => r.state !== "returned").map((r) => r.item));
  const due = items.filter((i) => !paid.has(i)).map((item) => ({ item, images: PRICES[item] }));
  return { due, total: sum(due) };
}

// Who may spend, and the balance of an account with no ledger row yet: the same rules debit-credit applies.
async function spender(userId) {
  const r = await supabase("GET", "users", null, `?id=eq.${userId}&select=role,subscription_status,created_at,package_access_expires_at&limit=1`);
  if (r.status >= 300) throw new Error(`account lookup failed (${r.status})`);
  const user = Array.isArray(r.data) && r.data[0];
  const { spendAccess, openingBalance } = require("../debit-credit");
  return { ok: !!user && spendAccess(user).ok, opening: openingBalance(user) };
}
const refused = (d) => ({ ok: false, status: 402, code: d.code, required: d.required, balance: d.balance });

// The database takes the Images and records what they paid for in one step, so one never exists without the other.
async function charge(userId, projectId, jobId, items) {
  const who = await spender(userId);
  if (!who.ok && (await quote(projectId, items)).total) return { ok: false, status: 402, code: "NO_SUB" };
  const d = await rpc("am_charge", { p_user: userId, p_project: projectId, p_job: jobId, p_items: items.map((item) => ({ item, images: PRICES[item] })), p_opening: who.opening });
  return d.ok ? { ok: true, images: d.images } : refused(d);
}

// Retry of a failed render: take back exactly what was returned for it.
async function recharge(userId, jobId) {
  const who = await spender(userId);
  const due = await rowsFor(`job_id=eq.${encodeURIComponent(jobId)}&user_id=eq.${userId}&state=eq.returned`);
  if (!who.ok && due.length) return { ok: false, status: 402, code: "NO_SUB" };
  const d = await rpc("am_recharge", { p_user: userId, p_job: jobId, p_opening: who.opening });
  return d.ok ? { ok: true, images: d.images } : refused(d);
}

// The render failed: return what was charged for it. The database refuses for a running or finished render.
const refund = (userId, jobId) => rpc("am_refund", { p_user: userId, p_job: jobId });

// The Reel was made: its charges are settled (a failed re-render keeps them). A second format that was not produced is returned.
const delivered = (jobId) => rpc("am_delivered", { p_job: jobId });

// The formats a render counts for pricing: its own, plus any this project already received. A second, different format
// costs 1 Image whether both are rendered together or one after the other.
async function formatsFor(projectId, chosen) {
  const r = await supabase("GET", "agent_marketing_jobs", null, `?project_id=eq.${projectId}&status=eq.done&select=result`);
  if (r.status >= 300) throw new Error(`render lookup failed (${r.status})`);
  const made = (Array.isArray(r.data) ? r.data : []).flatMap((j) => Object.keys((j.result && j.result.keys) || {}));
  return [...new Set([...(chosen || []), ...made])];
}

module.exports = { PRICES, itemsFor, formatsFor, quote, charge, recharge, refund, delivered };

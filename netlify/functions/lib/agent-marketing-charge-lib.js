// agent-marketing-charge-lib.js — Image charges for Agent Marketing Reels (Sam, Dec 24, 2026).
//   Reel 3; second format 1 (when formats are confirmed); narration 3 in an SSP voice, 1 in the subscriber's own
//   ElevenLabs voice; Avatar (lip sync) 5. Everything but the second format is charged at Make my Reel and returned
//   if that render fails. Each project is charged once per item: retries and re-renders are free.
const { supabase } = require("./marketing-profile-lib");
const quota = require("./reel-quota-lib");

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
const stamp = (fields) => ({ ...fields, updated_at: new Date().toISOString() });
async function rowsFor(filter) {
  const r = await supabase("GET", TABLE, null, `?${filter}&select=*`);
  if (r.status >= 300) throw new Error(`charge lookup failed (${r.status})`);
  return Array.isArray(r.data) ? r.data : [];
}
// Flips rows from one state to another; only the rows this call actually changed come back, so two callers never both act.
async function flip(filter, from, fields) {
  const r = await supabase("PATCH", TABLE, stamp(fields), `?${filter}&state=eq.${from}`);
  if (r.status >= 300) throw new Error(`charge update failed (${r.status})`);
  return Array.isArray(r.data) ? r.data : [];
}
const one = (row) => `project_id=eq.${row.project_id}&item=eq.${row.item}`;

// What these items would cost this project now (already charged items cost nothing).
async function quote(projectId, items) {
  const paid = new Set((await rowsFor(`project_id=eq.${projectId}`)).filter((r) => r.state !== "returned").map((r) => r.item));
  const due = items.filter((i) => !paid.has(i)).map((item) => ({ item, images: PRICES[item] }));
  return { due, total: sum(due) };
}

// Reserve the rows, then take one debit for all of them. Nothing is kept if the debit fails.
async function debit(userId, reserved) {
  if (!reserved.length) return { ok: true, images: 0 };
  const total = sum(reserved);
  let d;
  try { d = await quota.callDebitCredit(userId, total, "agent_marketing_reel"); }
  catch (e) { d = { status: 500, data: { error: e.message } }; }
  if (d.status === 200) return { ok: true, images: total };
  for (const row of reserved) await flip(one(row), "charged", { state: "returned" });
  return { ok: false, status: d.status === 402 ? 402 : 502, required: total, balance: d.data && d.data.balance, code: d.data && d.data.code };
}

async function charge(userId, projectId, jobId, items) {
  const reserved = [];
  for (const item of items) {
    const row = { project_id: projectId, item, user_id: userId, job_id: item === "second_format" ? null : jobId, images: PRICES[item], state: "charged" };
    const ins = await supabase("POST", TABLE, row);
    if (ins.status < 300) { reserved.push(row); continue; }
    if (ins.status !== 409) throw new Error(`charge insert failed (${ins.status})`);
    const again = await flip(one(row), "returned", { state: "charged", job_id: row.job_id, images: row.images, user_id: userId });
    if (again.length) { reserved.push(again[0]); continue; }
    // Already paid and not yet settled: if that render finished it stays paid; otherwise the payment moves to this one,
    // so a failure still returns it.
    if (item !== "second_format") await carry(row, jobId);
  }
  return debit(userId, reserved);
}

async function carry(row, jobId) {
  const held = (await rowsFor(`project_id=eq.${row.project_id}&item=eq.${row.item}`))[0];
  if (!held || held.state !== "charged") return;
  const j = await supabase("GET", "agent_marketing_jobs", null, `?id=eq.${encodeURIComponent(held.job_id)}&select=status&limit=1`);
  const done = Array.isArray(j.data) && j.data[0] && j.data[0].status === "done";
  await flip(one(row), "charged", done ? { state: "delivered" } : { job_id: jobId });
}

// Retry of a failed render: take back exactly what was returned for it.
async function recharge(userId, jobId) {
  return debit(userId, await flip(`job_id=eq.${encodeURIComponent(jobId)}&user_id=eq.${userId}`, "returned", { state: "charged" }));
}

// The render failed: return what was charged for it. Safe to call any number of times.
async function refund(userId, jobId) {
  const rows = await flip(`job_id=eq.${encodeURIComponent(jobId)}&user_id=eq.${userId}`, "charged", { state: "returned" });
  if (!rows.length) return 0;
  const total = sum(rows);
  let d;
  try { d = await quota.callDebitCredit(userId, total, "agent_marketing_reel_refund", true); }
  catch (e) { d = { status: 500, data: { error: e.message } }; }
  if (d.status !== 200) {
    console.error(`[agent-marketing-charge] refund of ${total} Images for ${jobId} failed (${d.status}); it will be tried again.`);
    for (const row of rows) await flip(one(row), "returned", { state: "charged" });
    return 0;
  }
  return total;
}

// The Reel was made: its charges can no longer be returned (a failed re-render keeps them).
const delivered = (jobId) => flip(`job_id=eq.${encodeURIComponent(jobId)}`, "charged", { state: "delivered" });

module.exports = { PRICES, itemsFor, quote, charge, recharge, refund, delivered };

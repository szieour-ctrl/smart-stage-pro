// hero-reconcile.js — scheduled every 5 minutes (netlify.toml). Settles Hero Shot money without the subscriber reopening the app:
//   • a reservation that nobody settled (tab closed, device off) is charged at 2 distinct delivered styles, otherwise its credit is restored;
//   • a final that the upscale function never reported as delivered is refunded;
//   • drafts past their retention (7 days + 1 day grace) are deleted from private storage. Purchased finals are never touched.
// Every decision is made by the same Postgres functions an interactive settle uses, so the two paths cannot disagree.
"use strict";
const { rpc } = require("./lib/hero-orders-db");
const store = require("./lib/hero-store");
const { HERO_MIN_DRAFTS_TO_CHARGE, HERO_JOB_DEADLINE_SECONDS, HERO_ABANDON_SECONDS, HERO_FINAL_DEADLINE_SECONDS } = require("./lib/hero-credit-rules");

async function reconcile() {
  const out = { charged: 0, released: 0, pending: 0, finalsRefunded: 0, purged: 0, ok: true };
  const r = await rpc("hero_reconcile", { p_min: HERO_MIN_DRAFTS_TO_CHARGE, p_job_deadline: HERO_JOB_DEADLINE_SECONDS, p_abandon: HERO_ABANDON_SECONDS, p_final_deadline: HERO_FINAL_DEADLINE_SECONDS });
  if (!r.ok) return { ...out, ok: false, error: "reconcile unavailable" };
  Object.assign(out, r.data);
  const ex = await rpc("hero_expired_drafts", { p_limit: 50 });
  if (ex.ok && Array.isArray(ex.data) && ex.data.length) {
    const done = [];
    for (const c of ex.data) {
      try { await store.del(c.keys || []); done.push(c.cropId); } catch (e) { console.warn("hero-reconcile: could not delete", c.cropId, e.message); }
    }
    if (done.length) { const m = await rpc("hero_mark_purged", { p_crops: done }); if (m.ok) out.purged = done.length; }
  }
  console.log("hero-reconcile", JSON.stringify(out));
  return out;
}

exports.reconcile = reconcile;
exports.handler = async (event) => {
  // Scheduled by Netlify. The sweep only ever applies the settle rules to reservations nobody finished, so a stray call changes nothing a
  // scheduled run would not; an internal key is accepted for manual runs.
  const h = (event && event.headers) || {};
  const ua = String(h["user-agent"] || h["User-Agent"] || "");
  const key = h["x-internal-key"] || h["X-Internal-Key"];
  if (!/Netlify Clockwork/i.test(ua) && !(process.env.INTERNAL_API_KEY && key === process.env.INTERNAL_API_KEY))
    return { statusCode: 403, body: "Forbidden" };
  const out = await reconcile();
  return { statusCode: out.ok ? 200 : 503, body: JSON.stringify(out) };
};

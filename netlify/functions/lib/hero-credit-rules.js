// lib/hero-credit-rules.js — the subscriber Hero Shot pricing, enforced on the server (Dec 17, 2026, Sam's final release brief).
//   Generate 1–4 selected drafts   3 credits per batch, flat
//   Refine & Redraft               1 credit per redraft
//   Generate Final                 1 credit per photograph
// The page asks for these reasons, but the amount, the selection limit and duplicate protection are decided here, not by the page.
"use strict";

const HERO_BATCH_COST = 3;
const HERO_MAX_SELECTION = 4;
const HERO_REDRAFT_COST = 1;
const HERO_FINAL_COST = 1;
const HERO_AUTH_WINDOW_MS = 3 * 60 * 60 * 1000; // a paid batch or redraft authorises renders for three hours

const HERO_REASONS = new Set(["hero_shot_draft_batch", "hero_shot_redraft", "hero_shot_final"]);

// Returns { cost, renders } for a hero reason, or { error, code } when the request breaks a rule. Anything the page sent as `cost` is ignored.
function heroChargeFor(reason, shotCount) {
  if (reason === "hero_shot_draft_batch") {
    if (shotCount === undefined || shotCount === null) return { cost: HERO_BATCH_COST, renders: HERO_MAX_SELECTION }; // an older page that did not say how many
    const n = Number(shotCount);
    if (!Number.isInteger(n) || n < 1 || n > HERO_MAX_SELECTION)
      return { error: `Select between 1 and ${HERO_MAX_SELECTION} Hero Shots per batch.`, code: "HERO_BATCH_LIMIT" };
    return { cost: HERO_BATCH_COST, renders: n };
  }
  if (reason === "hero_shot_redraft") return { cost: HERO_REDRAFT_COST, renders: 1 };
  if (reason === "hero_shot_final") return { cost: HERO_FINAL_COST, renders: 0 };
  return null;
}

// The ledger `description` of a hero debit: a key the page made up for this one click (so a repeat of the same request is not charged
// again) and the number of renders it paid for.
function heroDescription(key, renders) {
  return `hero:${String(key).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64)}|n=${renders}`;
}
function rendersPaidBy(row) {
  if (row && row.reason === "hero_shot_redraft") return 1;
  const m = /\|n=(\d+)/.exec((row && row.description) || "");
  return m ? Math.min(HERO_MAX_SELECTION, parseInt(m[1], 10)) : HERO_MAX_SELECTION;
}

// Decide whether another Hero Shot render is paid for. rows: this user's hero draft debits in the authorisation window
// (reason, description, created_at); used: Hero renders completed since the earliest of them.
function heroRenderAllowed(rows, used) {
  const paid = (rows || []).reduce((s, r) => s + rendersPaidBy(r), 0);
  if (paid === 0) return { ok: false, code: "HERO_NOT_PAID", error: "Generate Hero Shots from the Hero Shot Selector to pay for drafts first." };
  if (used >= paid) return { ok: false, code: "HERO_BATCH_LIMIT", error: `This batch is already complete (${paid} draft${paid === 1 ? "" : "s"} paid for).` };
  return { ok: true, paid, used };
}

module.exports = { HERO_BATCH_COST, HERO_MAX_SELECTION, HERO_REDRAFT_COST, HERO_FINAL_COST, HERO_AUTH_WINDOW_MS, HERO_REASONS, heroChargeFor, heroDescription, rendersPaidBy, heroRenderAllowed };

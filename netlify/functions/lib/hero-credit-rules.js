// lib/hero-credit-rules.js — Hero Shot pricing and order rules (Dec 17, 2026 UX release; supersedes the flat 3-credit batch).
//   One credit per selected composition ("crop"), reserved up front. Each crop is authorised for the three styles plus one bounded recovery.
//   A crop is charged when at least HERO_MIN_DRAFTS_TO_CHARGE drafts were delivered; otherwise its credit is released automatically.
//   A new paid iteration of a crop is a new order of one crop (1 credit, three styles again).  A finished photograph is 1 credit per draft.
// The accounting itself lives in Postgres (supabase/migrations/20261217_hero_orders.sql). Nothing here trusts a price from the page.
"use strict";

const HERO_PRICING_VERSION = "2026-12-17b";   // a page that sends another version is told to refresh before anything is charged
const HERO_MAX_SELECTION = 4;
const HERO_CROP_COST = 1;
const HERO_FINAL_COST = 1;
// SIGN-OFF ITEM (credit policy is Sam's): how many delivered drafts earn a crop's one-credit charge. The mockups say 1 ("if any draft is
// delivered"); Sam confirmed 2 of 3. Change this one number and the checkout wording follows (heroTerms below and the page constant).
const HERO_MIN_DRAFTS_TO_CHARGE = 1;
const HERO_JOB_DEADLINE_SECONDS = 6 * 60;      // the render function's real limit plus margin; later results are marked late and never billed
const HERO_STYLES = ["standard", "editorial_dof", "fixture_macro"];
const HERO_REASONS = new Set(["hero_shot_draft_batch", "hero_shot_redraft", "hero_shot_final"]); // the pre-order reasons a cached page may still send

// Validates what the page asked to buy. Returns { crops } or { error, code }.
function heroOrderRequest(body) {
  if (!body || body.pricingVersion !== HERO_PRICING_VERSION)
    return { code: "HERO_STALE", error: "Hero Shots pricing was updated. Refresh the page to continue." };
  const crops = Array.isArray(body.crops) ? body.crops : [];
  if (crops.length < 1 || crops.length > HERO_MAX_SELECTION)
    return { code: "HERO_BATCH_LIMIT", error: `Select between 1 and ${HERO_MAX_SELECTION} Hero Shots.` };
  const clean = crops.map(c => ({ cropKey: String((c && c.cropKey) || "").slice(0, 80), cropVersion: String((c && c.cropVersion) || "").slice(0, 80) }));
  if (clean.some(c => !c.cropKey || !c.cropVersion)) return { code: "HERO_STALE", error: "Refresh the page and select your Hero Shots again." };
  if (new Set(clean.map(c => c.cropKey)).size !== clean.length) return { code: "HERO_BATCH_LIMIT", error: "Each Hero Shot can be selected only once." };
  const kind = body.kind === "iteration" ? "iteration" : "draft";
  if (kind === "iteration" && clean.length !== 1) return { code: "HERO_BATCH_LIMIT", error: "A new iteration is one composition at a time." };
  const key = String(body.requestKey || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  if (key.length < 8) return { code: "HERO_STALE", error: "Refresh the page to continue." };
  return { crops: clean, kind, requestKey: key };
}

// Classifies why a render ended, from what the image service actually said. Unknown stays unknown: nothing is invented.
function heroFailureCause(message, status) {
  const m = String(message || "").toLowerCase();
  const s = Number(status) || Number((/\berror (\d{3})\b/.exec(m) || [])[1]) || 0;
  if (/oversized|too large|image_too_large|exceeds.*(size|dimension)|invalid.*image|unsupported image/.test(m) || s === 413) return "invalid_input";
  if (/safety|policy|moderation|blocked|content_policy|violat/.test(m)) return "blocked";
  if (s === 429 || /rate.?limit|too many requests/.test(m)) return "service_unavailable";
  if (s >= 500 || /overloaded|temporar|unavailable|server_error|bad gateway|timed? ?out|econnreset|socket hang up/.test(m)) return /timed? ?out|timeout/.test(m) ? "timeout" : "service_unavailable";
  if (/no image data|storage|blob|save/.test(m)) return "save_failed";
  return "unknown";
}
// Only a confirmed temporary cause earns the one automatic recovery.
function heroRetrySafe(cause) { return cause === "service_unavailable" || cause === "timeout" || cause === "save_failed"; }

function heroTerms() {
  return HERO_MIN_DRAFTS_TO_CHARGE <= 1
    ? ["1 credit per crop if any draft is delivered.", "A missing style gets one retry when possible.", "No drafts delivered? We restore the credit."]
    : [`1 credit per crop if at least ${HERO_MIN_DRAFTS_TO_CHARGE} drafts are delivered.`, "A missing style gets one retry when possible.", `Fewer than ${HERO_MIN_DRAFTS_TO_CHARGE} delivered? We restore the credit.`];
}

module.exports = { HERO_PRICING_VERSION, HERO_MAX_SELECTION, HERO_CROP_COST, HERO_FINAL_COST, HERO_MIN_DRAFTS_TO_CHARGE, HERO_JOB_DEADLINE_SECONDS, HERO_STYLES, HERO_REASONS, heroOrderRequest, heroFailureCause, heroRetrySafe, heroTerms };

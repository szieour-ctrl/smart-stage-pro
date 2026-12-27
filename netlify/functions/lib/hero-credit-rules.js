// lib/hero-credit-rules.js — Hero Shot pricing and order rules (Dec 17, 2026 UX release; supersedes the flat 3-credit batch).
//   One credit per selected composition ("crop"), reserved up front. Each crop is authorised for the three styles plus one bounded recovery.
//   A crop is charged when at least HERO_MIN_DRAFTS_TO_CHARGE distinct styles were delivered; otherwise its credit is released automatically.
//   A new paid iteration of a crop is a new order of one crop (1 credit, three styles again).  A finished photograph is 1 credit per draft.
// The accounting itself lives in Postgres (supabase/migrations/20261217_hero_orders.sql). Nothing here trusts a price from the page.
"use strict";

const HERO_PRICING_VERSION = "2026-12-17c";   // a page that sends another version is told to refresh before anything is charged
const HERO_MAX_SELECTION = 4;
const HERO_CROP_COST = 1;
const HERO_FINAL_COST = 1;
// Credit policy (Sam, Dec 17, 2026): a composition is charged only when at least TWO DISTINCT photographic styles were delivered
// (saved, server-confirmed). Fewer than two after the permitted recovery attempts and the credit is restored automatically. Any draft
// that did deliver stays available to buy. The page mirrors this number (hero-sub.js MIN_DRAFTS) only to word the checkout terms.
const HERO_MIN_DRAFTS_TO_CHARGE = 2;
const HERO_RETENTION_DAYS = 7;                  // drafts are kept at least this long (the migration sets expires_at the same way)
const HERO_ABANDON_SECONDS = 20 * 60;           // a reservation nobody settled by then is settled by the scheduled reconciler
const HERO_FINAL_STORE_GRACE_SECONDS = 3600;       // a delivered final with nothing stored for this long is checked by the sweep
const HERO_FINAL_DEADLINE_SECONDS = 10 * 60;    // a final that the upscale function never reported as delivered is refunded after this
const HERO_JOB_DEADLINE_SECONDS = 6 * 60;      // the render function's real limit plus margin; later results are marked late and never billed
const HERO_STYLES = ["standard", "editorial_dof", "fixture_macro"];
const HERO_REASONS = new Set(["hero_shot_draft_batch", "hero_shot_redraft", "hero_shot_final"]); // the pre-order reasons a cached page may still send

// What is remembered about a composition so it can be shown again after a refresh: a name, where it sits in the photo, which style
// the AI recommended. Whitelisted and bounded; nothing here affects what is charged.
// The originating property and source image, kept so a final bought in a later session follows the same compliance workflow.
function heroCompliance(c) {
  const o = {}; if (!c || typeof c !== "object") return o;
  const str = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f<>]/g, " ").slice(0, n);
  const url = (v) => /^https:\/\/[^\s]{1,600}$/.test(String(v || "")) ? String(v) : null;
  if (c.projectId) o.projectId = str(c.projectId, 80); if (c.projectAddress) o.projectAddress = str(c.projectAddress, 200);
  if (c.originalId) o.originalId = str(c.originalId, 80); if (c.originalName) o.originalName = str(c.originalName, 160); if (url(c.originalUrl)) o.originalUrl = url(c.originalUrl);
  if (c.roomName) o.roomName = str(c.roomName, 80); if (c.roomMode) o.roomMode = str(c.roomMode, 20);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(c.parentAssetId || ""))) o.parentAssetId = String(c.parentAssetId);   // the saved photo that was cropped, if it was one
  if (c.correctedOnly === true) o.correctedOnly = true; if (c.prospecting === true) o.prospecting = true;
  if (c.lineage === 1) {   // recorded once, when the composition is created (lib/hero-lineage.js)
    const id = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ""));
    o.lineage = 1;
    for (const f of ["originalAssetId", "parentAssetId"]) if (id(c[f])) o[f] = String(c[f]);
    for (const f of ["originalSha", "originalRef"]) if (/^[0-9a-f]{64}$/.test(String(c[f] || ""))) o[f] = String(c[f]);
    if (c.parentIsOriginal === true) o.parentIsOriginal = true;
  }
  return o;
}
function heroMeta(m) {
  const o = {}; if (!m || typeof m !== "object") return o;
  const str = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f<>]/g, " ").slice(0, n);
  const num = (v) => { v = Number(v); return Number.isFinite(v) ? Math.max(0, Math.min(1, Math.round(v * 10000) / 10000)) : null; };
  if (m.name) o.name = str(m.name, 80); if (m.roomName) o.roomName = str(m.roomName, 80); if (m.category) o.category = str(m.category, 60); if (m.reason) o.reason = str(m.reason, 240);
  if (HERO_STYLES.includes(m.recommended)) o.recommended = m.recommended;
  if (m.capture && typeof m.capture === "object") { const c = { x: num(m.capture.x), y: num(m.capture.y), w: num(m.capture.w), h: num(m.capture.h) }; if (Object.values(c).every(v => v !== null)) o.capture = c; }
  if (m.iteration === true) o.iteration = true;
  if (m.correctedOnly === true) o.correctedOnly = true;   // decides which disclosure badge a recovered final gets
  if (m.brandingAck && typeof m.brandingAck === "object") {   // the subscriber's acknowledgement of the embedded-branding advisory, kept with the order for customer service
    const a = m.brandingAck; o.brandingAck = { acknowledged: true, text: str(a.text, 80), confidence: ["high", "medium", "low"].includes(a.confidence) ? a.confidence : "high", at: str(a.at, 32) };
  }
  if (m.compliance) { const c = heroCompliance(m.compliance); if (Object.keys(c).length) o.compliance = c; }
  return o;
}

// Validates what the page asked to buy. Returns { crops } or { error, code }.
function heroOrderRequest(body) {
  if (!body || body.pricingVersion !== HERO_PRICING_VERSION)
    return { code: "HERO_STALE", error: "Hero Shots pricing was updated. Refresh the page to continue." };
  const crops = Array.isArray(body.crops) ? body.crops : [];
  if (crops.length < 1 || crops.length > HERO_MAX_SELECTION)
    return { code: "HERO_BATCH_LIMIT", error: `Select between 1 and ${HERO_MAX_SELECTION} Hero Shots.` };
  const clean = crops.map(c => ({ cropKey: String((c && c.cropKey) || "").slice(0, 80), cropVersion: String((c && c.cropVersion) || "").slice(0, 80), meta: heroMeta(c && c.meta) }));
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
  return [`1 credit per crop when at least ${HERO_MIN_DRAFTS_TO_CHARGE} different styles are delivered.`, "A missing style gets one retry when possible.",
    `Fewer than ${HERO_MIN_DRAFTS_TO_CHARGE} delivered? We restore the credit automatically. Any draft that did arrive stays available to buy.`];
}

module.exports = {
  heroCompliance, heroMeta, HERO_PRICING_VERSION, HERO_MAX_SELECTION, HERO_CROP_COST, HERO_FINAL_COST, HERO_MIN_DRAFTS_TO_CHARGE, HERO_RETENTION_DAYS, HERO_ABANDON_SECONDS, HERO_FINAL_DEADLINE_SECONDS, HERO_FINAL_STORE_GRACE_SECONDS, HERO_JOB_DEADLINE_SECONDS, HERO_STYLES, HERO_REASONS, heroOrderRequest, heroFailureCause, heroRetrySafe, heroTerms };

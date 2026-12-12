// lib/agent-marketing-plan-run-lib.js — Netlify (shared). The ONE planning run for an Agent Marketing project, shared by two callers (Nov 8, 2026):
//   - agent-marketing-plan-background (production path): dispatched by agent-marketing-project.js { action: "plan" } with the internal key;
//   - agent-marketing-stageb-background { mode: "script" } (DEVELOPMENT ONLY, B1 article evidence): started by the page with the user's own login
//     token, because a development deploy behind team login cannot call its own functions over HTTP (docs/b1-stage-b-step3-browser-dispatch.md).
// The code below is the body agent-marketing-plan-background had before this split, unchanged in behaviour.
"use strict";

const am = require("./agent-marketing-lib");
const planLib = require("./agent-marketing-plan-lib");

function defaultSupabase() { return require("./marketing-profile-lib").supabase; }

/**
 * planStart(project) → { error: { status, message } } | { stub, hash }
 * The checks agent-marketing-project.js { action: "plan" } has always made before writing the "planning" stub (the API keys are checked by
 * each caller). One planning call per distinct set of answers; at most MAX_ATTEMPTS per project.
 */
function planStart(project, nowMs) {
  const deny = (status, message, code) => ({ error: { status, message, ...(code ? { code } : {}) } });
  if (!am.intakeReady(project)) return deny(409, "Answer the intake questions first.");
  if (project.template === "local_market_insider" && !project.selected_topic) return deny(409, "Choose one of the five topics first.");
  const n = project.narrative;
  const hash = planLib.intakeHash(project.intake, project.selected_topic, project.template);
  const attempts = (n && Number(n.attempts)) || 0;
  const now = nowMs == null ? Date.now() : nowMs;
  if (n && n.status === "planning" && now - Number(n.startedAt || 0) < planLib.STALE_PLANNING_MS) return deny(409, "Your script is already being written.", "in_progress");
  if (n && n.narrationTagged && n.intakeHash === hash) return deny(409, "A script already exists for these answers. Edit it, or change your answers to plan again.", "script_exists");
  if (attempts >= planLib.MAX_ATTEMPTS) return deny(429, "This project has used all of its planning attempts. Start a new one.", "attempts_used");
  return { stub: { status: "planning", startedAt: now, attempts: attempts + 1, intakeHash: hash }, hash };
}

async function writeNarrative(supabase, id, userId, narrative, extra) {
  return supabase("PATCH", "agent_marketing_projects", { narrative, updated_at: new Date().toISOString(), ...(extra || {}) }, `?id=eq.${id}&user_id=eq.${userId}`);
}

/** The error narrative the page shows; the stub's counters are kept so a retry is counted correctly. */
function errorNarrative(prev, message, extra) {
  return { status: "error", error: message, attempts: prev && prev.attempts, intakeHash: prev && prev.intakeHash, ...(extra || {}) };
}

/**
 * runPlan({ id, userId, deps }) → { state: "ready" | "error" | "skipped", code? }
 * Loads the project (owned by userId), runs only for the "planning" stub its caller just wrote, plans and writes the narrative or the error.
 * deps (all optional): supabase, env, anthropicKey, callFn (the planner model call; the development fixture script writer replaces it),
 * extraWarnings / narrativeExtra (shown with / stored on the narrative), withEvidence(project) → the project to plan from (defaults to the B1 Stage B lookup, which leaves the project unchanged with the switch off).
 */
async function runPlan({ id, userId, deps }) {
  const d = deps || {};
  const supabase = d.supabase || defaultSupabase();
  const env = d.env || process.env;
  let prev = null;
  try {
    if (!am.isEnabledFor(userId, env)) return { state: "skipped", code: "not_enabled" };
    const r = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${id}&user_id=eq.${userId}&select=*&limit=1`);
    const project = Array.isArray(r.data) ? r.data[0] : null;
    if (!project) return { state: "skipped", code: "not_found" };
    const stub = project.narrative;
    // Only run for a stub the dispatcher just wrote; a late or duplicate call does nothing.
    if (!stub || stub.status !== "planning") return { state: "skipped", code: "no_stub" };
    prev = stub;
    const anthropicKey = d.anthropicKey !== undefined ? d.anthropicKey : env.ANTHROPIC_API_KEY;
    if (!anthropicKey && !d.callFn) {
      await writeNarrative(supabase, id, userId, errorNarrative(stub, "Planning is not configured."));
      return { state: "error", code: "not_configured" };
    }
    // CTA rotation: how many of this agent's projects came before this one (tracked by project order, not by anything the agent can edit).
    let ctaAngleCount = null;
    try {
      const prior = await supabase("GET", "agent_marketing_projects", null, `?user_id=eq.${userId}&created_at=lt.${encodeURIComponent(project.created_at)}&select=id&limit=1000`);
      if (Array.isArray(prior.data)) ctaAngleCount = prior.data.length;
    } catch (e) { /* the hash-based pick is used instead */ }
    // B1 Stage B (development only, AGENT_MARKETING_B1_EVIDENCE=dev): an Article-Led topic is planned only with its checked evidence row; a missing or
    // invalid row is BLOCKED and generatePlan stops before any model call. With the switch off the project is unchanged.
    const withEvidence = d.withEvidence || ((p) => require("./agent-marketing-b1-stageb-run-lib").withPlanEvidence(p, { env }));
    const planProject = await withEvidence(project);
    // Series templates: the poses the subscriber approved on their Appearance Sheet, so the planner can suggest one per supporting shot of the agent.
    if (require("./agent-marketing-series-lib").isSeriesTemplate(planProject.template)) planProject.approved_poses = await require("./agent-marketing-pose-lib").approvedPoses(userId, supabase);
    // Nov 15, 2026 (Sam, development only): an Article-Led topic is written by the ONE complete-source Writer (the stored article, the report, B1's findings, the intake):
    // one model call, one narration, no editorial gate, no component budgets, no scenes. The storyboard is planned later from the approved words. Every other project keeps the planner.
    const writerLib = require("./agent-marketing-writer-lib");
    const { narrative, warnings, gate, usage: planUsage } = writerLib.applies(planProject, env)
      ? await writerLib.write({ project: planProject, reportRows: await writerLib.loadReportRows(planProject, supabase), anthropicKey, callFn: d.callFn, env })
      : await planLib.generatePlan({ project: ctaAngleCount == null ? planProject : { ...planProject, cta_angle_index: ctaAngleCount }, anthropicKey, ...(d.callFn ? { callFn: d.callFn } : {}) });
    // The opening headline for a Writer script. Tests that stand in for the model pass titleFn to cover this call too.
    if (writerLib.applies(planProject, env) && (d.titleFn || !d.callFn)) {
      const screenTitle = await require("./agent-marketing-headline-lib").writeHeadline({ article: planProject.articleSnapshot && planProject.articleSnapshot.text, angle: narrative.editorialAngle, script: narrative.captionText, anthropicKey, callFn: d.titleFn });
      if (screenTitle) narrative.screenTitle = screenTitle;
    }
    const gateSummary = { ok: gate.ok, version: gate.version, blocks: gate.blocks, warnings: gate.warnings, agentSuppliedClaims: gate.agentSuppliedClaims, sourcedFacts: gate.sourcedFacts || [] };
    await writeNarrative(supabase, id, userId, { ...narrative, warnings: (d.extraWarnings || []).concat(warnings), plan_usage: planUsage, attempts: stub.attempts, intakeHash: stub.intakeHash, ...(d.narrativeExtra || {}) },
      { status: "narrative_ready", gate_version: gate.version, gate_result: gateSummary });
    return { state: "ready" };
  } catch (err) {
    console.error(`[agent-marketing-plan] project ${id || "unknown"} failed:`, err.message);
    if (id && userId) {
      try { await writeNarrative(supabase, id, userId, errorNarrative(prev, err.message, { ...(err.gate && err.gate.blocks ? { blocked: err.gate.blocks.slice(0, 6).map((b) => ({ rule: b.rule, field: b.field, match: b.match, message: b.message })) } : {}), ...(err.experiment ? { experiment: err.experiment } : {}), ...(err.plannerFailure ? { plannerFailure: err.plannerFailure } : {}) })); }
      catch (e) { console.error("[agent-marketing-plan] could not write error status:", e.message); }
    }
    return { state: "error", code: err.code || "plan_error" };
  }
}

// Fields of a rebuilt storyboard that belong on the working narrative as well as on the approved one.
const STORYBOARD_FIELDS = ["scenes", "scenesFor", "scenesStale", "hook", "editorialAngle", "claimsToVerify", "storyboard", "notice", "noticeOverlay", "sourceCredit", "reviewOverlays"];
const STORYBOARD_STALE_MS = 6 * 60 * 1000;

/** The fit check of a review reel's overlays (null when the renderer can't be asked right now: the render step checks again before it starts). */
async function fitOf(project, narrative, ov, d) {
  const fitLib = require("./agent-marketing-overlay-fit-lib");
  try {
    const labels = require("./agent-marketing-series-lib").cardLabels(project.template, project.intake, narrative);
    return await fitLib.check({ ov, labels, reviewText: project.intake.reviewText, scenes: narrative.scenes, measureFn: d && d.measureFn });
  } catch (e) { if (e && e.code === "fit_unavailable") return null; throw e; }
}

/**
 * runOverlayRewrite({ id, userId, deps }) → { state: "ready" | "error" | "skipped", code? }
 * "Rewrite overlays" (Sam, Nov 28, 2026): writes a NEW overlay draft for the subscriber to review. Only the draft (narrative.overlayDraft) is written: the approved
 * narration, scene order, images, the client's exact review, the source and the rating, and the overlays now approved are not touched. One AI call; the draft is
 * measured in every export format, and each scene that doesn't fit is flagged. The subscriber keeps the current overlays or approves the replacements.
 */
async function runOverlayRewrite({ id, userId, deps }) {
  const d = deps || {};
  const supabase = d.supabase || defaultSupabase();
  const env = d.env || process.env;
  const now = d.now == null ? Date.now() : d.now;
  const r = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${id}&user_id=eq.${userId}&select=*&limit=1`);
  const project = Array.isArray(r.data) ? r.data[0] : null;
  if (!project) return { state: "skipped", code: "not_found" };
  const ovLib = require("./agent-marketing-review-overlays-lib");
  const approved = project.narrative_approved, working = project.narrative && typeof project.narrative === "object" ? project.narrative : {};
  if (project.template !== "agent_review_highlights" || !approved || !approved.reviewOverlays || ovLib.needed(project.template, approved, project.intake)) return { state: "skipped", code: "not_ready" };
  if (["rendering", "done", "queued"].includes(project.status)) return { state: "skipped", code: "locked" };
  const prev = working.overlayDraft;
  if (prev && prev.status === "building" && now - Number(prev.startedAt || 0) < STORYBOARD_STALE_MS) return { state: "skipped", code: "in_progress" };
  const patchWorking = (fields) => supabase("PATCH", "agent_marketing_projects", { narrative: { ...working, ...fields }, updated_at: new Date().toISOString() }, `?id=eq.${id}&user_id=eq.${userId}`);
  const anthropicKey = d.anthropicKey !== undefined ? d.anthropicKey : env.ANTHROPIC_API_KEY;
  if (!anthropicKey && !d.callFn) { await patchWorking({ overlayDraft: { status: "error", error: "Planning is not configured." } }); return { state: "error", code: "not_configured" }; }
  await patchWorking({ overlayDraft: { status: "building", startedAt: now } });
  try {
    const count = ovLib.reviewSceneCount(approved.scenes, project.intake.reviewText);
    const gen = await ovLib.generate({ narrative: approved, intake: project.intake, count, anthropicKey, ...(d.callFn ? { callFn: d.callFn } : {}) });
    const fit = await fitOf(project, { ...approved, reviewOverlays: gen }, gen, d);
    await patchWorking({ overlayDraft: { status: "ready", forKey: gen.forKey, at: gen.at, hook: gen.hook, value: gen.value, emotional: gen.emotional, takeaway: gen.takeaway, analysis: gen.analysis, fit, fitChecked: !!fit } });
    return { state: "ready" };
  } catch (err) {
    console.error(`[agent-marketing-overlays] project ${id} rewrite failed:`, err.message);
    try { await patchWorking({ overlayDraft: { status: "error", error: err.code === "overlays_failed" ? err.message : "We couldn't write new overlays. Your current overlays are unchanged." } }); } catch (e) { /* the page offers a retry */ }
    return { state: "error", code: err.code || "overlays_error" };
  }
}

/**
 * runStoryboard({ id, userId, deps }) → { state: "ready" | "error" | "skipped", code? }
 * Nov 15, 2026 (Sam): the complete-source Writer writes narration only. Once the subscriber APPROVES it, the existing storyboard step plans the scenes from exactly
 * those words (planLib.rebuildApprovedStoryboard: one visual-planning call; the narration is checked unchanged afterwards and is never rewritten). The scenes are
 * written onto the approved script and onto the working script, because the visuals step reads the latter. Started by the page after approval.
 * deps (all optional): supabase, env, anthropicKey, callFn, now.
 */
async function runStoryboard({ id, userId, deps }) {
  const d = deps || {};
  const supabase = d.supabase || defaultSupabase();
  const env = d.env || process.env;
  const now = d.now == null ? Date.now() : d.now;
  const r = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${id}&user_id=eq.${userId}&select=*&limit=1`);
  const project = Array.isArray(r.data) ? r.data[0] : null;
  if (!project) return { state: "skipped", code: "not_found" };
  const approved = project.narrative_approved, working = project.narrative && typeof project.narrative === "object" ? project.narrative : {};
  // An edited script (series reels save as "edited") is planned here too, so the scenes the subscriber approves are the scenes that render; otherwise the render step re-plans them unseen.
  if (!approved || !approved.narrationTagged || (approved.engine !== am.WRITER_ENGINE && approved.source !== "edited")) return { state: "skipped", code: "not_needed" };
  const ovLib = require("./agent-marketing-review-overlays-lib");
  const needBoard = am.storyboardNeeded(approved), needOverlays = ovLib.needed(project.template, approved, project.intake);
  if (!needBoard && !needOverlays) return { state: "skipped", code: "current" };   // scenes (and a review's text overlays) already made for these exact words
  if (working.storyboardStatus === "building" && now - Number(working.storyboardStartedAt || 0) < STORYBOARD_STALE_MS) return { state: "skipped", code: "in_progress" };
  const patchWorking = (fields) => supabase("PATCH", "agent_marketing_projects", { narrative: { ...working, ...fields }, updated_at: new Date().toISOString() }, `?id=eq.${id}&user_id=eq.${userId}`);
  const anthropicKey = d.anthropicKey !== undefined ? d.anthropicKey : env.ANTHROPIC_API_KEY;
  if (!anthropicKey && !d.callFn) { await patchWorking({ storyboardStatus: "error", storyboardError: "Planning is not configured." }); return { state: "error", code: "not_configured" }; }
  await patchWorking({ storyboardStatus: "building", storyboardStartedAt: now, storyboardError: null });
  try {
    let rebuilt = needBoard ? await planLib.rebuildApprovedStoryboard({ project, narrative: approved, anthropicKey, ...(d.callFn ? { callFn: d.callFn } : {}) }) : approved;
    // Agent Review Highlights (Sam, Nov 28, 2026): the text overlays are written here, from the client's review, one call, and saved with the approved script.
    if (project.template === "agent_review_highlights" && String(project.intake && project.intake.reviewText || "").trim()) {
      const intake = project.intake, count = ovLib.reviewSceneCount(rebuilt.scenes, intake.reviewText);
      const ov = await ovLib.generate({ narrative: rebuilt, intake, count, anthropicKey, ...(d.callFn ? { callFn: d.callFn } : {}) });
      const line = require("./agent-marketing-series-lib").cardLabels(project.template, intake).review.line;
      // The words are measured at their approved size in every export format; a scene whose overlay does not fit is flagged on the storyboard and keeps the render from starting.
      ov.fit = await fitOf(project, { ...rebuilt, reviewOverlays: ov }, ov, d);
      rebuilt = { ...rebuilt, reviewOverlays: ov, scenes: ovLib.applyToScenes(rebuilt.scenes, ov, intake.reviewText, line), storyboard: { ...(rebuilt.storyboard || {}), overlayCalls: 1 } };
    }
    const fromRebuilt = Object.fromEntries(STORYBOARD_FIELDS.filter((k) => k in rebuilt).map((k) => [k, rebuilt[k]]));
    await supabase("PATCH", "agent_marketing_projects", { narrative_approved: rebuilt, narrative: { ...working, ...fromRebuilt, storyboardStatus: "ready", storyboardError: null }, updated_at: new Date().toISOString() }, `?id=eq.${id}&user_id=eq.${userId}`);
    return { state: "ready" };
  } catch (err) {
    console.error(`[agent-marketing-storyboard] project ${id} failed:`, err.message);
    try { await patchWorking({ storyboardStatus: "error", storyboardError: err.code === "storyboard_failed" || err.code === "overlays_failed" ? err.message : "We couldn't build the scene plan from your approved script. Your script is unchanged. Please try again." }); } catch (e) { /* the page times out and offers a retry */ }
    return { state: "error", code: err.code || "storyboard_error" };
  }
}

module.exports = { planStart, runPlan, runStoryboard, runOverlayRewrite, writeNarrative, errorNarrative };

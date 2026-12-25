// agent-marketing-project.js — Netlify Function. Agent Marketing project model (Oct 22, 2026).
// Behind AGENT_MARKETING_ENABLED (see lib/agent-marketing-lib.js): when the switch is off, or the user is not allowed,
// every call answers 404 as if the endpoint did not exist.
//
//   GET  ?schema=1                          → intake schema for the page (no project needed)
//   GET  ?id=<uuid>                         → one of the caller's projects
//   GET                                     → the caller's latest projects
//   GET  ?active=1                          → every unfinished project (My Projects, Dec 24, 2026)
//   GET  ?reels=1&view=&q=&offset=          → one page of finished Reels (My Reels)
//   POST { action: "create", template?, durationSec?, formats?, voice?, music? }
//   POST { action: "save_intake", id, intake }          → validates + runs the content gate
//   POST { action: "save_narrative", id, narrative }    → the agent's own edit of the script (Claude's plan is saved by the planner)
//   POST { action: "plan", id }                         → starts the ONE Claude planning call (background); poll GET ?id= until
//                                                          project.narrative.status is "ready" or "error"
//   POST { action: "approve_narrative", id }            → gate again, then freezes narrative_approved
//
// The user always comes from the login token. A project is only visible to its owner. No listing, address, price or MLS
// field is accepted anywhere (the gate rejects them structurally).
const { supabase } = require("./lib/marketing-profile-lib");
const { selfBase } = require("./lib/self-dispatch-lib");   // Nov 5, 2026: background jobs stay on the deploy that received the request
const { requireUser } = require("./lib/reel-auth-lib");
const gate = require("./lib/agent-marketing-gate");
const intakeLib = require("./lib/agent-marketing-intake");
const am = require("./lib/agent-marketing-lib");
const planLib = require("./lib/agent-marketing-plan-lib");
const mediaLib = require("./lib/agent-marketing-media-lib");
const seriesLib = require("./lib/agent-marketing-series-lib");

// A subscriber's own ElevenLabs voice is offered only once a key and voice id have been saved and tested (agent-marketing-voice).
async function hasOwnVoice(userId) {
  try { const r = await supabase("GET", "agent_marketing_voices", null, `?user_id=eq.${userId}&select=user_id&limit=1`); return Array.isArray(r.data) && r.data.length > 0; }
  catch { return false; }
}
const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
// B1 article evidence (development only, AGENT_MARKETING_B1_EVIDENCE=dev; Nov 8, 2026): script edits and approval are checked with the same evidence
// the script was written from, so validated article figures stay allowed and held findings stay blocked. With the switch off the project is unchanged.
async function withGateEvidence(project) {
  return require("./lib/agent-marketing-b1-stageb-run-lib").withPlanEvidence(project);
}
const evidenceBlocked = (project) => {
  const b1 = require("./lib/agent-marketing-b1-evidence-lib");
  const v = project && project.template === "local_market_insider" ? b1.viewForTopic(project.selected_topic) : null;
  return v && v.status === b1.BLOCKED ? v.blockedReason : null;
};
const MAX_POLISHES = 10;   // cost protection only: revision requests per script
const PUBLIC_COLS = "id,template,angle,formats,duration_sec,voice,music,intake,narrative,narrative_approved_at,storyboard,selected_topic,status,gate_version,gate_result,created_at,updated_at,hidden_at,source_project_id,series_root_project_id";

// A saved script written for another topic or other answers is kept for the agent to see, but the page must offer "Write my script" again (Sam, Oct 29, 2026).
function scriptStale(row) {
  const n = row && row.narrative;
  if (n && n.narrationTagged && row.selected_topic && row.selected_topic.reportOutdated) return true;   // the report's confirmation changed after the topic (and so the script) was made
  if (n && n.narrationTagged && n.intakeHash && seriesLib.isSeriesTemplate(row.template)) {   // series templates: the script belongs to the answers it was written for
    try { return n.intakeHash !== planLib.intakeHash(row.intake || {}, null, row.template); } catch (e) { return false; }
  }
  if (!n || !n.narrationTagged || !n.intakeHash || !row.selected_topic) return false;
  try { return n.intakeHash !== planLib.intakeHash(row.intake || {}, row.selected_topic); } catch (e) { return false; }
}

// Reel Type shown in My Projects (Sam, Oct 29, 2026): a project whose selected topic is a local event is a Local Event Reel, anything else a Local Market Update.
function reelTypeOf(row) {
  const sc = row && seriesLib.schemaFor(row.template);
  if (sc) return sc.label;   // series templates show their own name
  const t = row && row.selected_topic;
  if (!t && row && row.intake && row.intake.content_kind === "local_events") return "Local Event";   // started from "New Local Event", no topic yet
  return t && typeof t === "object" && (t.kind === "local_events" || (t.event && typeof t.event === "object")) ? "Local Event" : "Local Market Update";
}

// Restricted Test diagnostics (raw Planner replies after a structural failure) stay in the database and are never sent to the page.
function clientNarrative(n) {
  if (!n || typeof n !== "object" || !("plannerFailure" in n || "writerRecord" in n || "polishRecords" in n)) return n || null;
  const { plannerFailure, writerRecord, polishRecords, ...rest } = n;   // the Writer's exact input and replies stay in the database too (Nov 15, 2026)
  return rest;
}

function forClient(row) {
  if (!row) return null;
  return {
    scriptStale: scriptStale(row),
    reelType: reelTypeOf(row),
    id: row.id, template: row.template, angle: row.angle, formats: row.formats, durationSec: row.duration_sec, voice: row.voice, music: row.music || "default",
    intake: row.intake || {}, narrative: clientNarrative(row.narrative), narrativeApprovedAt: row.narrative_approved_at || null,
    storyboard: row.storyboard || null, selectedTopic: require("./lib/agent-marketing-article-led-lib").clientTopic(row.selected_topic) || null, status: row.status, gate: row.gate_result || null,
    createdAt: row.created_at, updatedAt: row.updated_at, hidden: !!row.hidden_at,
    title: (row.intake && row.intake.publicTitle) || null, sourceProjectId: row.source_project_id || null, seriesRootProjectId: row.series_root_project_id || null,
    seriesRecap: (row.intake && row.intake.series_recap) || null,
    // Development Test environment only (AGENT_MARKETING_B1_EVIDENCE=dev, scoped to b1-stageb-dev, and a non-production database): the page hides
    // the "Please verify before you publish" panel there. Never set on production or on other deploys.
    ...(gate.testEvaluation() ? { testEvaluation: true } : {}),
  };
}

async function loadOwned(id, userId) {
  if (!am.UUID_RE.test(String(id || ""))) return { error: reply(400, { error: "Missing or invalid project id" }) };
  const r = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${id}&user_id=eq.${userId}&select=*&limit=1`);
  const row = Array.isArray(r.data) ? r.data[0] : null;
  if (!row) return { error: reply(404, { error: "Project not found" }) };
  return { row };
}

async function patch(id, userId, fields) {
  const r = await supabase("PATCH", "agent_marketing_projects", { ...fields, updated_at: new Date().toISOString() }, `?id=eq.${id}&user_id=eq.${userId}`);
  const row = Array.isArray(r.data) ? r.data[0] : null;
  if (r.status >= 300 || !row) { console.error("agent-marketing patch failed:", r.status, JSON.stringify(r.data).slice(0, 200)); return null; }
  return row;
}

function gateSummary(result) {
  return { ok: result.ok, version: result.version, blocks: result.blocks, warnings: result.warnings, agentSuppliedClaims: result.agentSuppliedClaims, sourcedFacts: result.sourcedFacts || [] };
}

// ── My Projects and My Reels (UX-001 Phase 5) ─────────────────────────────────────────────────────────────────
const reelsLib = require("./lib/agent-marketing-reels-lib");
const CARD_COLS = encodeURIComponent("id,template,status,hidden_at,created_at,updated_at,duration_sec,source_project_id,series_root_project_id,title:intake->>publicTitle,market:intake->>market,angle:intake->>angle,audience:intake->>audience,recap:intake->series_recap,contentKind:intake->>content_kind,topicKind:selected_topic->>kind,topicEvent:selected_topic->event,topicQuestion:selected_topic->>question,reportOutdated:selected_topic->reportOutdated");
const labelFor = (t) => (seriesLib.schemaFor(t) || {}).label || "Local Market Insider";

// Every row of a query, a thousand at a time, so an old finished Reel is never cut off by a list limit.
async function everyRow(table, query) {
  const all = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const r = await supabase("GET", table, null, `${query}&limit=1000&offset=${offset}`);
    if (r.status >= 300 || !Array.isArray(r.data)) throw new Error(`could not read ${table}`);
    all.push(...r.data);
    if (r.data.length < 1000) break;
  }
  return all;
}
const loadCards = (userId) => everyRow("agent_marketing_projects", `?user_id=eq.${userId}&select=${CARD_COLS}&order=created_at.desc,id.asc`);
const loadJobs = (userId) => everyRow("agent_marketing_jobs", `?user_id=eq.${userId}&select=id,project_id,status,formats,result,created_at,updated_at&order=created_at.desc,id.asc`);

function storage() {
  const { S3Client, HeadObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
  const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
  const s3 = new S3Client({ region: process.env.S3_REGION, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY } });
  return {
    head: (Key) => s3.send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key })),
    sign: (Key) => getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key }), { expiresIn: 3600 }),
  };
}

async function reelLibrary(userId, qs, store = storage()) {
  const [cards, jobs] = await Promise.all([loadCards(userId), loadJobs(userId)]);
  const done = reelsLib.finishedJobs(jobs), state = require("./lib/agent-marketing-projects-list-lib").reelStates(jobs);
  const rows = cards.map((c) => ({ ...c, latestDone: state[c.id] === "done" }));
  const out = reelsLib.page(reelsLib.entries(rows, done, cards, labelFor), qs);
  // Only the page on screen is checked against storage and given thumbnails.
  const shown = out.entries.flatMap(reelsLib.itemsOf);
  const assets = [];
  for (let i = 0; i < shown.length; i += 40) {
    const a = await supabase("GET", "agent_marketing_assets", null, `?user_id=eq.${userId}&project_id=in.(${shown.slice(i, i + 40).map((x) => x.id).join(",")})&status=eq.approved&asset_key=not.is.null&select=project_id,asset_key,scene_index&order=scene_index.asc&limit=1000`);
    if (Array.isArray(a.data)) assets.push(...a.data);
  }
  await Promise.all(shown.map(async (item) => {
    item.available = await reelsLib.available(item, store.head);
    const thumb = assets.find((a) => a.project_id === item.id);
    item.thumbUrl = null;
    if (thumb) { try { item.thumbUrl = await store.sign(thumb.asset_key); } catch (e) { /* the card shows a placeholder */ } }
    delete item.keys;
  }));
  return out;
}

async function activeProjects(userId) {
  const listLib = require("./lib/agent-marketing-projects-list-lib");
  const [cards, jobs] = await Promise.all([loadCards(userId), loadJobs(userId)]);
  const reel = listLib.reelStates(jobs), done = reelsLib.finishedJobs(jobs);
  const fam = listLib.familyInfo(cards, reel);
  // A project with a finished Reel lives in My Reels; it comes back here only while a newer render is running or has failed.
  const open = cards.filter((c) => !done[c.id] || reel[c.id] !== "done");
  return {
    projects: open.map((c) => {
      const intake = {};
      if (c.market) intake.market = c.market;
      if (c.angle) intake.angle = c.angle;
      if (c.audience) intake.audience = c.audience;
      if (c.recap) intake.series_recap = c.recap;
      const row = { ...c, intake };
      return {
        id: c.id, template: c.template, status: c.status, durationSec: c.duration_sec, title: c.title || null, hidden: !!c.hidden_at, createdAt: c.created_at, updatedAt: c.updated_at,
        sourceProjectId: c.source_project_id || null, seriesRootProjectId: c.series_root_project_id || null, intake, category: reelsLib.categoryOf(c),
        reelType: c.template === "local_market_insider" ? (reelsLib.categoryOf(c) === "events" ? "Local Event" : "Local Market Update") : labelFor(c.template),
        selectedTopic: c.topicQuestion ? { question: c.topicQuestion, ...(c.reportOutdated ? { reportOutdated: true } : {}) } : null,
        ...listLib.decorate(row, fam, reel[c.id]),
      };
    }),
  };
}
exports._library = { reelLibrary, activeProjects };

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: { ...headers, "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" }, body: "" };
  const auth = await requireUser(event);
  if (auth.error) return reply(auth.error.status, auth.error.body);
  const userId = auth.user.id;
  if (!am.isEnabledFor(userId)) return reply(404, { error: "Not found" });

  try {
    if (event.httpMethod === "GET") {
      const qs = event.queryStringParameters || {};
      if (qs.schema) {
        return reply(200, {
          templates: gate.ENABLED_TEMPLATES.map((t) => (seriesLib.isSeriesTemplate(t) ? seriesLib.clientSchema(t) : { key: t, ...intakeLib.schemaFor(t) })),
          audiences: intakeLib.AUDIENCES, actions: intakeLib.ACTIONS, eventActions: intakeLib.EVENT_ACTIONS, limits: intakeLib.LIMITS,
          durations: am.DURATIONS, formats: am.FORMATS, voices: am.voicesFor({ customVoice: await hasOwnVoice(userId) }), music: am.MUSIC, wordTargets: Object.fromEntries(Object.keys(am.WORD_TARGETS).map((d) => [d, am.wordTargets(Number(d))])), ...(String(process.env.AGENT_MARKETING_B1_EVIDENCE || "").trim().toLowerCase() === "dev" ? { paceWordsPerSecond: am.PACE_WORDS_PER_SECOND } : {}),
          ...(String(process.env.AGENT_MARKETING_B1_EVIDENCE || "").trim().toLowerCase() === "dev" ? { writerWordTargets: Object.fromEntries(Object.keys(am.WORD_TARGETS).map((d) => [d, am.writerWordTargets(Number(d))])) } : {}),
          attestation: { version: gate.ATTESTATION_VERSION, text: gate.ATTESTATION_TEXT },
          uploadAttestation: { version: mediaLib.UPLOAD_ATTESTATION_VERSION, text: mediaLib.UPLOAD_ATTESTATION_TEXT },
        });
      }
      if (qs.id) {
        const o = await loadOwned(qs.id, userId);
        return o.error || reply(200, { project: forClient(o.row) });
      }
      if (qs.reels) return reply(200, await reelLibrary(userId, qs));
      if (qs.active) return reply(200, await activeProjects(userId));
      const LIST_LIMIT = 60;
      const r = await supabase("GET", "agent_marketing_projects", null, `?user_id=eq.${userId}&select=${PUBLIC_COLS}&order=created_at.desc&limit=${LIST_LIMIT}`);
      const rows = Array.isArray(r.data) ? r.data : [];
      // Nov 29, 2026: a series' counts and episode positions come from its WHOLE family (loaded by the saved root id), never from the visible rows: an older
      // episode can sit outside the newest-60 list, and a hidden one is not shown. Family members that are not in the list are returned too, so a series is complete.
      const listLib = require("./lib/agent-marketing-projects-list-lib");
      const roots = listLib.rootsFor(rows);
      let family = [];
      if (roots.length) {
        const inList = roots.join(",");
        const fr = await supabase("GET", "agent_marketing_projects", null, `?user_id=eq.${userId}&or=(id.in.(${inList}),series_root_project_id.in.(${inList}))&select=${encodeURIComponent("id,template,status,hidden_at,created_at,updated_at,duration_sec,source_project_id,series_root_project_id,title:intake->>publicTitle")}&order=created_at.asc&limit=400`);
        family = Array.isArray(fr.data) ? fr.data : [];
      }
      const have = new Set(rows.map((x) => x.id));
      const outside = family.filter((x) => !have.has(x.id));
      // The newest Reel job per project, so each card can say whether the Reel is being made, done or failed (Oct 27).
      const ids = [...have, ...outside.map((x) => x.id)];
      let jobs = [];
      for (let i = 0; i < ids.length; i += 60) {
        const j = await supabase("GET", "agent_marketing_jobs", null, `?user_id=eq.${userId}&project_id=in.(${ids.slice(i, i + 60).join(",")})&select=project_id,status,created_at&order=created_at.desc&limit=400`);
        jobs = jobs.concat(Array.isArray(j.data) ? j.data : []);
      }
      jobs.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      const reel = listLib.reelStates(jobs);
      const fam = listLib.familyInfo(family, reel);
      const mk = (x) => ({ ...forClient(x), ...listLib.decorate(x, fam, reel[x.id]) });
      const lite = (x) => ({ id: x.id, template: x.template, status: x.status, durationSec: x.duration_sec, title: x.title || null, hidden: !!x.hidden_at, createdAt: x.created_at, updatedAt: x.updated_at, sourceProjectId: x.source_project_id || null, seriesRootProjectId: x.series_root_project_id || null, intake: {}, reelType: (seriesLib.schemaFor(x.template) || {}).label || null, partial: true, ...listLib.decorate({ ...x, intake: { angle: "x" } }, fam, reel[x.id]) });
      return reply(200, { projects: rows.map(mk).concat(outside.map(lite)), truncated: rows.length >= LIST_LIMIT });
    }

    if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
    let b;
    try { b = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid JSON" }); }
    const action = String(b.action || "");

    if (action === "create") {
      const v = am.validateCreate(b, { customVoice: await hasOwnVoice(userId) });
      if (v.error) return reply(400, { error: v.error });
      // Which entry point started a researched piece, so a draft with no topic yet is listed under Local Events (save_intake replaces it later).
      if (v.row.template === "local_market_insider" && b.contentKind === "local_events") v.row.intake = { ...(v.row.intake || {}), content_kind: "local_events" };
      const g = gate.evaluate({ template: v.row.template, payload: { ...b, contentKind: undefined } });
      if (!g.ok) return reply(422, { error: gate.explain(g), gate: gateSummary(g) });
      const ins = await supabase("POST", "agent_marketing_projects", { ...v.row, user_id: userId });
      const row = Array.isArray(ins.data) ? ins.data[0] : null;
      if (ins.status >= 300 || !row) { console.error("agent-marketing create failed:", ins.status, JSON.stringify(ins.data).slice(0, 200)); return reply(500, { error: "Could not start the project" }); }
      // Both formats: the second one is charged here, when the formats are confirmed and before any image is made.
      if ((row.formats || []).length > 1) {
        let paid;
        try { paid = await require("./lib/agent-marketing-charge-lib").charge(userId, row.id, null, ["second_format"]); }
        catch (e) { console.error("agent-marketing second format charge failed:", e.message); paid = { ok: false, status: 502 }; }
        if (!paid.ok) {
          await supabase("DELETE", "agent_marketing_projects", null, `?id=eq.${row.id}&user_id=eq.${userId}`);
          return reply(paid.status, { error: paid.status === 402 ? "The second format costs 1 Image. Add Images, or choose one format." : "Could not process the charge. Please try again." });
        }
      }
      return reply(200, { project: forClient(row) });
    }

    // "Create a follow-up reel" (Nov 28, 2026): one new draft linked to a finished reel of the same subscriber. The server loads the source by id, checks ownership
    // (loadOwned) and that its latest Reel finished, sets the lineage itself, and makes the request safe to retry: the same creationKey returns the same draft.
    if (action === "create_followup") {
      const key = String(b.creationKey || "");
      if (!seriesLib.UUID_RE.test(key)) return reply(400, { error: "Missing or invalid request key" });
      const prior = await supabase("GET", "agent_marketing_projects", null, `?user_id=eq.${userId}&creation_key=eq.${key}&select=*&limit=1`);
      const had = Array.isArray(prior.data) ? prior.data[0] : null;
      if (had) return reply(200, { project: forClient(had), recap: (had.intake && had.intake.series_recap) || null, existing: true });
      const so = await loadOwned(b.sourceId, userId);
      if (so.error) return so.error;
      const src = so.row;
      const jr = await supabase("GET", "agent_marketing_jobs", null, `?user_id=eq.${userId}&project_id=eq.${src.id}&select=status&order=created_at.desc&limit=1`);
      if (!(Array.isArray(jr.data) && jr.data[0] && jr.data[0].status === "done")) return reply(409, { error: "Finish this Reel first. A follow-up starts from a Reel that has been made.", code: "source_not_finished" });
      const rootId = src.series_root_project_id || src.id;
      const er = await supabase("GET", "agent_marketing_projects", null, `?user_id=eq.${userId}&or=(id.eq.${rootId},series_root_project_id.eq.${rootId})&select=id,template,intake,created_at&order=created_at.asc&limit=40`);
      const family = Array.isArray(er.data) ? er.data : [];
      const dj = family.length ? await supabase("GET", "agent_marketing_jobs", null, `?user_id=eq.${userId}&project_id=in.(${family.map((x) => x.id).join(",")})&status=eq.done&select=project_id`) : { data: [] };
      const doneIds = new Set((Array.isArray(dj.data) ? dj.data : []).map((x) => x.project_id));
      const recap = seriesLib.recapOf(src, family.filter((x) => doneIds.has(x.id)));
      const voice = src.voice === "custom" && !(await hasOwnVoice(userId)) ? "ssp_male" : src.voice;   // the voice is checked again; a saved own voice that is gone falls back to SSP Male
      const row = { user_id: userId, template: src.template, duration_sec: src.duration_sec, formats: src.formats, voice, music: src.music || "default", status: "draft", intake: seriesLib.carriedIntake(src.template, src.intake, recap), creation_key: key, ...seriesLib.lineageFor(src) };
      const ins = await supabase("POST", "agent_marketing_projects", row);
      let made = Array.isArray(ins.data) ? ins.data[0] : null;
      if (ins.status >= 300 || !made) {
        // A double click can lose the race to the unique key: hand back the draft the other request made.
        const again = await supabase("GET", "agent_marketing_projects", null, `?user_id=eq.${userId}&creation_key=eq.${key}&select=*&limit=1`);
        made = Array.isArray(again.data) ? again.data[0] : null;
        if (!made) { console.error("agent-marketing create_followup failed:", ins.status, JSON.stringify(ins.data).slice(0, 200)); return reply(500, { error: "Could not start the follow-up" }); }
        return reply(200, { project: forClient(made), recap: (made.intake && made.intake.series_recap) || null, existing: true });
      }
      return reply(200, { project: forClient(made), recap, existing: false });
    }

    // Hiding only tidies the list; it never deletes anything and works on any project, even a finished one.
    if (action === "hide" || action === "unhide") {
      const h = await loadOwned(b.id, userId);
      if (h.error) return h.error;
      const saved = await supabase("PATCH", "agent_marketing_projects", { hidden_at: action === "hide" ? new Date().toISOString() : null }, `?id=eq.${h.row.id}&user_id=eq.${userId}`);
      if (saved.status >= 300) return reply(500, { error: "Could not update the project" });
      return reply(200, { ok: true });
    }
    if (action === "hide_drafts") { // every project that never got past an empty draft
      const saved = await supabase("PATCH", "agent_marketing_projects", { hidden_at: new Date().toISOString() }, `?user_id=eq.${userId}&status=eq.draft&hidden_at=is.null&intake-%3E%3Emarket=is.null&intake-%3E%3Eangle=is.null&intake-%3E%3Eseries_recap=is.null`);
      if (saved.status >= 300) return reply(500, { error: "Could not update the projects" });
      return reply(200, { ok: true, hidden: Array.isArray(saved.data) ? saved.data.length : null });
    }

    if (!["save_intake", "save_narrative", "approve_narrative", "plan", "polish_narrative", "overlay_edit", "overlay_keep", "overlay_apply"].includes(action)) return reply(400, { error: "Unknown action" });
    const o = await loadOwned(b.id, userId);
    if (o.error) return o.error;
    const project = o.row;
    if (am.NOT_EDITABLE_AFTER.includes(project.status)) return reply(409, { error: "This piece is already rendering or finished. Start a new one to change it." });
    // The report behind the selected topic was re-confirmed with a different scope: nothing moves forward under the old one.
    if (project.selected_topic && project.selected_topic.reportOutdated) return reply(409, { error: "You changed the report's confirmation after this topic was chosen. Find topics again and choose one that matches it.", code: "report_changed" });

    // Agent Review Highlights, "Rewrite overlays" (Sam, Nov 28, 2026): the subscriber shortens a replacement, keeps the current overlays, or approves the replacements.
    // Only the overlays move: the approved narration, scene order, images, the client's exact review, the source and the rating are never touched here, and nothing here makes an AI call.
    if (action === "overlay_edit" || action === "overlay_keep" || action === "overlay_apply") {
      const ovLib = require("./lib/agent-marketing-review-overlays-lib"), fitLib = require("./lib/agent-marketing-overlay-fit-lib");
      const approved = project.narrative_approved, working = project.narrative || {}, draft = working.overlayDraft;
      if (project.template !== "agent_review_highlights" || !approved || !approved.reviewOverlays) return reply(409, { error: "There are no overlays to change yet." });
      if (action === "overlay_keep") {
        const saved = await patch(project.id, userId, { narrative: { ...working, overlayDraft: null } });
        return saved ? reply(200, { project: forClient(saved) }) : reply(500, { error: "Could not keep the current overlays" });
      }
      // Shortening works on the replacement draft; when there is none (an approved overlay that doesn't fit) the draft starts as a copy of the approved overlays, with no AI call.
      const seeded = action === "overlay_edit" && !draft ? { status: "ready", forKey: approved.reviewOverlays.forKey, at: new Date().toISOString(), hook: approved.reviewOverlays.hook, value: approved.reviewOverlays.value, emotional: approved.reviewOverlays.emotional, takeaway: approved.reviewOverlays.takeaway, analysis: approved.reviewOverlays.analysis || {} } : null;
      const useDraft = seeded || draft;
      if (!useDraft || useDraft.status !== "ready") return reply(409, { error: "There is no replacement draft to work on. Choose Rewrite overlays first." });
      const labelsOf = (ov) => seriesLib.cardLabels(project.template, project.intake, { ...approved, reviewOverlays: ov });
      const fitOf = async (ov) => { try { return await fitLib.check({ ov, labels: labelsOf(ov), reviewText: project.intake.reviewText, scenes: approved.scenes }); } catch (e) { if (e && e.code === "fit_unavailable") return null; throw e; } };
      if (action === "overlay_edit") {
        let text; try { text = ovLib.checkEdit(String(b.field || ""), b.text); } catch (e) { return reply(400, { error: e.message }); }
        if (ovLib.fieldText(useDraft, String(b.field)) === undefined) return reply(400, { error: "That overlay doesn't exist." });
        const next = ovLib.setField(useDraft, String(b.field), text);
        const fit = await fitOf(next);
        const saved = await patch(project.id, userId, { narrative: { ...working, overlayDraft: { ...next, status: "ready", fit, fitChecked: !!fit, editedAt: new Date().toISOString() } } });
        return saved ? reply(200, { project: forClient(saved) }) : reply(500, { error: "Could not save the change" });
      }
      // overlay_apply: measured again here, so only words that fit every export format can replace an approved overlay.
      const fit = await fitOf(useDraft);
      if (!fit) return reply(503, { error: "The fit check isn't available right now, so nothing was changed. Please try again in a moment." });
      const slots = fitLib.slots(approved.scenes, project.intake.reviewText);
      const m = ovLib.mergeApproved(approved.reviewOverlays, useDraft, fit, slots);
      const line = labelsOf(m.overlays).review.line;
      const merged = { ...m.overlays, fit: await fitOf(m.overlays) };
      const scenes = ovLib.applyToScenes(approved.scenes, merged, project.intake.reviewText, line);
      const nextApproved = { ...approved, reviewOverlays: merged, scenes };
      const saved = await patch(project.id, userId, { narrative_approved: nextApproved, narrative: { ...working, reviewOverlays: merged, scenes: ovLib.applyToScenes(working.scenes || approved.scenes, merged, project.intake.reviewText, line), overlayDraft: null } });
      return saved ? reply(200, { project: forClient(saved), applied: m.applied, kept: m.kept, problems: fit.problems }) : reply(500, { error: "Could not approve the replacements" });
    }

    if (action === "save_intake") {
      // Local Market Insider starts from one of the five researched topics; its figures and sources are on the project, never from the browser.
      if (project.template === "local_market_insider" && !project.selected_topic) return reply(409, { error: "Choose one of the five topics first." });
      const v = intakeLib.validateIntake(project.template, b.intake, { topic: project.selected_topic });
      if (!v.ok) return reply(400, { error: v.errors[0].message, errors: v.errors });
      const g = gate.evaluate({ template: project.template, payload: b.intake, intake: v.clean });
      if (!g.ok) return reply(422, { error: gate.explain(g), gate: gateSummary(g) });
      // The series recap is set by the server when a follow-up is created; the browser can neither add nor change it.
      if (project.intake && project.intake.series_recap) v.clean.series_recap = project.intake.series_recap;
      // New facts mean any earlier script is stale: keep it as a draft, drop back to "draft", never touch narrative_approved.
      const saved = await patch(project.id, userId, { intake: v.clean, angle: v.clean.angle || null, status: "draft", gate_version: g.version, gate_result: gateSummary(g) });
      if (!saved) return reply(500, { error: "Could not save your answers" });
      return reply(200, { project: forClient(saved), needsInput: v.needsInput, gate: gateSummary(g) });
    }

    if (action === "save_narrative") {
      if (!am.intakeReady(project)) return reply(409, { error: "Answer the intake questions first." });
      const v = am.validateNarrative(b.narrative, project.duration_sec, { writer: am.isWriterScript(project) });
      if (v.error) return reply(400, { error: v.error });
      am.attachNotice(project, v.narrative); // a script edit must never drop the required notice (on-screen overlay, never spoken)
      const g = gate.evaluate(am.gateInputFor(await withGateEvidence(project), v.narrative, "edited"));
      if (!g.ok) return reply(422, { error: gate.explain(g), gate: gateSummary(g) });
      // Keep what the planner produced (scene plan, photo shopping list, claims to verify, planning counters) and replace only
      // what the agent edited. If the words changed, the scene excerpts no longer match them: flag that for the next step.
      const prev = project.narrative && typeof project.narrative === "object" ? project.narrative : {};
      let clientScenes = v.narrative.scenes && v.narrative.scenes.length ? v.narrative.scenes : (prev.scenes || []);
      // The scene text follows the agent's wording: re-matched here, so an edited script never leaves the scenes one word off.
      const aligned = require("./lib/agent-marketing-timing-lib").realignScenes(clientScenes, v.narrative.narrationTagged);
      clientScenes = aligned.scenes;
      // Nov 14, 2026 (Sam, Option 2 beta; article-led switch only): the scenes belong to the narration they were planned for. When the words no longer match,
      // the AI plan's angle, claims and hook are dropped (they describe the discarded script) and the scenes are rebuilt from the approved words at render time.
      const articleLed = require("./lib/agent-marketing-b1-evidence-lib").enabled() && project.template === "local_market_insider";
      const scenesFor = prev.scenesFor || (articleLed && prev.narrationTagged && Array.isArray(prev.scenes) && prev.scenes.length ? am.narrationKey(prev.narrationTagged) : undefined);
      const changed = articleLed && !!scenesFor && am.narrationKey(v.narrative.narrationTagged) !== scenesFor;
      const narrative = {
        editorialAngle: changed ? "" : prev.editorialAngle, hook: changed ? (v.narrative.captionText.split(/(?<=[.!?\u2026])\s+/)[0] || "") : prev.hook, claimsToVerify: changed ? [] : prev.claimsToVerify, missingAgentInputs: prev.missingAgentInputs,
        attempts: prev.attempts, intakeHash: prev.intakeHash, lengthDiagnostics: prev.lengthDiagnostics,
        // Nov 15, 2026: the complete-source Writer's mark, its untouched first draft and its stored input/output survive every edit of the script.
        ...(prev.engine ? { engine: prev.engine, model: prev.model, promptVersion: prev.promptVersion, writerDraft: prev.writerDraft, writerRecord: prev.writerRecord, polishRecords: prev.polishRecords } : {}),
        ...(articleLed && scenesFor ? { scenesFor } : {}),
        ...v.narrative, scenes: clientScenes,
        // The opening headline: the subscriber's edit (blank clears it), otherwise the one already there.
        screenTitle: typeof (b.narrative && b.narrative.screenTitle) === "string" ? require("./lib/agent-marketing-headline-lib").clean(b.narrative.screenTitle).slice(0, 70) : prev.screenTitle,
        pronunciations: Array.isArray(b.narrative && b.narrative.pronunciations) ? require("./lib/agent-marketing-timing-lib").cleanPronunciations(b.narrative.pronunciations) : (prev.pronunciations || []), cta: v.narrative.cta || prev.cta || null,
        scenesStale: changed,
        source: "edited", status: "ready", savedAt: new Date().toISOString(),
      };
      am.attachNotice(project, narrative); // again, now that the scenes are in place: the notice bars (opening and closing) and the article credit follow the scenes, never the client
      const saved = await patch(project.id, userId, { narrative, status: "narrative_ready", gate_version: g.version, gate_result: gateSummary(g) });
      if (!saved) return reply(500, { error: "Could not save the script" });
      return reply(200, { project: forClient(saved), warnings: v.warnings, gate: gateSummary(g) });
    }

    if (action === "plan") {
      // The pre-planning checks (intake, topic, one call per set of answers, attempts) are shared with the development script mode.
      if (!am.intakeReady(project)) return reply(409, { error: "Answer the intake questions first." });
      if (project.template === "local_market_insider" && !project.selected_topic) return reply(409, { error: "Choose one of the five topics first." });
      if (!process.env.ANTHROPIC_API_KEY || !process.env.INTERNAL_API_KEY) return reply(500, { error: "Planning is not configured." });
      const ps = require("./lib/agent-marketing-plan-run-lib").planStart(project);
      if (ps.error) return reply(ps.error.status, { error: ps.error.message });
      const { stub, hash } = ps;
      const saved = await patch(project.id, userId, { narrative: stub });
      if (!saved) return reply(500, { error: "Could not start planning" });
      const siteUrl = selfBase(event, process.env.URL || `https://${event.headers && event.headers.host}`);
      try {
        await fetch(`${siteUrl}/.netlify/functions/agent-marketing-plan-background`, {
          method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "x-internal-key": require("./lib/internal-call-lib").internalKey(`${siteUrl}/.netlify/functions/agent-marketing-plan-background`) },
          body: JSON.stringify({ projectId: project.id, owner: userId }),
        });
      } catch (e) {
        console.error("agent-marketing plan dispatch failed:", e.message);
        await patch(project.id, userId, { narrative: { status: "error", error: "Planning failed to start.", attempts: stub.attempts, intakeHash: hash } });
        return reply(502, { error: "Planning failed to start. Please try again." });
      }
      return reply(202, { project: forClient(saved) });
    }

    if (action === "polish_narrative") {
      // Nov 15, 2026 (Sam): the OPTIONAL revision call, made only when the subscriber asks for it. It returns a proposal; nothing is saved or approved until the subscriber saves it.
      const prevN = project.narrative && typeof project.narrative === "object" ? project.narrative : null;
      if (!prevN || prevN.engine !== am.WRITER_ENGINE || !prevN.narrationTagged) return reply(409, { error: "There is no script to revise yet." });
      if (!process.env.ANTHROPIC_API_KEY) return reply(500, { error: "Revising is not configured." });
      const done = Array.isArray(prevN.polishRecords) ? prevN.polishRecords : [];
      if (done.length >= MAX_POLISHES) return reply(429, { error: "This script has used all of its revision requests. You can still edit it yourself.", code: "polish_limit" });
      const current = typeof (b.narrationTagged) === "string" && b.narrationTagged.trim() ? b.narrationTagged : prevN.narrationTagged;
      const writerLib = require("./lib/agent-marketing-writer-lib");
      let out;
      try { out = await writerLib.polish({ project, narration: current, request: b.request, anthropicKey: process.env.ANTHROPIC_API_KEY, env: process.env }); }
      catch (e) { console.error("agent-marketing polish failed:", e.message); return reply(502, { error: "The revision could not be written. Your script is unchanged. Please try again." }); }
      const rec = { at: new Date().toISOString(), request: String(b.request || "").slice(0, 600), system: out.input.system, user: out.input.user, reply: out.reply, usage: out.usage };
      await patch(project.id, userId, { narrative: { ...prevN, polishRecords: done.concat(rec) } });
      return reply(200, { polished: { narration: out.narration, words: out.words } });
    }

    // approve_narrative
    const n = project.narrative;
    if (!n || !n.narrationTagged) return reply(409, { error: "There is no script to approve yet." });
    // A script written for another topic or other answers must not be approved for this one (its numbers would have no source here).
    if (project.template === "local_market_insider" && project.selected_topic && n.intakeHash && n.intakeHash !== planLib.intakeHash(project.intake, project.selected_topic)) {
      return reply(409, { error: "This script was written for a different topic or different answers. Write a new script for the topic you chose, then approve it.", code: "script_stale" });
    }
    if (seriesLib.isSeriesTemplate(project.template) && n.intakeHash && n.intakeHash !== planLib.intakeHash(project.intake, null, project.template)) {
      return reply(409, { error: "This script was written for different answers. Write a new script for your current answers, then approve it.", code: "script_stale" });
    }
    am.attachNotice(project, n); // scripts saved before the notice was kept still carry it
    // Nov 12, 2026 (Sam): word count guides the writer; it never blocks approval. A script over its recommended range is approved as written (the page shows an advisory).
    // Development only: an Article-Led script is approved only while its topic's checked evidence is attached and valid.
    const gateProject = await withGateEvidence(project);
    const blockedWhy = evidenceBlocked(gateProject);
    if (blockedWhy) return reply(409, { error: "This script can't be approved because the article evidence for this topic is missing or no longer valid. Write the script again.", code: "evidence_blocked" });
    const g = gate.evaluate(am.gateInputFor(gateProject, n, n.source === "claude" ? "claude" : "edited"));
    if (!g.ok) return reply(422, { error: gate.explain(g), gate: gateSummary(g) });
    const now = new Date().toISOString();
    const saved = await patch(project.id, userId, { narrative_approved: { ...n, approvedAt: now, gateVersion: g.version }, narrative_approved_at: now, status: "narrative_approved", gate_version: g.version, gate_result: gateSummary(g) });
    if (!saved) return reply(500, { error: "Could not approve the script" });
    return reply(200, { project: forClient(saved), gate: gateSummary(g) });
  } catch (e) {
    console.error("agent-marketing-project error:", e.message);
    return reply(500, { error: "Something went wrong. Please try again." });
  }
};

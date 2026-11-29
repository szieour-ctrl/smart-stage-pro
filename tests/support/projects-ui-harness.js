// Builds a standalone page from the REAL My Projects code in agent-marketing.html (markup, styles, list functions) with the network, router and
// project actions stubbed, so a headless browser can test the tabs, cards, series and keyboard behaviour and take screenshots.
const fs = require("fs"), path = require("path");
const L = require("../../netlify/functions/lib/agent-marketing-projects-list-lib");

const html = fs.readFileSync(path.join(__dirname, "..", "..", "agent-marketing.html"), "utf8");
const between = (a, b) => { const i = html.indexOf(a); const j = html.indexOf(b, i); if (i < 0 || j < 0) throw new Error("marker not found: " + a); return html.slice(i, j); };

/** rows: [{ id, template, status, title, intake, hidden, source, root, created, updated, dur, job, topicKind }] → what GET /agent-marketing-project returns. */
function serverList(rows, opts) {
  const rootOf = (r) => r.root || r.id;
  const family = rows.filter((r) => r.template !== "local_market_insider").map((r) => ({ id: r.id, template: r.template, hidden_at: r.hidden ? "x" : null, created_at: r.created, source_project_id: r.source || null, series_root_project_id: r.root || null, title: r.title || null }));
  const reel = L.reelStates(rows.filter((r) => r.job).map((r) => ({ project_id: r.id, status: r.job })));
  const fam = L.familyInfo(family, reel);
  const label = { meet_your_agent: "Meet Your Agent", your_buyer_advantage: "Your Buyer Advantage", why_list_with_me: "Why List With Me", agent_review_highlights: "Agent Review Highlights", new_construction_specialist: "New Construction Specialist", my_proven_process: "My Proven Process", active_adult_55_specialist: "55+ Active Adult Specialist" };
  const projects = rows.map((r) => {
    const row = { id: r.id, status: r.status, intake: r.intake || {} };
    return { id: r.id, template: r.template, status: r.status, title: r.title || null, intake: r.intake || {}, durationSec: r.dur || 45, hidden: !!r.hidden, createdAt: r.created, updatedAt: r.updated || r.created, sourceProjectId: r.source || null, seriesRootProjectId: r.root || null,
      reelType: r.template === "local_market_insider" ? (r.topicKind === "event" ? "Local Event" : "Local Market Update") : label[r.template], selectedTopic: r.topic ? { question: "q" } : null, ...(r.outside ? { partial: true, intake: {} } : {}), ...L.decorate(row, fam, reel[r.id]) };
  });
  return { projects, truncated: !!(opts && opts.truncated) };
}

function build(list, opts) {
  const css = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>"));
  const section = between('    <section class="panel hidden" id="stepProjects">', "    <!-- 1. Setup -->").replace('panel hidden"', 'panel"');
  const stageFns = between("  function stage(pp) {", "  function tplSchema(key)");
  const pj = between("  // ── My Projects (Nov 29, 2026)", "  // ── My photos: headshot intake");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body>
<div class="banner">Smart Stage PRO Plus · Agent Marketing · <b>Private beta</b></div>
<main class="stage"><header class="app-header"><div class="app-title">Agent <em>Marketing</em> · My Projects</div><span><button class="link-btn" id="myPhotosBtn" type="button">My photos</button> <button class="link-btn" id="myVoiceBtn" type="button">My voice</button> <button class="link-btn" id="myProjectsBtn" type="button">My projects</button></span></header>
${section}<div id="steps"></div>
<div id="stepSetup" class="panel hidden"><div id="tplWrap" class="hidden"><div id="tplChoices" class="choices row">${["local_market_insider", "meet_your_agent", "your_buyer_advantage", "why_list_with_me", "my_proven_process", "new_construction_specialist", "active_adult_55_specialist", "agent_review_highlights"].map((k) => `<label class="choice"><input type="radio" name="tpl" value="${k}"${k === "local_market_insider" ? " checked" : ""}><span>${k}</span></label>`).join("")}</div></div></div></main>
<script>
var state = { project: null }; window.__calls = [];
function $(id) { return document.getElementById(id); }
function esc(x) { return String(x == null ? "" : x).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
var DATA = ${JSON.stringify(list)};
async function api(method, qs, body) {
  if (method === "GET" && !qs) return { ok: true, json: DATA };
  window.__calls.push({ method: method, qs: qs, body: body || null });
  if (method === "GET") return { ok: true, json: { project: { id: String(qs).slice(4), template: "meet_your_agent", intake: {}, status: "draft" } } };
  if (body && (body.action === "hide" || body.action === "unhide")) { DATA.projects.forEach(function (p) { if (p.id === body.id) p.hidden = body.action === "hide"; }); }
  return { ok: true, json: {} };
}
function show(ids) { var tt = document.querySelector(".app-title"); if (tt) tt.innerHTML = ids.indexOf("stepProjects") >= 0 ? "Agent <em>Marketing</em> · My Projects" : "Agent <em>Marketing</em> · Local Market Insider"; window.__shown = ids; }
function setProject(p) { state.project = p; window.__calls.push({ setProject: p && p.id }); }
function go(n) { window.__calls.push({ go: n }); if (n === 1) { $("stepSetup").classList.remove("hidden"); $("stepProjects").classList.add("hidden"); } }
function createFollowup(id, btn) { window.__calls.push({ followup: id }); }
${stageFns}
${pj}
showProjects();
</script></body></html>`;
}
module.exports = { build, serverList };

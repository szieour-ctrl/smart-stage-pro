// agent-marketing-projects-list-lib.js — what each My Projects card needs to know about its series (Sam, Nov 29, 2026).
//
// The list endpoint returns only the newest projects, so a series' counts and episode positions cannot be read from the visible rows: an older
// episode may be outside the list, and a hidden one is not shown. The endpoint therefore loads each series' WHOLE family by its saved root project id
// and this file derives, from that family:
//   episode          1-based position by creation order, counting every member (hidden ones included) so a position never changes when something is hidden
//   seriesFinished   members that are shown (not hidden) and whose newest render finished
//   seriesDrafts     members that are shown and not finished
//   sourceTitle / sourceEpisode   the episode the subscriber actually chose (source_project_id), which need not be the one before
// A project belongs to a series when its family has more than one member. Everything is keyed by the saved ids; no title or template is guessed.

const LOCAL = "local_market_insider";
const rootOf = (x) => x.series_root_project_id || x.id;

/** Newest job per project → "done" | "failed" | "making" (jobs are newest first). */
function reelStates(jobs) {
  const out = {};
  (jobs || []).forEach((j) => { if (j && !out[j.project_id]) out[j.project_id] = j.status === "done" ? "done" : j.status === "error" ? "failed" : "making"; });
  return out;
}

/** The roots whose families the list needs: every branding project's root. Local Market Insider projects are never in a series. */
function rootsFor(rows) {
  return [...new Set((rows || []).filter((x) => x && x.template && x.template !== LOCAL).map(rootOf))];
}

/**
 * familyInfo(family, reel) → { byId: { [id]: { root, episode, total } }, groups: { [root]: { members:[…], finished, drafts, total } } }
 *   family  rows: { id, template, hidden_at, created_at, source_project_id, series_root_project_id, title }
 *   reel    { [projectId]: "done"|"failed"|"making" }
 */
function familyInfo(family, reel) {
  const byRoot = {};
  (family || []).forEach((x) => { (byRoot[rootOf(x)] = byRoot[rootOf(x)] || []).push(x); });
  const byId = {}, groups = {};
  Object.keys(byRoot).forEach((root) => {
    const members = byRoot[root].slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
    const pos = {}; members.forEach((m, i) => { pos[m.id] = i + 1; });
    const shown = members.filter((m) => !m.hidden_at);
    const finished = shown.filter((m) => (reel || {})[m.id] === "done").length;
    const rootRow = members.find((m) => m.id === root) || members[0];
    groups[root] = { root, title: (rootRow && rootRow.title) || null, template: rootRow && rootRow.template, total: members.length, shown: shown.length, finished, drafts: shown.length - finished, members };
    members.forEach((m) => {
      const src = m.source_project_id ? members.find((y) => y.id === m.source_project_id) : null;
      byId[m.id] = { root, episode: pos[m.id], total: members.length, sourceId: src ? src.id : null, sourceTitle: src ? (src.title || null) : null, sourceTemplate: src ? src.template : null, sourceEpisode: src ? pos[src.id] : null };
    });
  });
  return { byId, groups };
}

/** An empty draft is the same thing the "Hide empty drafts" action hides: a draft with no market, no angle and no series recap. */
function isEmptyDraft(row, reel) {
  const i = (row && row.intake) || {};
  return !!row && row.status === "draft" && !i.market && !i.angle && !i.series_recap && !reel;
}

/** The fields the page adds to each project row. */
function decorate(row, fam, reel) {
  const f = (fam && fam.byId[row.id]) || null;
  const g = f ? fam.groups[f.root] : null;
  const inSeries = !!(g && g.total > 1);
  return {
    reel: reel || null,
    followupEligible: reel === "done",
    emptyDraft: isEmptyDraft(row, reel),
    series: inSeries ? { rootId: g.root, title: g.title, template: g.template, episode: f.episode, total: g.total, shown: g.shown, finished: g.finished, drafts: g.drafts, sourceId: f.sourceId, sourceTitle: f.sourceTitle, sourceEpisode: f.sourceEpisode } : null,
    episodeCount: inSeries ? g.total : 1,
  };
}

module.exports = { LOCAL, rootOf, reelStates, rootsFor, familyInfo, isEmptyDraft, decorate };

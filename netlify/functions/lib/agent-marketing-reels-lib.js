// agent-marketing-reels-lib.js — UX-001 Phase 5: the My Projects workspace and the My Reels library (Dec 24, 2026).
// Pure functions over the existing project and job rows. Nothing is stored or copied here: the projects and jobs are the source of truth.

const finalsLib = require("./agent-marketing-finals-lib");
const listLib = require("./agent-marketing-projects-list-lib");

const CATEGORIES = ["market", "events", "branding"];
const PAGE = 24;
const DRAFT_DAYS = 7;   // rendered videos sit in the 7-day draft area of storage

/** market | events | branding, from the template and (for researched pieces) the chosen topic or the entry point that started it. */
function categoryOf(row) {
  if (row.template && row.template !== listLib.LOCAL) return "branding";
  if (row.topicKind) return row.topicKind === "local_events" || row.topicEvent ? "events" : "market";
  if (row.topicEvent) return "events";
  return row.contentKind === "local_events" ? "events" : "market";
}

/** Newest finished job per project (jobs may arrive in any order). */
function finishedJobs(jobs) {
  const out = {};
  (jobs || []).forEach((j) => { if (j && j.status === "done" && (!out[j.project_id] || String(j.updated_at) > String(out[j.project_id].updated_at))) out[j.project_id] = j; });
  return out;
}

const lower = (v) => String(v == null ? "" : v).toLowerCase();

/**
 * entries(rows, done, family, labelFor) → newest-first library entries.
 *   { type: "reel", item } or { type: "series", rootId, title, completedAt, episodes: [item…] in episode order }
 * A branding series groups once two of its episodes are finished; a single finished episode stays a normal card that names its series.
 */
function entries(rows, done, family, labelFor) {
  const fam = listLib.familyInfo(family, {});
  const items = (rows || []).filter((r) => done[r.id] && !r.hidden_at).map((r) => {
    const job = done[r.id], f = fam.byId[r.id], g = f ? fam.groups[f.root] : null, category = categoryOf(r);
    const series = category === "branding" && g && g.total > 1 ? { rootId: g.root, title: g.title || labelFor(g.template), episode: f.episode } : null;
    const location = category === "branding" ? null : (r.market || null);
    const title = r.title || (location ? location + (category === "events" ? " local event" : " market update") : labelFor(r.template));
    return { id: r.id, jobId: job.id, category, title, label: labelFor(r.template), location, series, completedAt: job.updated_at || job.created_at, formats: job.formats || [], keys: Object.values(finalsLib.keysFor(job)), followup: category === "branding" && !!r.latestDone };
  });
  const groups = {}, out = [];
  items.forEach((i) => { if (i.series) (groups[i.series.rootId] = groups[i.series.rootId] || []).push(i); else out.push({ type: "reel", completedAt: i.completedAt, item: i }); });
  Object.keys(groups).forEach((root) => {
    const eps = groups[root].sort((a, b) => a.series.episode - b.series.episode);
    const newest = eps.reduce((m, i) => (String(i.completedAt) > m ? String(i.completedAt) : m), "");
    if (eps.length < 2) out.push({ type: "reel", completedAt: newest, item: eps[0] });
    else out.push({ type: "series", rootId: root, title: eps[0].series.title, completedAt: newest, episodes: eps });
  });
  return out.sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)));
}

const itemsOf = (e) => (e.type === "series" ? e.episodes : [e.item]);

/** Filter by category and search words over the whole collection, then take one page. Counts are of Reels, not of cards. */
function page(all, { view, q, offset, limit } = {}) {
  const words = lower(q).split(/\s+/).filter(Boolean);
  const matches = (e) => !words.length || itemsOf(e).some((i) => { const hay = lower([i.title, i.label, i.location, i.series && i.series.title].join(" ")); return words.every((w) => hay.includes(w)); });
  const found = all.filter(matches);
  const counts = { all: 0, market: 0, events: 0, branding: 0 };
  found.forEach((e) => itemsOf(e).forEach((i) => { counts.all++; counts[i.category]++; }));
  const chosen = CATEGORIES.includes(view) ? found.filter((e) => itemsOf(e)[0].category === view) : found;
  const from = Math.max(0, Math.floor(Number(offset) || 0)), size = Math.min(48, Math.max(1, Math.floor(Number(limit) || PAGE)));
  return { entries: chosen.slice(from, from + size), total: chosen.length, nextOffset: from + size < chosen.length ? from + size : null, counts };
}

/** Is the rendered file still there? The storage answer wins; when storage can't say, only a render younger than the draft lifetime counts. */
async function available(item, head, now = Date.now()) {
  if (!item.keys.length) return false;
  for (const key of item.keys) {
    try { await head(key); return true; } catch (e) {
      if (e && (e.name === "NotFound" || e.name === "NoSuchKey")) continue;
      if (finalsLib.isFinal(key)) return true;   // a permanent copy does not age out
      return now - Date.parse(item.completedAt) < DRAFT_DAYS * 86400000;
    }
  }
  return false;
}

module.exports = { CATEGORIES, PAGE, DRAFT_DAYS, categoryOf, finishedJobs, entries, itemsOf, page, available };

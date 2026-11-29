const test = require("node:test");
const assert = require("node:assert");
const L = require("../netlify/functions/lib/agent-marketing-projects-list-lib");

const fam = [
  { id: "r", template: "meet_your_agent", created_at: "2026-11-28T10:00:00Z", title: "Meet Your Agent" },
  { id: "e2", template: "meet_your_agent", created_at: "2026-11-28T11:00:00Z", source_project_id: "r", series_root_project_id: "r", title: "How I Work" },
  { id: "e3", template: "meet_your_agent", created_at: "2026-11-28T12:00:00Z", source_project_id: "e2", series_root_project_id: "r", title: "For My Clients" },
  { id: "e4", template: "meet_your_agent", created_at: "2026-11-29T09:00:00Z", source_project_id: "e2", series_root_project_id: "r", title: null },
];
const reel = { r: "done", e2: "done", e3: "done" };

test("episode positions, counts and the chosen source come from the whole family", () => {
  const info = L.familyInfo(fam, reel);
  assert.strictEqual(info.byId.e4.episode, 4);
  assert.strictEqual(info.byId.e4.sourceTitle, "How I Work", "episode 4 was made from episode 2, not episode 3");
  assert.strictEqual(info.byId.e4.sourceEpisode, 2);
  const g = info.groups.r;
  assert.deepStrictEqual([g.finished, g.drafts, g.total], [3, 1, 4]);
});

test("hiding an episode changes the counts but never the positions", () => {
  const hidden = fam.map((x) => (x.id === "e3" ? { ...x, hidden_at: "2026-11-29T10:00:00Z" } : x));
  const info = L.familyInfo(hidden, reel);
  assert.strictEqual(info.byId.e4.episode, 4);
  assert.deepStrictEqual([info.groups.r.finished, info.groups.r.drafts, info.groups.r.total], [2, 1, 4]);
});

test("an older episode outside the visible list still counts: the family is what is read", () => {
  // the list only held e4; the family query supplied the rest
  const rows = [{ id: "e4", template: "meet_your_agent", series_root_project_id: "r" }];
  assert.deepStrictEqual(L.rootsFor(rows), ["r"]);
  const d = L.decorate({ id: "e4", status: "draft", intake: { angle: "how" } }, L.familyInfo(fam, reel), undefined);
  assert.strictEqual(d.series.episode, 4);
  assert.strictEqual(d.series.finished, 3);
  assert.strictEqual(d.episodeCount, 4);
});

test("a project alone in its family is standalone; Local Market Insider never joins a series", () => {
  const solo = [{ id: "s", template: "your_buyer_advantage", created_at: "2026-11-28T10:00:00Z" }];
  const d = L.decorate({ id: "s", status: "narrative_approved", intake: {} }, L.familyInfo(solo, { s: "done" }), "done");
  assert.strictEqual(d.series, null);
  assert.deepStrictEqual(L.rootsFor([{ id: "m", template: "local_market_insider" }]), []);
});

test("newest job decides the state; empty drafts match what 'Hide empty drafts' hides", () => {
  assert.deepStrictEqual(L.reelStates([{ project_id: "a", status: "error" }, { project_id: "a", status: "done" }, { project_id: "b", status: "queued" }]), { a: "failed", b: "making" });
  assert.strictEqual(L.isEmptyDraft({ status: "draft", intake: {} }, null), true);
  assert.strictEqual(L.isEmptyDraft({ status: "draft", intake: { series_recap: {} } }, null), false, "a follow-up draft is not empty");
  assert.strictEqual(L.isEmptyDraft({ status: "draft", intake: { market: "Roseville" } }, null), false);
});

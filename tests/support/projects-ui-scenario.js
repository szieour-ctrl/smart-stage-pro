const { serverList } = require("./projects-ui-harness.js");
const T = (d, h = 10) => `2026-11-${d}T${String(h).padStart(2, "0")}:00:00Z`;
const rows = [
  { id: "e4", template: "meet_your_agent", status: "draft", title: "What Construction Taught Me", intake: { audience: "Clients", series_recap: { t: 1 } }, source: "e2", root: "r", created: T(29, 9) },
  { id: "bad", template: "why_list_with_me", status: "images", title: "Why List With Me", intake: { angle: "strategy", audience: "Sellers" }, job: "error", created: T(28, 22) },
  { id: "yba", template: "your_buyer_advantage", status: "narrative_approved", title: "Your Buyer Advantage", intake: { angle: "introduce", audience: "Buyers" }, created: T(28, 21) },
  { id: "bp", template: "your_buyer_advantage", status: "narrative_approved", title: "Buyer Pitfalls: Inspections", intake: { angle: "pitfall", audience: "Buyers" }, job: "done", created: T(28, 20) },
  { id: "e3", template: "meet_your_agent", status: "narrative_approved", title: "For My Clients", intake: { angle: "client", audience: "Clients" }, job: "done", source: "e2", root: "r", created: T(28, 14) },
  { id: "e2", template: "meet_your_agent", status: "images", title: "How I Work", intake: { angle: "how", audience: "Clients" }, job: "done", source: "r", root: "r", created: T(28, 12) },
  { id: "r", template: "meet_your_agent", status: "narrative_approved", title: "Meet Your Agent", intake: { angle: "introduce", audience: "Clients" }, job: "done", created: T(28, 10) },
  { id: "d1", template: "agent_review_highlights", status: "draft", intake: {}, created: T(29, 7) },
  { id: "d2", template: "new_construction_specialist", status: "draft", intake: {}, created: T(29, 6) },
  { id: "hid", template: "my_proven_process", status: "narrative_approved", title: "My Proven Process", intake: { angle: "overview", audience: "x" }, job: "done", hidden: true, created: T(27) },
  { id: "m1", template: "local_market_insider", status: "draft", intake: { market: "Crocker Ranch" }, created: T(28, 9) },
  { id: "m2", template: "local_market_insider", status: "images", intake: { market: "Roseville, CA" }, topic: 1, job: "done", created: T(27, 9) },
  { id: "m3", template: "local_market_insider", status: "images", intake: { market: "Roseville, CA" }, topic: 1, topicKind: "event", job: "done", created: T(26, 9) },
];
module.exports = { rows, list: () => serverList(rows) };

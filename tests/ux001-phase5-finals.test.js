const test = require("node:test");
const assert = require("node:assert");
const f = require("../netlify/functions/lib/agent-marketing-finals-lib");
const { available } = require("../netlify/functions/lib/agent-marketing-reels-lib");
const { run } = require("../netlify/functions/agent-marketing-preserve");

const draft = (j, fmt) => `smart-stage-reel-drafts/agent-marketing/${j}/${fmt}_1.mp4`;
const job = (id, at, fmts = ["9x16", "16x9"], x = {}) => ({ id, project_id: "p1", status: "done", updated_at: at, result: { keys: Object.fromEntries(fmts.map((m) => [m, draft(id, m)])), checks: { a: 1 } }, ...x });

// A small stand-in for the tables and for S3.
function world(jobs, files = new Set(jobs.flatMap((j) => Object.values((j.result && j.result.keys) || {}))), { owner = "u1" } = {}) {
  const log = { copies: [], retired: [] };
  const db = async (method, table, body, query = "") => {
    if (table === "agent_marketing_projects") return { status: 200, data: [{ user_id: owner }] };
    assert.strictEqual(table, "agent_marketing_jobs");
    const id = (/[?&]id=eq\.([^&]+)/.exec(query) || [])[1];
    if (method === "PATCH") { Object.assign(jobs.find((j) => j.id === id), JSON.parse(JSON.stringify(body))); return { status: 204 }; }
    if (query.includes("status=eq.rendering")) return { status: 200, data: jobs.filter((j) => j.status === "rendering") };
    if (query.includes("preservedAt=is.null")) return { status: 200, data: jobs.filter((j) => j.status === "done" && !j.result.preservedAt).map((j) => ({ ...j })) };
    return { status: 200, data: jobs.filter((j) => j.project_id === "p1" && j.status === "done").map((j) => ({ user_id: "u1", created_at: j.updated_at, ...j })) };
  };
  const store = {
    async copy(src, dest) { if (!files.has(src)) { const e = new Error("gone"); e.name = "NoSuchKey"; throw e; } log.copies.push([src, dest]); files.add(dest); },
    async head(key) { return { size: 1000, etag: '"a"' }; },
    async start() { return Buffer.from("\0\0\0 ftypisom", "latin1"); },
    async retire(key) { log.retired.push(key); },
  };
  return { db, store, log, files, jobs };
}

test("both formats are copied once into a private permanent area, and opening again copies nothing", async () => {
  const w = world([job("j1", "2026-12-01")]);
  await f.preserve(w.jobs[0], w);
  await f.preserve(w.jobs[0], w);
  assert.deepStrictEqual(w.log.copies.map((c) => c[1]), ["smart-stage-reel-finals/agent-marketing/p1/9x16.mp4", "smart-stage-reel-finals/agent-marketing/p1/16x9.mp4"]);
  assert.strictEqual(f.keysFor(w.jobs[0])["9x16"], "smart-stage-reel-finals/agent-marketing/p1/9x16.mp4");
  assert.deepStrictEqual(w.jobs[0].result.checks, { a: 1 });
  assert.ok(w.jobs[0].result.preservedAt);
});

test("a re-render replaces that format; the other format keeps its own latest render", async () => {
  const w = world([job("j1", "2026-12-01"), job("j2", "2026-12-02", ["9x16"])]);
  await f.preserve(w.jobs[0], w);
  assert.deepStrictEqual(w.log.copies, [[draft("j1", "16x9"), "smart-stage-reel-finals/agent-marketing/p1/16x9.mp4"]]);
  await f.preserve(w.jobs[1], w);
  assert.deepStrictEqual(w.log.copies[1], [draft("j2", "9x16"), "smart-stage-reel-finals/agent-marketing/p1/9x16.mp4"]);
});

test("an earlier preserved render gives up the format that replaced it and keeps the other", async () => {
  const w = world([job("j1", "2026-12-01")]);
  await f.preserve(w.jobs[0], w);
  w.jobs.push(job("j2", "2026-12-02", ["9x16"])); w.files.add(draft("j2", "9x16"));
  await f.preserve(w.jobs[1], w);
  assert.deepStrictEqual(Object.keys(w.jobs[0].result.finals), ["16x9"]);
});

test("the same job re-rendered serves the new draft until it has been copied over", async () => {
  const w = world([job("j1", "2026-12-01", ["9x16"])]);
  await f.preserve(w.jobs[0], w);
  const again = "smart-stage-reel-drafts/agent-marketing/j1/9x16_2.mp4";
  w.jobs[0].result = { ...w.jobs[0].result, keys: { "9x16": again } }; w.files.add(again);
  assert.strictEqual(f.keysFor(w.jobs[0])["9x16"], again);
  delete w.jobs[0].result.preservedAt;
  await f.preserve(w.jobs[0], w);
  assert.strictEqual(w.log.copies.length, 2);
  assert.ok(f.isFinal(f.keysFor(w.jobs[0])["9x16"]));
});

test("an expired file is recorded as missing and not tried again; another failure is retried", async () => {
  const w = world([job("j1", "2026-12-01")], new Set());
  const x = await f.preserve(w.jobs[0], w);
  assert.strictEqual(x.missing, 2);
  assert.ok(w.jobs[0].result.preservedAt);
  const y = world([job("j3", "2026-12-03")]);
  y.store.copy = async () => { const e = new Error("no"); e.name = "AccessDenied"; throw e; };
  assert.strictEqual((await f.preserve(y.jobs[0], y)).state, "retry");
  assert.ok(!y.jobs[0].result.preservedAt);
});

test("the scheduled job finishes an unwatched render and preserves it", async () => {
  const w = world([{ id: "j9", project_id: "p1", status: "rendering", updated_at: "2026-12-01", result: null }], new Set([draft("j9", "9x16")]));
  const marked = [];
  const out = await run({ db: w.db, store: w.store, status: async () => ({ status: "done", result: { keys: { "9x16": draft("j9", "9x16") } } }), now: Date.parse("2026-12-02"), delivered: async (id) => marked.push(id) });
  assert.deepStrictEqual(out, { finished: 1, checked: 1, copied: 1, missing: 0 });
  assert.deepStrictEqual(marked, ["j9"]); // a Reel finished with the page closed keeps its charge
});

test("a permanent copy stays available however old the Reel is", async () => {
  const fail = async () => { const e = new Error("x"); e.name = "Forbidden"; throw e; };
  assert.strictEqual(await available({ keys: ["smart-stage-reel-finals/agent-marketing/p1/9x16.mp4"], completedAt: "2020-01-01" }, fail), true);
});

test("a copy that does not match, or cannot be read back, does not count", async () => {
  for (const broken of [{ head: async (k) => ({ size: k.includes("finals") ? 999 : 1000, etag: '"a"' }) }, { head: async (k) => ({ size: 1000, etag: k }) }, { start: async () => Buffer.from("<?xml error ?>") }]) {
    const w = world([job("j1", "2026-12-01", ["9x16"])]);
    Object.assign(w.store, broken);
    const x = await f.preserve(w.jobs[0], { ...w, retireAfter: "2026-01-01" });
    assert.strictEqual(x.state, "retry");
    assert.strictEqual(f.keysFor(w.jobs[0])["9x16"], draft("j1", "9x16"));
    assert.strictEqual(w.log.retired.length, 0);
    assert.ok(!w.jobs[0].result.preservedAt);
  }
});

test("another account's render is not copied", async () => {
  const w = world([job("j1", "2026-12-01")], undefined, { owner: "someone-else" });
  assert.strictEqual((await f.preserve(w.jobs[0], w)).state, "blocked");
  assert.strictEqual(w.log.copies.length, 0);
});

test("nothing is marked for expiry until the rules are approved", async () => {
  assert.strictEqual(f.RETIRE_AFTER, null);
  const w = world([job("j1", "2026-12-01"), job("j2", "2026-12-02")]);
  await f.preserve(w.jobs[1], w);
  assert.strictEqual(w.log.retired.length, 0);
});

test("once approved, only drafts made after approval, with a verified permanent copy of that format, are marked", async () => {
  const w = world([job("old", "2026-11-01"), job("j1", "2026-12-02"), job("j2", "2026-12-03", ["9x16"])]);
  await f.preserve(w.jobs[2], { ...w, retireAfter: "2026-12-01" });
  assert.deepStrictEqual(w.log.retired.sort(), [draft("j1", "9x16"), draft("j2", "9x16")]);
});

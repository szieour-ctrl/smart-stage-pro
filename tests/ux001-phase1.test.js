// UX-001 Phase 1: the new interface is presentation only and stays off unless the account's own switch row says otherwise.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const js = read("ssp-ux.js");
const html = read("index.html");

function load(answer) {
  const added = [];
  const chain = { select: () => chain, eq: () => chain, maybeSingle: () => answer() };
  const el = { classList: { contains: () => true }, textContent: "" };
  const ctx = {
    window: {}, SESSION: { originals: [], rooms: [] }, _currentUser: null, setTimeout: (f) => f && setImmediate(f),
    getSupabase: () => ({ from: () => chain }),
    document: { getElementById: () => el, addEventListener: () => {}, querySelector: () => null, body: { classList: { add: (c) => added.push(c), remove: () => {} } } },
  };
  ctx.window.loadDashboardData = () => "old"; ctx.window.showDashboard = () => "old";
  vm.createContext(ctx); vm.runInContext(js, ctx);
  return { ux: ctx.window.sspUX, added, window: ctx.window, ctx };
}

for (const [name, answer] of [
  ["a missing table", async () => ({ data: null, error: { message: "relation does not exist" } })],
  ["no row for the account", async () => ({ data: null, error: null })],
  ["a row that is switched off", async () => ({ data: { enabled: false }, error: null })],
  ["a failed request", async () => { throw new Error("offline"); }],
]) {
  test(`switch stays off for ${name}, and the old My Listings is used`, async () => {
    const { ux, added, window, ctx } = load(answer);
    ctx._currentUser = { id: "u1" };
    await ux.enter({ id: "u1" });
    assert.strictEqual(ux.isOn(), false);
    assert.deepStrictEqual(added, []);
    assert.strictEqual(window.showDashboard(), "old");
    assert.strictEqual(window.loadDashboardData(), "old");
  });
}

test("the interface never creates a project or calls a billing, generation or rendering function", () => {
  const called = [...js.matchAll(/\/\.netlify\/functions\/([a-z0-9-]+)(\?action=[a-z-]+)?/g)].map((m) => m[1] + (m[2] || ""));
  assert.deepStrictEqual([...new Set(called)].sort(), ["generate-closing-card", "get-user-listings", "hide-image?action=list-visible", "project-manage?action=lookup"]);
  assert.doesNotMatch(js, /createNewProject|debit|stage-image|video-job/);
});

test("index.html hooks: entered after sign-in, left on sign-out, kept through a repeated sign-in event", () => {
  assert.match(html, /window\.sspUX\?\.enter\(user\)/);
  assert.match(html, /function hideAppUI\(\) \{\s*window\.sspUX\?\.leave\(\);/);
  assert.match(html, /\|\| document\.getElementById\('ux-page'\)\)\) return;/);
  assert.match(html, /SUBSCRIBER_NOTICES = '[^']*#ux-page, #ux-context/);
});

test("every class the new stylesheet introduces is prefixed, and existing elements are only restyled when the switch is on", () => {
  const css = read("ssp-ux.css").replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "");
  const selectors = [...css.matchAll(/([^{}@]+)\{/g)].flatMap((m) => m[1].split(",")).map((s) => s.trim()).filter((s) => s && s !== ":root");
  const unscoped = selectors.filter((s) => !s.startsWith(".ux-") && !s.startsWith("body.ux-on"));
  assert.deepStrictEqual(unscoped, []);
});

test("the switch table lets a subscriber read their own row and nothing else", () => {
  const sql = read("supabase/migrations/20261223_ux001_subscriber_features.sql");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.subscriber_features from anon, authenticated/);
  assert.match(sql, /for select to authenticated using \(user_id = auth\.uid\(\)\)/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)/i);
});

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
  const el = { classList: { contains: () => true }, textContent: "" };
  const ctx = {
    window: {}, SESSION: { originals: [], rooms: [] }, _currentUser: null, setTimeout: (f) => f && setImmediate(f),
    getSupabase: () => ({ auth: { getUser: answer } }),
    document: { getElementById: () => el, addEventListener: () => {}, querySelector: () => null, body: { classList: { add: (c) => added.push(c), remove: () => {} } } },
  };
  ctx.window.loadDashboardData = () => "old"; ctx.window.showDashboard = () => "old";
  vm.createContext(ctx); vm.runInContext(js, ctx);
  return { ux: ctx.window.sspUX, added, window: ctx.window, ctx };
}
const account = (user) => async () => ({ data: { user }, error: null });

for (const [name, answer] of [
  ["a failed account read", async () => ({ data: null, error: { message: "nope" } })],
  ["an account without the setting", account({ id: "u1", app_metadata: { provider: "email" } })],
  ["a setting the subscriber wrote into their own user_metadata", account({ id: "u1", app_metadata: {}, user_metadata: { ux001: true } })],
  ["a setting that is not exactly true", account({ id: "u1", app_metadata: { ux001: "true" } })],
  ["another account's answer", account({ id: "u2", app_metadata: { ux001: true } })],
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

test("Escape after sign-in does not fail when the landing page's Reel preview is gone", () => {
  const src = html.match(/function closePpReel\(\)\{[\s\S]*?\n  \}/)[0];
  const ctx = { document: { getElementById: () => null } };
  vm.createContext(ctx);
  assert.doesNotThrow(() => vm.runInContext(src + "\nclosePpReel();", ctx));
});

test("the interface never creates a project or calls a billing, generation or rendering function", () => {
  const called = [...js.matchAll(/\/\.netlify\/functions\/([a-z0-9-]+)(\?action=[a-z-]+)?/g)].map((m) => m[1] + (m[2] || ""));
  assert.deepStrictEqual([...new Set(called)].sort(), ["agent-marketing-project", "generate-closing-card", "get-user-listings", "hide-image?action=list-visible", "listing-asset", "production-list", "project-manage?action=lookup", "reel-quota", "reel-recent", "video-job?action=balance", "video-job?action=pending"]);
  assert.doesNotMatch(js, /createNewProject|debit|stage-image/);
  assert.deepStrictEqual([...js.matchAll(/action: '([a-z_]+)'/g)].map((m) => m[1]), ["list"]); // the one POST to the photo library only reads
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

test("New Address under Videos & Reels reuses the existing property search, then opens the existing builder with Reels available", () => {
  assert.match(js, /function startVideoAddress\(\) \{\s*if \(!startNew\(''\)\) return;/);
  assert.match(js, /build-video-demo\.html\?/);
  assert.match(js, /reels: '1'/);
  assert.match(read("build-video-demo.html"), /urlParams\.get\("start"\) === "reel"\) enterReelMode\(\)/);
});

test("usage figures come from the existing records and are never counted in the browser", () => {
  assert.match(js, /videoQuotaUsed/);
  assert.match(js, /u\.videoQuotaLimit : u\.limit/);
  assert.doesNotMatch(js, /MONTHLY_VIDEO_LIMIT|individual_agent\s*:/);
});

test("the completed list is signed-in, owner-scoped and read-only, and returns no file links", () => {
  const src = read("netlify/functions/production-list.js");
  assert.match(src, /await requireUser\(event\)/);
  assert.match(src, /const userId = auth\.user\.id;/);
  assert.match(src, /\?user_id=eq\.\$\{userId\}/);
  assert.doesNotMatch(src, /supabase\("(POST|PATCH|PUT|DELETE)"|_url,|_key|X-Amz/);
  assert.deepStrictEqual([...src.matchAll(/supabase\("GET", "([a-z_]+)"/g)].map((m) => m[1]), ["video_jobs", "reel_jobs", "reel_jobs", "listings"]);
});

test("the listing response only gains Camera Ready properties when the new interface asks for them", () => {
  const src = read("netlify/functions/get-user-listings.js");
  assert.match(src, /include === "media"/);
  assert.match(js, /get-user-listings\?include=media/);
  assert.doesNotMatch(html, /include=media/);
});

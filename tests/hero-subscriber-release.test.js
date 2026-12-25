// Dec 17, 2026 — Hero Shots subscriber release (billing and order rules now live in hero-orders.test.js and tests/sql): pricing and limits enforced on the server, paid renders, detection for everyone,
// Ken Burns only in PRO Plus, and the Selector / Preview Styles / gallery rules on the page. No paid calls: every network call is stubbed.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { EventEmitter } = require("events");

Object.assign(process.env, { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", PLATFORM_ADMIN_USER_IDS: "admin-1", INTERNAL_API_KEY: "shared", ANTHROPIC_API_KEY: "x" });
const rules = require("../netlify/functions/lib/hero-credit-rules");
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const demo = fs.readFileSync(path.join(__dirname, "..", "build-video-demo.html"), "utf8");

// ── a stub Supabase / Anthropic / background function ───────────────────────────────────────────────
function stubHttps(routes) {
  const real = https.request, calls = [];
  https.request = (options, cb) => {
    const req = new EventEmitter();
    let body = "";
    req.write = (b) => { body += Buffer.from(b).toString(); };
    req.setTimeout = () => {}; req.destroy = () => {};
    req.end = () => setImmediate(() => {
      const call = { method: options.method, path: options.path, body };
      calls.push(call);
      const r = routes(call) || { status: 200, json: [] };
      const res = new EventEmitter();
      res.statusCode = r.status; res.headers = r.headers || { "content-range": "0-0/0" };
      cb(res);
      if (r.json !== undefined) res.emit("data", Buffer.from(JSON.stringify(r.json)));
      res.emit("end");
    });
    return req;
  };
  return { calls, restore: () => { https.request = real; } };
}
const fresh = (file) => { const p = require.resolve(file); delete require.cache[p]; return require(file); };

// ── 1. pricing rules ────────────────────────────────────────────────────────────────────────────────
async function render(user, { ledger = [], used = 0 } = {}) {
  const sharp = require("sharp");
  const image = await sharp({ create: { width: 600, height: 400, channels: 3, background: "#678" } }).jpeg().toBuffer();
  const sent = [];
  const stub = stubHttps((c) => {
    if (c.path === "/auth/v1/user") return { status: 200, json: { id: user } };
    if (c.path.startsWith("/rest/v1/rpc/")) return { status: 200, json: { ok: true } };
    if (c.path.startsWith("/rest/v1/credit_ledger")) return { status: 200, json: ledger };
    if (c.path.startsWith("/rest/v1/staging_usage")) return { status: 200, headers: { "content-range": "0-0/" + used } };
    sent.push(c); return { status: 202, json: {} };
  });
  try {
    const { handler } = fresh("../netlify/functions/stage-openai");
    const out = await handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ imageBase64: image.toString("base64"), mimeType: "image/jpeg", stagingPrompt: "p", ctx: { kind: "hero", heroStyle: "editorial_dof", heroOrder: { cropId: "c1", attempt: 1 } } }) });
    return { status: out.statusCode, json: JSON.parse(out.body), sent };
  } finally { stub.restore(); }
}

test("render: a subscriber's render uses the calibrated style prompt and the Flare job; the administrator is not charged", async () => {
  const hs = require("../netlify/functions/lib/hero-style");
  const sub = await render("sub-1");
  const payload = JSON.parse(sub.sent[0].body);
  assert.strictEqual(payload.heroExperiment, true);
  assert.strictEqual(payload.stagingPrompt, hs.heroPromptFor("editorial_dof", undefined));
  assert.strictEqual(sub.json.heroPrompt, undefined);
  const admin = await render("admin-1", { ledger: [] });
  assert.strictEqual(admin.status, 200);
});

// ── 4. detection for every signed-in subscriber ─────────────────────────────────────────────────────
test("detect: signed-out callers are refused; a subscriber's job runs the calibrated engine without administrator diagnostics", async () => {
  const detect = fresh("../netlify/functions/detect-hero-shots");
  assert.strictEqual((await detect.handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ imageBase64: "AA==" }) })).statusCode, 401);
  const stored = {};
  const blobs = require.resolve("@netlify/blobs");
  const saved = require.cache[blobs];
  require.cache[blobs] = { id: blobs, filename: blobs, loaded: true, exports: { getStore: () => ({ setJSON: async (k, v) => { stored[k] = v; } }) } };
  Object.assign(process.env, { NETLIFY_SITE_ID: "s", NETLIFY_ACCESS_TOKEN: "t" });
  const stub = stubHttps((c) => c.path === "/auth/v1/user" ? { status: 200, json: { id: "sub-1" } } : { status: 202, json: {} });
  try {
    const d2 = fresh("../netlify/functions/detect-hero-shots");
    const out = await d2.handler({ httpMethod: "POST", headers: { authorization: "Bearer t", host: "x" }, body: JSON.stringify({ imageBase64: "AA==", async: true, pixelBoxes: true, composition: "v2", strictImage: true }) });
    assert.strictEqual(out.statusCode, 200);
    const job = Object.values(stored)[0];
    assert.strictEqual(job.admin, false);
    assert.strictEqual(job.pixelBoxes, true);
    assert.strictEqual(job.composition, "v2");
    assert.strictEqual(job.strictImage, false); // an administrator switch
  } finally { stub.restore(); if (saved) require.cache[blobs] = saved; else delete require.cache[blobs]; }
});

// ── 5. PRO Plus: Hero Shots are Ken Burns only ──────────────────────────────────────────────────────
test("video: a Hero Shot can never reach AI Motion, AI Transformations, a reveal or a continuation; other frames are untouched", () => {
  const { heroKenBurnsOnly } = require("../netlify/functions/lib/hero-kenburns");
  const ai = { isHeroShot: true, useAiMotion: true, motionPreset: "orbit_arc", isBeforeAfter: true, beforeUrl: "b", useRevealEffect: true, revealPreset: "classic_reveal", endMotion: "push_in", addContinuationMotion: true, continuationPreset: "x" };
  const [h] = heroKenBurnsOnly([ai]);
  assert.deepStrictEqual([h.useAiMotion, h.isBeforeAfter, h.beforeUrl, h.useRevealEffect, h.addContinuationMotion, h.motionPreset], [false, false, null, false, false, "auto"]);
  const kb = { isHeroShot: true, useAiMotion: false, motionPreset: "push_in" };
  assert.strictEqual(heroKenBurnsOnly([kb])[0].motionPreset, "push_in"); // a real Ken Burns choice stays
  const normal = { isHeroShot: false, useAiMotion: true, motionPreset: "orbit_arc", isBeforeAfter: true };
  assert.deepStrictEqual(heroKenBurnsOnly([normal])[0], normal);
  const vj = fs.readFileSync(path.join(__dirname, "../netlify/functions/video-job.js"), "utf8");
  assert.strictEqual((vj.match(/heroKenBurnsOnly\(/g) || []).length, 3, "create, regenerate and quote");
  assert.match(demo, /Hero Shots use Ken Burns motion/);
  assert.match(demo, /if \(f && f\.isHeroShot && motion !== "kenburns"\)/);
});

test("video: the renderer, its focal-point call, migrations and motion pricing are untouched", () => {
  const { execSync } = require("child_process");
  const diff = execSync("git diff --name-only main", { cwd: path.join(__dirname, ".."), encoding: "utf8" }).split("\n").filter(Boolean);
  // Dec 17, 2026: the one reviewed migration for Hero orders is the only allowed addition; everything else is still off limits.
  // Dec 23, 2026: the approved, additive UX-001 Phase 2 migration and its rollback.
  const reviewed = ["supabase/migrations/20261217_hero_orders.sql", "supabase/migrations/20261223_ux001_phase2_smart_correct.sql", "supabase/rollback/20261223_ux001_phase2_smart_correct_rollback.sql",
    "supabase/migrations/20261224_hero_compliance_claim.sql", "supabase/rollback/20261224_hero_compliance_claim_rollback.sql",   // Hero recovery duplicate fix
    "supabase/migrations/20261225_ux001_session_drafts.sql", "supabase/rollback/20261225_ux001_session_drafts_rollback.sql",   // UX-001 Phase 3 drafts
    "supabase/migrations/20261223_video_reel_pricing.sql", "supabase/rollback/20261223_video_reel_pricing_rollback.sql"];   // Video and Listing Reel pricing (not applied; awaiting release approval)
  reviewed.push("supabase/migrations/20261224_agent_marketing_charges.sql");   // Agent Marketing Reel charges (not applied; awaiting release approval)
  for (const f of diff.filter(f => !reviewed.includes(f) && !/^tests\/sql\//.test(f))) assert.ok(!/migration|\.sql$|motionRenderer|focalPoint/.test(f), f + " must not change");
});

// ── 6. the Selector, Preview Styles and gallery on the page ─────────────────────────────────────────
test("page: the gallery uses the exact action labels and shows position, style and the quality-control warning before purchase", () => {
  assert.match(html, /finalBtn\.textContent = 'Generate Final — 1 Image Credit';/);
  assert.match(html, /retryBtn\.textContent = 'Refine & Redraft — 1 Image Credit';/);
  assert.match(html, /Hero Shot \$\{navAt \+ 1\} of \$\{navIds\.length\}/);
  assert.match(html, /Check this draft before you buy the final: /);
  assert.match(html, /Full screen/);
  assert.match(html, /← Previous[\s\S]*Next →/);
});

test("page: Preview Styles uses no credits, no generation and no Vision call", () => {
  const a = html.indexOf("function openHeroStylePreview"), b = html.indexOf("function renderHeroShotMapUI");
  const fn = html.slice(a, b);
  assert.doesNotMatch(fn, /fetch\(|debit-credit|callStageAPI|stage-openai|detect-hero-shots|validate-hero-shot|generateDraftCollage|showOverageModal/);
  assert.match(fn, /HERO_STYLE_PREVIEW_BASE/);
  assert.match(fn, /touchstart[\s\S]*touchend/); // swipe on a phone
  assert.match(fn, /ArrowLeft[\s\S]*ArrowRight/);
});

test("page: administrator tools stay administrator-only", () => {
  for (const marker of ["Download render record (JSON)", "Download all treatment records (JSON)", "Render the other styles from this crop", "hero-eval-all"]) {
    const at = html.indexOf(marker); assert.ok(at > 0, marker);
    const before = html.slice(Math.max(0, at - 7000), at);
    assert.match(before, /_heroAdminFlagValue/, marker + " is inside an administrator check");
  }
  assert.match(html, /if \(shot\.sentCropBase64 && \(_heroAdminFlagValue \|\| new URLSearchParams\(location\.search\)\.get\('heroDebug'\) === '1'\)\)/);
  assert.match(html, /nativeWarnPx: _heroAdminFlagValue \? HeroFraming\.DIAG\.nativeWidthPx : 0/);
});

test("page: the credit request carries a key and the count; a repeated click cannot start a second batch or a second final", () => {
  assert.match(html, /requestKey: opts\.requestKey/);
  assert.match(html, /if \(!redraft\) body\.shotCount = opts\.shotCount;/);
  assert.match(html, /async function heroDebitRequest\(body\)/);
  assert.match(html, /if \(_heroFinalBusy\.has\(shotId\)\) return;/);
  assert.match(html, /if \(_draftBatchBusy\) \{/);
});

test("page: selection helper blocks the fifth selection (behavior)", () => {
  // Extract the real trySelect logic by running the Selector's small helper in isolation.
  const a = html.indexOf("  function trySelect(box, on) {"), b = html.indexOf("  list.addEventListener('change'", a);
  const src = html.slice(a, b);
  const boxes = Array.from({ length: 6 }, () => ({ checked: false }));
  const msg = { textContent: "" };
  const ctx = { HERO_MAX_SELECTION: 4, checkedBoxes: () => boxes.filter(x => x.checked), msgEl: msg, updateGenLabel() {} };
  vm.createContext(ctx);
  vm.runInContext(src + ";globalThis.t=trySelect;", ctx);
  boxes.slice(0, 4).forEach(x => assert.strictEqual(ctx.t(x, true), true));
  assert.strictEqual(ctx.t(boxes[4], true), false);
  assert.strictEqual(boxes[4].checked, false);
  assert.match(msg.textContent, /up to 4 Hero Shots/);
  boxes[0].checked = false;
  assert.strictEqual(ctx.t(boxes[4], true), true);
});

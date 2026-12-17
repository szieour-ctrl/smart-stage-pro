// Dec 17, 2026 — Hero Shots final subscriber release: pricing and limits enforced on the server, paid renders, detection for everyone,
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
test("rules: 3 flat for 1–4 drafts, 1 per redraft, 1 per final; a fifth selection is refused; the page's cost is never used", () => {
  for (const n of [1, 2, 3, 4]) assert.deepStrictEqual(rules.heroChargeFor("hero_shot_draft_batch", n), { cost: 3, renders: n });
  for (const n of [0, 5, 12, -1, 2.5, "x"]) assert.strictEqual(rules.heroChargeFor("hero_shot_draft_batch", n).code, "HERO_BATCH_LIMIT");
  assert.deepStrictEqual(rules.heroChargeFor("hero_shot_draft_batch"), { cost: 3, renders: 4 }); // an older page that sent no count
  assert.deepStrictEqual(rules.heroChargeFor("hero_shot_redraft"), { cost: 1, renders: 1 });
  assert.deepStrictEqual(rules.heroChargeFor("hero_shot_final"), { cost: 1, renders: 0 });
  assert.strictEqual(rules.heroChargeFor("kling_generation"), null);
});

test("rules: a render is allowed only while paid drafts remain", () => {
  const batch = (n) => ({ reason: "hero_shot_draft_batch", description: rules.heroDescription("k1", n) });
  assert.strictEqual(rules.heroRenderAllowed([], 0).code, "HERO_NOT_PAID");
  assert.strictEqual(rules.heroRenderAllowed([batch(3)], 2).ok, true);
  assert.strictEqual(rules.heroRenderAllowed([batch(3)], 3).code, "HERO_BATCH_LIMIT");
  assert.strictEqual(rules.heroRenderAllowed([batch(4), { reason: "hero_shot_redraft" }], 4).ok, true); // the redraft pays for one more
  assert.strictEqual(rules.heroRenderAllowed([batch(1), { reason: "hero_shot_redraft" }], 2).code, "HERO_BATCH_LIMIT");
  assert.strictEqual(rules.rendersPaidBy({ reason: "hero_shot_draft_batch", description: null }), 4);
});

// ── 2. the debit endpoint ───────────────────────────────────────────────────────────────────────────
async function debit(body, { balance = 20, existing = false, status = "active" } = {}) {
  const stub = stubHttps((c) => {
    if (c.path === "/auth/v1/user") return { status: 200, json: { id: "u1" } };
    if (c.method === "GET" && /credit_ledger\?user_id=eq\.u1&order/.test(c.path)) return { status: 200, json: [{ balance_after: balance }] };
    if (c.method === "GET" && /credit_ledger\?user_id=eq\.u1&reason/.test(c.path)) return { status: 200, json: existing ? [{ balance_after: balance }] : [] };
    if (c.path.startsWith("/rest/v1/users")) return { status: 200, json: [{ role: "individual_agent", subscription_status: status, created_at: new Date().toISOString() }] };
    if (c.method === "POST") return { status: 201, json: [] };
  });
  try {
    const { handler } = fresh("../netlify/functions/debit-credit");
    const out = await handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ userId: "u1", ...body }) });
    return { out: { ...out, json: JSON.parse(out.body) }, posts: stub.calls.filter(c => c.method === "POST").map(c => JSON.parse(c.body)) };
  } finally { stub.restore(); }
}

test("debit: any batch of one to four drafts is exactly 3 credits, once, whatever cost the page sent", async () => {
  for (const n of [1, 2, 3, 4]) {
    const { out, posts } = await debit({ cost: 1, reason: "hero_shot_draft_batch", shotCount: n, requestKey: "k" + n });
    assert.strictEqual(out.statusCode, 200);
    assert.strictEqual(out.json.balance, 17);
    assert.strictEqual(posts.length, 1);
    assert.strictEqual(posts[0].amount, -3);
    assert.match(posts[0].description, new RegExp("^hero:k" + n + "\\|n=" + n + "$"));
  }
  assert.strictEqual((await debit({ cost: 99, reason: "hero_shot_draft_batch", shotCount: 2, requestKey: "z" })).posts[0].amount, -3);
});

test("debit: a fifth selection is refused on the server and nothing is charged", async () => {
  const { out, posts } = await debit({ cost: 3, reason: "hero_shot_draft_batch", shotCount: 5, requestKey: "k" });
  assert.strictEqual(out.statusCode, 400);
  assert.strictEqual(out.json.code, "HERO_BATCH_LIMIT");
  assert.strictEqual(posts.length, 0);
});

test("debit: a repeated request (double click, retry) is answered and not charged again", async () => {
  const { out, posts } = await debit({ cost: 3, reason: "hero_shot_draft_batch", shotCount: 4, requestKey: "same" }, { existing: true });
  assert.strictEqual(out.statusCode, 200);
  assert.strictEqual(out.json.duplicate, true);
  assert.strictEqual(out.json.charged, false);
  assert.strictEqual(posts.length, 0);
});

test("debit: one redraft is 1 credit, one finished Hero Shot is 1 credit", async () => {
  const r = await debit({ cost: 5, reason: "hero_shot_redraft", requestKey: "r1" });
  assert.strictEqual(r.posts[0].amount, -1);
  const f = await debit({ cost: 5, reason: "hero_shot_final", requestKey: "f1" });
  assert.strictEqual(f.posts[0].amount, -1);
});

test("debit: the balance is checked first; with fewer than 3 credits no batch starts", async () => {
  const { out, posts } = await debit({ cost: 3, reason: "hero_shot_draft_batch", shotCount: 2, requestKey: "k" }, { balance: 2 });
  assert.strictEqual(out.statusCode, 402);
  assert.strictEqual(out.json.code, "NO_CREDITS");
  assert.strictEqual(out.json.cost, 3);
  assert.strictEqual(posts.length, 0);
});

test("debit: other features keep their own pricing and a subscriber cannot refund", async () => {
  const k = await debit({ cost: 2, reason: "kling_generation" });
  assert.strictEqual(k.posts[0].amount, -2);
  assert.strictEqual(k.posts[0].description, undefined);
  const refund = await debit({ cost: 3, reason: "hero_shot_draft_batch", isRefund: true });
  assert.strictEqual(refund.out.statusCode, 403);
});

// ── 3. paid renders on the server ───────────────────────────────────────────────────────────────────
async function render(user, { ledger = [], used = 0 } = {}) {
  const sharp = require("sharp");
  const image = await sharp({ create: { width: 600, height: 400, channels: 3, background: "#678" } }).jpeg().toBuffer();
  const sent = [];
  const stub = stubHttps((c) => {
    if (c.path === "/auth/v1/user") return { status: 200, json: { id: user } };
    if (c.path.startsWith("/rest/v1/credit_ledger")) return { status: 200, json: ledger };
    if (c.path.startsWith("/rest/v1/staging_usage")) return { status: 200, headers: { "content-range": "0-0/" + used } };
    sent.push(c); return { status: 202, json: {} };
  });
  try {
    const { handler } = fresh("../netlify/functions/stage-openai");
    const out = await handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ imageBase64: image.toString("base64"), mimeType: "image/jpeg", stagingPrompt: "p", ctx: { kind: "hero", heroStyle: "editorial_dof" } }) });
    return { status: out.statusCode, json: JSON.parse(out.body), sent };
  } finally { stub.restore(); }
}
const paid = (n) => [{ reason: "hero_shot_draft_batch", description: rules.heroDescription("k", n), created_at: "2026-12-17T00:00:00Z" }];

test("render: an unpaid Hero Shot is refused; a paid one runs; a finished batch is refused", async () => {
  const none = await render("sub-1", { ledger: [] });
  assert.strictEqual(none.status, 402);
  assert.strictEqual(none.json.code, "HERO_NOT_PAID");
  assert.strictEqual(none.sent.length, 0);
  const ok = await render("sub-1", { ledger: paid(3), used: 2 });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.sent.length, 1);
  const done = await render("sub-1", { ledger: paid(3), used: 3 });
  assert.strictEqual(done.status, 429);
  assert.strictEqual(done.json.code, "HERO_BATCH_LIMIT");
  assert.strictEqual(done.sent.length, 0);
});

test("render: a subscriber's render uses the calibrated style prompt and the Flare job; the administrator is not charged", async () => {
  const hs = require("../netlify/functions/lib/hero-style");
  const sub = await render("sub-1", { ledger: paid(4), used: 0 });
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
  for (const f of diff) assert.ok(!/migration|\.sql$|motionRenderer|focalPoint/.test(f), f + " must not change");
});

// ── 6. the Selector, Preview Styles and gallery on the page ─────────────────────────────────────────
test("page: Selector copy, limit, count and button label", () => {
  assert.match(html, /Select up to four Hero Shots from your photograph\. Choose a photographic style for each composition or use the AI recommendation\./);
  assert.match(html, /Generate your selected drafts for 3 image credits\. Each finished, full-resolution photograph requires 1 additional image credit\./);
  assert.match(html, /\$\{n\} of \$\{HERO_MAX_SELECTION\} Hero Shots selected/);
  assert.match(html, /`Generate Hero Shots — \$\{HERO_BATCH_CREDITS\} Image Credits`/);
  assert.match(html, /You can select up to \$\{HERO_MAX_SELECTION\} Hero Shots per batch\. Uncheck one to choose another\./);
  assert.match(html, /selectedShots\.length > HERO_MAX_SELECTION/);
});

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

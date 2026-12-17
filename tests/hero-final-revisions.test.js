// Static guards for the final Hero Shots revisions (Dec 17, 2026). Behaviour is proven in tests/hero-orders.test.js, the SQL scenarios and the browser runs.
"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const sub = read("hero-sub.js"), idx = read("index.html"), rules = require("../netlify/functions/lib/hero-credit-rules");

test("threshold is two distinct styles on server and client, with matching wording and version", () => {
  assert.equal(rules.HERO_MIN_DRAFTS_TO_CHARGE, 2); assert.equal(rules.HERO_RETENTION_DAYS, 7);
  assert.match(sub, /const MIN_DRAFTS = 2;/); assert.ok(sub.includes("'" + rules.HERO_PRICING_VERSION + "'"));
  assert.ok(rules.heroTerms().join(" ").includes("at least 2 different styles")); assert.ok(rules.heroTerms().join(" ").includes("restore the credit automatically"));
  assert.ok(!/MIN_DRAFTS = 1/.test(sub));
});

test("selector: no preselection, optional Select Recommended, badges stay, button on the title row, saving a crop never selects", () => {
  const sel = sub.slice(sub.indexOf("function openSelector"), sub.indexOf("// ═══ 2. Free style examples"));
  assert.ok(!/const sel = new Set\(recIds|new Set\(shots\.filter/.test(sel), "selection starts empty");
  assert.match(sel, /const sel = new Set\(\);/); assert.match(sel, /Select Recommended/); assert.match(sel, /AI Recommended/);
  const onConfirm = sel.slice(sel.indexOf("onConfirm:"), sel.indexOf("onConfirm:") + 200);
  assert.ok(!/sel\.add|toggle\(/.test(onConfirm), "saving a crop does not select it");
  assert.ok(!/type="radio"|role="radio"/.test(sel), "no style radios on composition cards");
  assert.match(sel, /<div class="top"><button type="button" class="pick"[\s\S]*class="adj"[\s\S]*<\/div>' \+\s*\n?\s*\(rec \|\| why \? '<div class="meta">/, "button shares the top row; badge and description follow");
  assert.match(sub, /\.hs-row \.adj\{[^}]*min-height:56px/);
  assert.match(sub, /n \+ \(n === 1 \? ' credit' : ' credits'\)/, "dynamic credit total");
});

test("recovery is wired to sign-in, uses server images, shows an expiry date and keeps purchased finals free", () => {
  const show = idx.slice(idx.indexOf("async function showMainApp"), idx.indexOf("async function showMainApp") + 700);
  assert.match(show, /HeroSub\.recover\(\{ quiet: true \}\)/);
  assert.match(sub, /post\('recover'/); assert.match(sub, /post\('image'/); assert.match(sub, /Saved until/); assert.match(sub, /available until/);
  assert.ok(!/hsPending|localStorage\.(get|set)Item\('hs/.test(sub), "no browser-only bookkeeping");
  assert.match(sub, /recoveredFinal/); assert.match(sub, /Final purchased/);
});

test("finals: the browser sends only a draft id; delivery and refunds are server-owned", () => {
  const f = idx.slice(idx.indexOf("async function _generateHeroShotFinalInner"), idx.indexOf("async function heroSubBuyFinal"));
  assert.match(f, /heroFinal: \{ draftId: draftUid \}/); assert.match(f, /authJsonHeaders\(\)/);
  assert.ok(!/final_done|final_fail/.test(f), "no client-side delivery or refund calls");
  assert.match(idx, /final_upload/); assert.match(idx, /final_stored/);
  assert.match(sub, /draftUid: g\.cropId \+ ':' \+ st/);
});

test("administrators keep legacy pricing and the legacy selector", () => {
  assert.match(idx, /HERO_BATCH_CREDITS = 1/); assert.match(idx, /HERO_REDRAFT_CREDITS = 1/); assert.match(idx, /HERO_FINAL_CREDITS = 1/);
  assert.match(idx, /if \(!_heroAdminFlagValue\) return HeroSub\.openSelector/);
});

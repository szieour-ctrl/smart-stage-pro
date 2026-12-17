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

test("final corrections: selector copy, checkmarks, collapsible credit terms, two-column layout, supplied photographs", () => {
  assert.ok(sub.includes("Choose up to four Hero Shots. Explore each composition in three photographic styles."));
  assert.ok(sub.includes("<summary>How credits work</summary>") && sub.includes("'details'"));
  assert.match(sub, /class="ck" aria-hidden="true"/); assert.match(sub, /\.hs-box\.sel \.hs-badge::after/);
  assert.match(sub, /@media\(min-width:900px\)/); assert.match(sub, /grid-template-columns:minmax\(0,7fr\) minmax\(0,3fr\)/);
  assert.match(sub, /const SAMPLE_BASE = '\/hero-style-previews'/);
  for (const f of ["example-1-standard.jpg", "example-1-editorial.jpg", "example-1-macro.jpg"]) assert.ok(fs.existsSync(path.join(__dirname, "..", "hero-style-previews", f)), f);
});

test("QC results, compliance context and compliance state are persisted and used on recovery", () => {
  const order = read("netlify/functions/hero-order.js"), mig = read("supabase/migrations/20261217_hero_orders.sql");
  for (const a of ["validation", "context", "compliance"]) assert.ok(order.includes("'" + a + "'") || order.includes('"' + a + '"'), a);
  assert.match(mig, /function hero_job_validation/); assert.match(mig, /function hero_crop_context/); assert.match(mig, /function hero_final_compliance/);
  assert.match(idx, /HeroSub\.post\('validation'/); assert.match(idx, /HeroSub\.post\('compliance'/); assert.match(idx, /heroComplianceContext/);
  assert.match(sub, /validation: qc\[st\]/, "recovered drafts restore the saved QC result");
  assert.ok(!/validate-hero-shot/.test(sub.slice(sub.indexOf("async function loadRecovered"), sub.indexOf("async function loadRecovered") + 3000)), "recovery never calls Vision");
});

test("delivery is saved before it is reported, and a charged final cannot stay inaccessible", () => {
  const up = read("netlify/functions/upscale-image.js"), rec = read("netlify/functions/hero-reconcile.js"), mig = read("supabase/migrations/20261217_hero_orders.sql");
  const put = up.indexOf("heroStore.put(hero.cleanKey"), ok = up.indexOf("reportFinal(hero.userId, hero.draftId, true"); assert.ok(put !== -1 && ok !== -1 && put < ok, "clean photo is saved before success is reported");
  assert.match(mig, /function hero_final_unavailable/); assert.match(rec, /hero_finals_unstored/); assert.match(rec, /hero_final_unavailable/);
  assert.ok(!/cleanUrl/.test(read("netlify/functions/hero-order.js").slice(read("netlify/functions/hero-order.js").indexOf("final_upload"), read("netlify/functions/hero-order.js").indexOf("final_upload") + 900)), "the browser uploads the badged copy only");
});

test("S3 CORS is limited to approved origins and the needed operations", () => {
  const c = JSON.parse(read("docs/hero/s3-cors.json")).CORSRules[0];
  assert.deepEqual(c.AllowedMethods.sort(), ["GET", "HEAD", "PUT"]); assert.deepEqual(c.AllowedHeaders, ["Content-Type"]);
  assert.deepEqual(c.AllowedOrigins, ["https://smartstagepro.com"], "the only host the app runs on; www and netlify.app redirect to it");
  assert.ok(!c.AllowedOrigins.includes("*"));
});

// Signup: Terms are agreed on the signup form (before email confirmation) and recorded automatically after confirmation;
// a confirmed buyer with a plan / offer goes straight to Stripe checkout. Covers all signup paths (trial, Listing Package, subscription).
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");
const fs = require("fs"), path = require("path");
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const fn = (name) => { const i = html.indexOf(name); assert.ok(i > -1, name + " missing"); return html.slice(i, i + 4500); };

test("signup form has a required Terms checkbox with a link to read the Terms, and submitAuth enforces it", () => {
  assert.ok(html.includes('id="auth-terms"'));
  assert.ok(html.includes("showTermsViewer()"));
  assert.match(html, /mode === 'signup' && !document\.getElementById\('auth-terms'\)\?\.checked/);
  assert.ok(html.includes("const TOS_BODY_HTML"), "one shared copy of the Terms text");
  assert.ok((html.match(/\$\{TOS_BODY_HTML\}/g) || []).length === 2, "used by both the viewer and the post-sign-in modal");
});

test("signUp stores the accepted version and time in metadata and the confirmation link carries plan and promo", () => {
  const s = fn("const { data, error } = await sb.auth.signUp");
  assert.match(s, /terms_version: CURRENT_TERMS_VERSION/);
  assert.match(s, /terms_accepted_client_at/);
  assert.match(s, /emailRedirectTo: buildConfirmRedirectUrl\(\)/);
  const b = fn("function buildConfirmRedirectUrl");
  assert.match(b, /params\.set\('plan'/);
  assert.match(b, /params\.set\('promo'/);
});

test("after confirmation: retry the user row, record the Terms silently, then go straight to checkout", () => {
  const h = fn("async function handleAuthenticatedUser");
  assert.match(h, /loadUserRecordWithRetry\(sb, user\.id, isFreshSignup \? 5 : 1/);
  assert.match(h, /recordSignupTermsAcceptance\(user, userRec\)/);
  assert.ok(h.indexOf("recordSignupTermsAcceptance") < h.indexOf("showTosModal(user)"), "ToS modal is only the fallback");
  const rest = html.slice(html.indexOf("async function handleAuthenticatedUser"), html.indexOf("async function handleAuthenticatedUser") + 9000);
  assert.match(rest, /showCheckoutRedirectScreen\(\);[\s\S]*?await startCheckout\(pendingPlan\)/);
  assert.doesNotMatch(rest, /setTimeout\(\(\) => startCheckout\(pendingPlan\)/, "no plans page in between");
});

test("startCheckout reports whether it redirected so a failure falls back to the plans page", () => {
  const s = html.slice(html.indexOf("async function startCheckout"), html.indexOf("function checkoutButtonLabel"));
  assert.match(s, /window\.location\.href = data\.url;\s*return true;/);
  assert.ok((s.match(/return false;/g) || []).length >= 3);
});

test("confirmation link ?plan= is captured and the signup modal is not opened over a confirming visitor", () => {
  const c = html.slice(html.indexOf("(function capturePromoFromParam"), html.indexOf("(function capturePromoFromParam") + 2500);
  assert.match(c, /VALID_CHECKOUT_PLANS\.includes\(planParam\)/);
  assert.match(c, /if \(confirming \|\|/);
});

// ---- server: accept-terms with fromSignup ----
function run(userMeta, bodyExtra) {
  process.env.SUPABASE_URL = "https://x.supabase.co"; process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
  const real = https.request; const patches = [];
  https.request = (opts, cb) => {
    const req = new EventEmitter(); let body = "";
    req.write = (b) => { body += b; };
    req.end = () => {
      const res = new EventEmitter();
      cb(res);
      if (opts.method === "GET") res.emit("data", JSON.stringify({ id: "u1", user_metadata: userMeta }));
      else { patches.push(JSON.parse(body)); res.emit("data", JSON.stringify([{ id: "u1" }])); }
      res.statusCode = opts.method === "GET" ? 200 : 200; res.emit("end");
    };
    return req;
  };
  const h = require("../netlify/functions/accept-terms").handler;
  return h({ httpMethod: "POST", headers: { authorization: "Bearer j" }, body: JSON.stringify({ userId: "u1", termsVersion: "2.1", ...bodyExtra }) })
    .then((r) => ({ r, patches })).finally(() => { https.request = real; });
}

test("accept-terms fromSignup: needs matching metadata, uses signup time", async () => {
  const when = new Date(Date.now() - 3600e3).toISOString();
  const ok = await run({ terms_version: "2.1", terms_accepted_client_at: when }, { fromSignup: true });
  assert.strictEqual(ok.r.statusCode, 200);
  assert.strictEqual(ok.patches[0].terms_accepted_at, when);
  const bad = await run({}, { fromSignup: true });
  assert.strictEqual(bad.r.statusCode, 403);
  assert.strictEqual(bad.patches.length, 0);
  const wrong = await run({ terms_version: "1.0", terms_accepted_client_at: when }, { fromSignup: true });
  assert.strictEqual(wrong.r.statusCode, 403);
  const future = await run({ terms_version: "2.1", terms_accepted_client_at: new Date(Date.now() + 86400e3).toISOString() }, { fromSignup: true });
  assert.ok(Math.abs(new Date(future.patches[0].terms_accepted_at) - Date.now()) < 5000, "implausible time → now");
});

test("accept-terms without fromSignup behaves as before (modal path)", async () => {
  const r = await run({}, {});
  assert.strictEqual(r.r.statusCode, 200);
});

test("check-your-email message is red with a Sign in Here button for existing users", () => {
  const i = html.indexOf("If this is a new account, check your email");
  const m = html.slice(i - 250, i + 1200);
  assert.match(m, /color:#a00000/);
  assert.match(m, /<button type="button" onclick="showAuthModal\('login'\)"[^>]*>Sign in Here<\/button>/);
  assert.match(m, /No new email is sent for security reasons/);
});

test("opening a confirmation link covers the landing page immediately, with a safety timeout", () => {
  const i = html.indexOf("async function initAuth");
  const m = html.slice(i, i + 1100);
  assert.match(m, /showCheckoutRedirectScreen\([\s\S]*?, true\)/);
  assert.match(m, /setTimeout\(hideCheckoutRedirectScreen, 20000\)/);
  assert.ok(m.indexOf("showCheckoutRedirectScreen") < m.indexOf("getSupabase()"), "reads the URL before Supabase consumes the hash");
});

test("plan and offer are also stored on the account at signup and used once as a fallback after confirmation", () => {
  assert.match(html, /\.\.\.pendingIntentMetadata\(\)/);
  const i = html.indexOf("let pendingPlan = peekPendingCheckoutPlan();");
  const m = html.slice(i, i + 1600);
  assert.match(m, /isFreshSignup && VALID_CHECKOUT_PLANS\.includes\(meta\.pending_plan\)/);
  const s = html.slice(html.indexOf("async function startCheckout"), html.indexOf("function checkoutButtonLabel"));
  assert.match(s, /consumePendingCheckoutPlan\(\);[\s\S]*?updateUser\(\{ data: \{ pending_plan: null, pending_promo: null \} \}\)[\s\S]*?window\.location\.href = data\.url/);
});

test("several tabs waking up after confirmation: the plan is peeked, not consumed, until a tab redirects; one checkout per tab", () => {
  const i = html.indexOf("let pendingPlan = peekPendingCheckoutPlan();");
  const m = html.slice(i - 250, i + 2200);
  assert.doesNotMatch(m.slice(0, m.indexOf("if (pendingPlan) {")), /consumePendingCheckoutPlan\(\)/);
  assert.match(m, /if \(_checkoutRedirectInFlight\) return;[\s\S]*?peekPendingCheckoutPlan\(\)/);
  assert.ok(m.indexOf("_checkoutRedirectInFlight = true;") < m.indexOf("await startCheckout(pendingPlan)"));
});

test("active / past_due subscribers: leftover plan and promo are cleared, and they are told why no checkout appeared", () => {
  const i = html.indexOf("if (status === 'active') {");
  const m = html.slice(i, i + 900);
  assert.match(m, /clearPendingPromo\(\);\s*consumePendingCheckoutPlan\(\);/);
  assert.match(m, /for new purchasers/);
  const j = html.indexOf("if (status === 'past_due') {");
  assert.match(html.slice(j, j + 250), /clearPendingPromo\(\);\s*consumePendingCheckoutPlan\(\);/);
});

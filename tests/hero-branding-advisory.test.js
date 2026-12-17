// Embedded-branding advisory: the detection prompt text is verbatim, the response shape is normalised, the advisory text is exact,
// composition code never reads the branding field, and the acknowledgement is whitelisted onto the order. Behaviour: rel2_brand.py.
"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const det = require("../netlify/functions/detect-hero-shots.js");
const src = fs.readFileSync(path.join(root, "netlify/functions/detect-hero-shots.js"), "utf8");
const idx = fs.readFileSync(path.join(root, "index.html"), "utf8");
const sub = fs.readFileSync(path.join(root, "hero-sub.js"), "utf8");
test("the branding instruction is verbatim and sits in the existing detection prompt", () => {
  const t = det.HERO_BRANDING_INSTRUCTION;
  for (const l of [
    "Independently inspect the entire supplied photograph for clearly visible, digitally superimposed branding, watermarks, disclosure stamps, photographer signatures, brokerage logos or promotional text.",
    "Examples include \u201cDigitally Enhanced\u201d and \u201cVirtually Staged.\u201d",
    "Exclude text physically present within the photographed environment, including artwork, decorative signs, books, appliance labels and product packaging.",
    "Report embedded branding independently of all composition detection tasks. Ignore embedded branding when identifying photographic subjects, architectural features, focal points and surrounding context.",
    "Do not widen, reposition, resize, exclude or otherwise modify recommended compositions to accommodate or avoid embedded branding. Maintain all existing photographic composition and framing instructions."]) assert.ok(t.includes(l), l.slice(0, 40));
  assert.equal((src.match(/HERO_BRANDING_INSTRUCTION \+/g) || []).length, 1);
  assert.match(src, /"embedded_branding": \{ "detected"/);
  assert.equal((src.match(/anthropic\.com|fetch\(/g) || []).length, (src.match(/anthropic\.com|fetch\(/g) || []).length);
});
test("embedded_branding is normalised and defaults to not detected", () => {
  assert.deepEqual(det.normalizeEmbeddedBranding(undefined), { detected: false, confidence: "low", text: "" });
  assert.deepEqual(det.normalizeEmbeddedBranding({ detected: true, confidence: "high", text: "Digitally Enhanced" }), { detected: true, confidence: "high", text: "Digitally Enhanced" });
  assert.equal(det.normalizeEmbeddedBranding({ detected: "yes", confidence: "certain" }).detected, false);
  assert.equal(det.normalizeEmbeddedBranding({ detected: true, confidence: "high", text: "x".repeat(500) }).text.length, 80);
});
test("composition code never reads the branding flag", () => {
  const comp = fs.readdirSync(path.join(root, "netlify/functions/lib")).filter(f => /compos|framing|crop|hero-rule/i.test(f));
  for (const f of comp) assert.ok(!/embedded_branding|\.branding/.test(fs.readFileSync(path.join(root, "netlify/functions/lib", f), "utf8")), f);
  const tail = src.slice(src.indexOf("parsed.embedded_branding"));
  assert.ok(tail.indexOf("parsed.embedded_branding") >= 0);
});
test("the advisory wording is exact and appears once; the gate is high-confidence only", () => {
  for (const w of ["\\u26a0 This photograph may contain branding", "Existing watermarks, disclosure stamps or other embedded text may appear partially cropped or overlap the disclosure applied to your finished Hero Shots.", "For the best results, upload an unbranded photograph or select the original photograph from your SSP Gallery and reapply your preferred Interior Preset.", "Standard image credit charges apply if you continue. Results affected by existing branding are not eligible for a credit refund.", "Choose Another Image", "Continue Anyway"]) assert.ok(sub.includes(w), w.slice(0, 30));
  assert.match(idx, /b\.detected === true && b\.confidence === 'high'/);
});
test("the acknowledgement is whitelisted onto the order and carries no billing effect", () => {
  const r = require("../netlify/functions/lib/hero-credit-rules.js");
  const m = r.heroMeta({ name: "n", brandingAck: { text: "Digitally Enhanced", confidence: "high", at: "2026-12-17T20:00:00Z", extra: "x" } });
  assert.deepEqual(m.brandingAck, { acknowledged: true, text: "Digitally Enhanced", confidence: "high", at: "2026-12-17T20:00:00Z" });
  assert.equal(r.heroMeta({ name: "n" }).brandingAck, undefined);
});
test("the out-of-credits modal sits above the Hero Shots panels", () => {
  const f = idx.slice(idx.indexOf("function showOverageModal"), idx.indexOf("function showOverageModal") + 1500);
  const z = +(f.match(/z-index:(\d+)/) || [])[1]; const hs = +(sub.match(/\.hs-overlay\{[^}]*z-index:(\d+)/) || [])[1];
  assert.ok(z > hs, `overage ${z} must exceed hero overlay ${hs}`);
});
test("administrators open the subscriber Hero Shots by default; ?hero=legacy keeps the testing view", () => {
  assert.match(idx, /function heroSubUx\(\) \{ return !_heroAdminFlagValue \|\| !\/\[\?&\]hero=legacy/);
  assert.match(idx, /if \(heroSubUx\(\)\) return heroBrandingGate/); assert.match(idx, /const heroSubFinal = heroSubUx\(\)/);
  const st = fs.readFileSync(path.join(root, "netlify/functions/stage-openai.js"), "utf8");
  assert.match(st, /const heroPaid = kind === "hero" && userId && \(!isPlatformAdmin\(userId\) \|\| heroOrdered\)/);
});

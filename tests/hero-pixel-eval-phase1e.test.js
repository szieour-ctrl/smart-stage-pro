// Phase 1e (Dec 16, 2026): pixel-coordinate detection as the administrator's default Selector detector, native-resolution
// visibility, and a render record for evaluation. Administrator only; composition, prompts, credits and subscribers untouched.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const refine = fs.readFileSync(path.join(__dirname, "../hero-refine.js"), "utf8");

test("the administrator's normal Selector defaults to pixel detection with ONE Vision call, normalized is selectable", () => {
  const i = html.indexOf("Phase 1e (administrator only): the normal Selector");
  assert.ok(i > 0);
  const b = html.slice(i, i + 900);
  assert.ok(/pixelBoxes: qs\.get\('heroDetect'\) !== 'normalized'/.test(b), "pixels unless normalized is asked for");
  assert.ok(/composition: qs\.get\('heroComposition'\) === 'v1' \? undefined : 'v2'/.test(b));
  assert.strictEqual((b.match(/adminDetect\(/g) || []).length, 1, "a single detection call");
});

test("both existing comparison modes are kept and keep their meaning", () => {
  assert.ok(/heroCompare'\) === '1' && qs\.get\('heroCompareMode'\) === 'detector'/.test(html));
  assert.ok(/const same = \{ \.\.\.detectBody, composition: 'v2' \}/.test(html));
  assert.ok(/adminDetect\(\{ \.\.\.detectBody, pixelBoxes: false \}\), adminDetect\(\{ \.\.\.detectBody, composition: 'v2' \}\)/.test(html), "current vs proposed unchanged");
});

test("the subscriber detection path is unchanged", () => {
  assert.ok(/const upload = await compressImageForUpload\(sourceClean, 'image\/jpeg'\)/.test(html));
  assert.ok(/\} else \{\n      const res = await fetch\('\/\.netlify\/functions\/detect-hero-shots', \{\n        method: 'POST',/.test(html));
});

test("native crop size is shown in the Selector and in Refine, warns under the existing 1,000px width, and blocks nothing", () => {
  assert.ok(/function heroNativeInfo/.test(html) && /p\.w < HeroFraming\.DIAG\.nativeWidthPx/.test(html));
  assert.ok(/class="hero-native-note"/.test(html), "Selector row line");
  assert.ok(/row\.querySelector\('\.hero-native-note'\)\.innerHTML = heroNativeHtml\(s\)/.test(html), "updates when the crop is refined");
  assert.strictEqual((html.match(/nativeWarnPx: _heroAdminFlagValue \? HeroFraming\.DIAG\.nativeWidthPx : 0/g) || []).length, 2, "both Refine entry points");
  assert.ok(/class="hr-native"/.test(refine) && /opts\.nativeWarnPx/.test(refine));
  assert.ok(/if \(!_heroAdminFlagValue\) return '';/.test(html.slice(html.indexOf("function heroNativeHtml"), html.indexOf("function heroNativeHtml") + 200)), "administrator only");
  const nb = html.slice(html.indexOf("function heroNativeInfo"), html.indexOf("function setHeroUserCapture"));
  assert.ok(!/disabled|return false|throw/.test(nb), "warning only");
  assert.ok(/nativeWidthPx: 1000/.test(fs.readFileSync(path.join(__dirname, "../hero-framing.js"), "utf8")));
});

test("the render record holds source, native crop, submitted and output sizes, preset, style and detector mode", () => {
  const i = html.indexOf("let renderRecord = null;");
  assert.ok(i > 0);
  const b = html.slice(i, i + 1800);
  for (const k of ["source:", "preset:", "dimensions:", "detector:", "nativeCrop:", "submittedToRenderer:", "output:", "photographicStyle:"]) assert.ok(b.includes(k), k);
  assert.ok(/if \(_heroAdminFlagValue\) \{/.test(b), "administrator only");
  assert.ok(/renderRecord,\n\s+draftBase64: result\.clean/.test(html));
});

test("the administrator always gets the exact submitted image beside the returned photograph", () => {
  assert.ok(/if \(_heroAdminFlagValue \|\| new URLSearchParams\(location\.search\)\.get\('heroDebug'\) === '1'\) heroCtx\.heroDebug = true/.test(html));
  assert.ok(/Returned photograph/.test(html) && /Download render record \(JSON\)/.test(html));
  assert.ok(/ctx && ctx\.heroDebug && heroSubmitted/.test(fs.readFileSync(path.join(__dirname, "../netlify/functions/stage-openai.js"), "utf8")), "server still gates it to the administrator");
});

test("composition, thresholds, prompts and protected files are untouched", () => {
  const diff = execSync("git diff --name-only main...HEAD; git diff --name-only; git ls-files --others --exclude-standard", { cwd: path.join(__dirname, ".."), encoding: "utf8" }).split("\n").filter(Boolean);
  for (const f of ["hero-framing.js", "hero-detector-input.js", "netlify/functions/detect-hero-shots.js", "netlify/functions/stage-openai-background.js", "netlify/functions/check-openai.js", "netlify/functions/hero-style.js", "netlify/functions/image-model.js", "netlify/functions/stage-openai.js", "netlify/functions/hero-openai-background.js", "netlify/functions/debit-credit.js", "netlify.toml"]) assert.ok(!diff.includes(f), f + " not changed");
  const framing = require("../hero-framing");
  assert.deepStrictEqual(framing.VERSION.containment, { subject: 0.8, captureInside: 0.7, captureIou: 0.4 });
});

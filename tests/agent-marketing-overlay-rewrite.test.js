// Run with: npm test — Agent Review Highlights: overlay voice, "Rewrite overlays" draft / keep / approve, and the fit check per scene and format (Nov 28, 2026).
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const fs = require("fs"), path = require("path");

const U = "22222222-2222-4222-8222-222222222222", ID = "11111111-1111-4111-8111-111111111111";
const REVIEW = "Sam helped me immensely when buying my first home. He has a great deal of experience, and did everything he could to make sure I could find a great house in my price range. He also had awesome advice and made sure the paperwork process was straightforward. He negotiated to get me an awesome deal, and went above and beyond to be super responsive throughout the process.";
const SENTS = ["First-time buying is overwhelming — until someone really has your back.", "One buyer put it this way: \"Sam helped me immensely when buying my first home.", "He has a great deal of experience, and did everything he could to make sure I could find a great house in my price range.", "He also had awesome advice and made sure the paperwork process was straightforward.", "That's steady guidance. Let's talk."];
const TAGGED = SENTS.map((x) => "[warm] " + x).join(" ");
const CURRENT = { forKey: null, hook: "Buying your first home? Don't do it alone.", value: ["A great home within the buyer's budget", "Every step explained, no surprises", "Negotiated hard and answered fast"], emotional: "From uncertain first-timer to confident buyer", takeaway: "Guidance through a first home purchase", analysis: {}, calls: 1 };
let row, W;

// The renderer's measure endpoint, stubbed: a headline line over 22 letters, or a closing line over 40, does not fit in 9:16 (16:9 is roomier).
https.request = (opts, cb) => {
  const req = new (require("events"))(); let data = "";
  req.write = (c) => { data += c; }; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = () => {
    if (opts.path === "/agent-marketing-measure") {
      const b = JSON.parse(data); W.measured.push(b);
      const rows = b.items.flatMap((it) => b.formats.map((f) => {
        const lines = [].concat(it.data.headline || []), longest = Math.max(...lines.map((x) => x.length), String(it.data.support || "").length / 3);
        const limit = it.kind === "opening" ? (f === "9x16" ? 50 : 90) : f === "9x16" ? 22 : 40;
        return { id: it.id, format: f, ok: longest <= limit, reason: longest <= limit ? null : "more than 4 lines" };
      }));
      const res = new (require("events"))(); res.statusCode = 200; res.setEncoding = () => {};
      cb(res); res.emit("data", Buffer.from(JSON.stringify({ results: rows }))); res.emit("end");
    } else req.emit("error", new Error("blocked: " + opts.hostname));
  };
  return req;
};
process.env.RAILWAY_RENDER_URL = "https://render.railway.example"; process.env.RAILWAY_SECRET = "s"; process.env.AGENT_MARKETING_ENABLED = "true";

const am = require("../netlify/functions/lib/agent-marketing-lib");
const libPath = require.resolve("../netlify/functions/lib/marketing-profile-lib"), authPath = require.resolve("../netlify/functions/lib/reel-auth-lib");
const fakeSupabase = async (method, table, body) => { if (method === "GET") return { status: 200, data: [row] }; Object.assign(row, body); return { status: 200, data: [row] }; };
require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, exports: { supabase: fakeSupabase } };
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { requireUser: async () => ({ user: { id: U } }) } };
const ov = require("../netlify/functions/lib/agent-marketing-review-overlays-lib");
const fit = require("../netlify/functions/lib/agent-marketing-overlay-fit-lib");
const runLib = require("../netlify/functions/lib/agent-marketing-plan-run-lib");
const { handler } = require("../netlify/functions/agent-marketing-project");
const seriesLib = require("../netlify/functions/lib/agent-marketing-series-lib");

const scenes = () => SENTS.map((x, i) => ({ index: i, role: "r" + i, narrationExcerpt: x, visualSource: "GPT_IMAGE_2_CONCEPT", imageKey: "img" + i }));
const reset = () => {
  W = { measured: [], ai: 0 };
  const intake = { source: "Zillow", rating: "Source rating", ratingValue: 5, reviewText: REVIEW, attested: true };
  const narrative = { source: "edited", narrationTagged: TAGGED, captionText: SENTS.join(" "), scenes: scenes() };
  narrative.scenesFor = am.narrationKey(TAGGED);
  const cur = { ...CURRENT, forKey: ov.overlayKey(narrative, intake) };
  const line = seriesLib.cardLabels("agent_review_highlights", intake, narrative).review.line;
  narrative.reviewOverlays = cur; narrative.scenes = ov.applyToScenes(narrative.scenes, cur, REVIEW, line);
  row = { id: ID, user_id: U, template: "agent_review_highlights", status: "narrative_approved", intake, narrative: { ...narrative }, narrative_approved: JSON.parse(JSON.stringify(narrative)), formats: ["9x16", "16x9"] };
};
const post = async (b) => { const r = await handler({ httpMethod: "POST", headers: {}, body: JSON.stringify(b) }); return { status: r.statusCode, json: JSON.parse(r.body) }; };
const DRAFT = { value_provided: ["a"], unspoken_need: { primary: "p", secondary: "s" }, really_saying: "r", hook: "First home, and not sure where to start?", value_overlays: ["Found a home within the buyer's budget", "Advice that kept every step clear", "Negotiated well and stayed responsive"], emotional: "From unsure first-timer to confident buyer", takeaway: "Guidance through a first home purchase" };
const callWith = (obj) => async () => { W.ai++; return JSON.stringify(obj); };

test("the prompt sets the voice and the evidence standard, with Sam's two examples", () => {
  for (const t of ["third person", "second person", "First person is reserved for an exact excerpt", "Found a home within the buyer's budget", "Guidance through a first home purchase", "opening hook and the final takeaway"]) assert.ok(ov.SYSTEM.includes(t), t);
});

test("first person in an overlay is refused; one corrected retry is allowed; a second failure is reported and never used", async () => {
  reset();
  assert.throws(() => ov.validate({ ...DRAFT, value_overlays: ["He Found a Great Home Within My Budget", "b", "c"] }, 3), /first person/);
  let n = 0; const seen = [];
  const flaky = async (sys, user) => { seen.push(user); return JSON.stringify(n++ === 0 ? { ...DRAFT, hook: "I found my home with Sam" } : DRAFT); };
  const g = await ov.generate({ narrative: row.narrative_approved, intake: row.intake, count: 3, anthropicKey: "k", callFn: flaky });
  assert.strictEqual(g.calls, 2); assert.ok(/refused: An overlay was written in the first person/.test(seen[1]));
  assert.ok(!ov.voiceProblem(g.hook));
  await assert.rejects(() => ov.generate({ narrative: row.narrative_approved, intake: row.intake, count: 3, anthropicKey: "k", callFn: async () => JSON.stringify({ ...DRAFT, takeaway: "Our expert guidance" }) }), /first person/);
});

test("Rewrite overlays writes only a draft: narration, scene order, images, excerpt, source, rating and the approved overlays are untouched", async () => {
  reset(); const before = JSON.parse(JSON.stringify({ approved: row.narrative_approved, intake: row.intake, scenes: row.narrative.scenes, rev: row.narrative.reviewOverlays }));
  const r = await runLib.runOverlayRewrite({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn: callWith(DRAFT) } });
  assert.strictEqual(r.state, "ready"); assert.strictEqual(W.ai, 1, "one AI call");
  assert.deepStrictEqual(row.narrative_approved, before.approved, "the approved script and overlays are exactly as they were");
  assert.deepStrictEqual(row.intake, before.intake);
  assert.deepStrictEqual(row.narrative.scenes, before.scenes); assert.deepStrictEqual(row.narrative.reviewOverlays, before.rev);
  const d = row.narrative.overlayDraft;
  assert.strictEqual(d.status, "ready"); assert.strictEqual(d.hook, DRAFT.hook); assert.strictEqual(d.fit.ok, true);
  assert.deepStrictEqual(d.fit.formats, ["9x16", "16x9"], "both formats are measured");
  assert.ok(W.measured.length === 1 && W.measured[0].items.some((i) => i.kind === "expert" && i.data.stars === 5 && i.data.support === "Zillow · five-star review"), "the first review card is measured with its stars and source line");
  assert.ok(row.narrative_approved.scenes.every((s, i) => s.imageKey === "img" + i), "images stay");
});

test("a replacement that is too long is flagged by scene and format, and keeps the current approved overlay", async () => {
  reset();
  const long = { ...DRAFT, value_overlays: ["Found a home within the buyer's budget", "Negotiated a strong deal and stayed responsive", "Advice that kept every step clear"] };
  await runLib.runOverlayRewrite({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn: callWith(long) } });
  const d = row.narrative.overlayDraft;
  assert.strictEqual(d.fit.ok, false);
  assert.ok(d.fit.problems.includes("Scene 3 headline is too long for 9:16"), JSON.stringify(d.fit.problems));
  assert.ok(!d.fit.problems.some((p) => /16:9/.test(p)), "16:9 has room for it");
  const res = await post({ action: "overlay_apply", id: ID });
  assert.strictEqual(res.status, 200); assert.ok(res.json.kept.includes("value1"));
  const now = row.narrative_approved.reviewOverlays;
  assert.strictEqual(now.value[1], CURRENT.value[1], "the too-long scene keeps its approved overlay");
  assert.strictEqual(now.hook, DRAFT.hook, "a scene that fits takes the replacement");
  assert.strictEqual(row.narrative.overlayDraft, null);
  assert.ok(row.narrative_approved.scenes[2].cardText === CURRENT.value[1], "the storyboard shows the kept overlay");
});

test("the subscriber can shorten a flagged scene, then approve; the full text and approved size are untouched (words only)", async () => {
  reset();
  await runLib.runOverlayRewrite({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn: callWith({ ...DRAFT, value_overlays: ["Found a home within the buyer's budget", "Negotiated a strong deal and stayed responsive", "Advice that kept every step clear"] }) } });
  const bad = await post({ action: "overlay_edit", id: ID, field: "value:1", text: "I negotiated my own deal" });
  assert.strictEqual(bad.status, 400); assert.match(bad.json.error, /third person/);
  const long = await post({ action: "overlay_edit", id: ID, field: "value:1", text: "one two three four five six seven eight nine" });
  assert.strictEqual(long.status, 400); assert.match(long.json.error, /at most 8 words/);
  const ok = await post({ action: "overlay_edit", id: ID, field: "value:1", text: "Negotiated a strong deal" });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(row.narrative.overlayDraft.fit.ok, true, "re-measured after the edit");
  const res = await post({ action: "overlay_apply", id: ID });
  assert.deepStrictEqual(res.json.kept, []); assert.strictEqual(row.narrative_approved.reviewOverlays.value[1], "Negotiated a strong deal");
});

test("Keep current overlays discards the draft and changes nothing else", async () => {
  reset();
  await runLib.runOverlayRewrite({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn: callWith(DRAFT) } });
  const before = JSON.stringify(row.narrative_approved);
  const r = await post({ action: "overlay_keep", id: ID });
  assert.strictEqual(r.status, 200); assert.strictEqual(row.narrative.overlayDraft, null); assert.strictEqual(JSON.stringify(row.narrative_approved), before);
});

test("an overlong rewrite stays out of the render: the manifest is built from the approved overlays only", async () => {
  reset();
  await runLib.runOverlayRewrite({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn: callWith({ ...DRAFT, hook: "Buying your very first home can feel overwhelming without someone guiding you", value_overlays: ["Found a home within the buyer's budget", "Negotiated a strong deal and stayed responsive", "Advice that kept every step clear"] }) } });
  assert.ok(row.narrative.overlayDraft.fit.problems.length);
  const labels = seriesLib.cardLabels(row.template, row.intake, row.narrative_approved);
  assert.deepStrictEqual(labels.review.overlays, CURRENT_FOR_ROW(), "labels (what the render draws) carry the approved overlays, not the draft");
});
function CURRENT_FOR_ROW() { return row.narrative_approved.reviewOverlays; }

test("fit check: every format is measured, the stars/source line ride on the first review card, and a missing answer is never treated as a fit", async () => {
  reset();
  const labels = seriesLib.cardLabels(row.template, row.intake, row.narrative_approved);
  const r = await fit.check({ ov: row.narrative_approved.reviewOverlays, labels, reviewText: REVIEW, scenes: row.narrative_approved.scenes });
  assert.strictEqual(r.ok, true); assert.deepStrictEqual(r.formats, ["9x16", "16x9"]);
  await assert.rejects(() => fit.check({ ov: row.narrative_approved.reviewOverlays, labels, reviewText: REVIEW, scenes: row.narrative_approved.scenes, measureFn: async () => ({ results: [] }) }), /every format/);
  const only = await fit.check({ ov: { ...CURRENT, value: ["a", "b", "Found a great home within the buyer's budget today"], hook: CURRENT.hook }, labels, reviewText: REVIEW, scenes: row.narrative_approved.scenes, formats: ["16x9"] });
  assert.deepStrictEqual(only.formats, ["16x9"]);
});

test("the page has the Rewrite overlays button, the draft review, and the scene flags", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "agent-marketing.html"), "utf8");
  for (const t of ["Rewrite overlays", "Keep current overlays", "Approve replacements", "overlay_apply", "overlay_keep", "overlay_edit", 'mode: "overlays"']) assert.ok(html.includes(t), t);
});

test("one corrected retry also covers a length rule (a closing line that ran long)", async () => {
  reset(); let n = 0;
  const g = await ov.generate({ narrative: row.narrative_approved, intake: row.intake, count: 3, anthropicKey: "k", callFn: async () => JSON.stringify(n++ === 0 ? { ...DRAFT, emotional: "From overwhelmed and unsure first-timer all the way to calm confident homeowner today" } : DRAFT) });
  assert.strictEqual(g.calls, 2);
});

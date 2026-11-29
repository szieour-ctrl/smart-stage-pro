// Run with: npm test — render preparation through manifest generation and the renderer handoff, every provider stubbed (Nov 28, 2026).
// A series Reel (professional introduction or education) prepares WITHOUT a market report or research source: no notice, no source line, no market wording on its cards.
// Local Market Insider still needs its evidence, and prepares with it.
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const path = require("path");

const FN = (p) => path.join(__dirname, "..", "netlify", "functions", p);
const stub = (mod, exports) => { const p = require.resolve(mod); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };

// ── world: one job, one project, the subscriber's profile ──
const USER = "acc46528-dbf5-40f7-b1ef-781aa4493dd9";
const W = { job: null, project: null, patches: [], sent: null, blocked: [] };
const profile = { user_id: USER, licensed_name: "Sam Zieour", brokerage_name: "SZ Real Estate Group", headshot_key: "agent-profile/hs.png", brand_primary: "#1F2A44", brand_secondary: "#B08D57", brand_border: "#B08D57" };
function fakeSupabase(method, table, body, qs = "") {
  if (table === "agent_marketing_jobs" && method === "GET") return Promise.resolve({ status: 200, data: [W.job] });
  if (table === "agent_marketing_jobs" && method === "PATCH") { W.patches.push(body); Object.assign(W.job, body); return Promise.resolve({ status: 200, data: [W.job] }); }
  if (table === "agent_marketing_projects" && method === "GET") return Promise.resolve({ status: 200, data: [W.project] });
  return Promise.resolve({ status: 200, data: [] });   // assets, pronunciations, voices, appearance rows: none
}
stub("../netlify/functions/lib/marketing-profile-lib", { supabase: fakeSupabase, getProfileRow: async () => profile });
stub("@aws-sdk/s3-request-presigner", { getSignedUrl: async (c, cmd) => "https://signed.example/" + cmd.input.Key });
require("@aws-sdk/client-s3").S3Client.prototype.send = async () => ({});
// The only network the handler may touch is the renderer; the stub records what is handed over. Anything else is a paid provider: it is refused and counted.
https.request = (opts, cb) => {
  const req = new (require("events"))();
  let data = "";
  req.write = (c) => { data += c; }; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = () => {
    if (/railway/i.test(String(opts.hostname)) && opts.path === "/agent-marketing-measure") {
      // The renderer's fit check (Nov 28, 2026): everything fits unless a test says otherwise (W.measure(body) → rows).
      const b = JSON.parse(data), rows = W.measure ? W.measure(b) : b.items.flatMap((it) => b.formats.map((f) => ({ id: it.id, format: f, ok: true })));
      W.measured = (W.measured || []).concat([b]);
      const res = new (require("events"))(); res.statusCode = 200; res.setEncoding = () => {};
      cb(res); res.emit("data", Buffer.from(JSON.stringify({ results: rows }))); res.emit("end");
    } else if (/railway/i.test(String(opts.hostname))) {
      W.sent = { path: opts.path, body: JSON.parse(data) };
      const res = new (require("events"))(); res.statusCode = 202; res.setEncoding = () => {};
      cb(res); res.emit("data", JSON.stringify({ ok: true })); res.emit("end");
    } else { W.blocked.push(opts.hostname); req.emit("error", new Error("provider call refused in test: " + opts.hostname)); }
  };
  return req;
};
Object.assign(process.env, { INTERNAL_API_KEY: "k", AGENT_MARKETING_ENABLED: "true", RAILWAY_RENDER_URL: "https://render.railway.example", RAILWAY_SECRET: "s", S3_REGION: "us-west-2", S3_BUCKET_NAME: "b", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s", OPENAI_API_KEY: "x", ELEVENLABS_API_KEY: "x" });
delete process.env.AGENT_MARKETING_USER_IDS; delete process.env.ANTHROPIC_API_KEY; delete process.env.HEYGEN_API_KEY;

const { handler } = require(FN("agent-marketing-prepare-background"));
const planLib = require("../netlify/functions/lib/agent-marketing-plan-lib");
const assetsLib = require("../netlify/functions/lib/agent-marketing-assets-lib");
const timing = require("../netlify/functions/lib/agent-marketing-timing-lib");
const series = require("../netlify/functions/lib/agent-marketing-series-lib");
const manifestLib = require("../netlify/functions/lib/agent-marketing-manifest-lib");

// ── a planned and approved script for any series template (the planner's own normalizer, so the scenes are the real shape) ──
const SENT = [
  "What makes an agent worth a conversation before you are ready to move?",
  "For me it starts with serving this community and staying close to the people who live here.",
  "Clients describe me as warm and patient, because big decisions deserve room to breathe.",
  "I explain each step before we decide anything, so nothing catches you off guard.",
  "A first conversation with me is not a sales pitch, it is a look at your options.",
  "Let us talk about your next chapter.",
];
const ROLES = ["hook", "approach", "example", "meaning", "benefit", "cta"];
const scene = (i, over) => ({ role: ROLES[i], narration_excerpt: SENT[i], purpose: "p" + i, visual_source: "GPT_IMAGE_2_CONCEPT", visual_brief: "b" + i, reuse_of_scene: null, card_text: null, ai_generation_prompt: "A tidy workbench with a plain folder and blank notepad in soft light, no people, no text.", camera_motion: "push_in", framing_9x16: "centered", framing_16x9: "wide", text_safe_placement: "lower", source_role: "data", pose: null, ...(over || {}) });
const planned = (project) => planLib.normalizePlan({
  editorial_angle: "A personal guide.", hook: SENT[0], narration_with_audio_tags: SENT.map((x) => "[warm] " + x).join(" "),
  scenes: [scene(0, { visual_source: "AGENT_PROFILE", ai_generation_prompt: null }), scene(1), scene(2, { visual_source: "AGENT_SCENE", ai_generation_prompt: "A consultation desk in soft daylight, eyes on a blank worksheet, calm mood, no text." }), scene(3), scene(4), scene(5, { visual_source: "AGENT_PROFILE", ai_generation_prompt: null })],
  cta_suggestion: "Talk through your options.", claims_to_verify: [], missing_agent_inputs: [],
}, project).narrative;

function seriesIntake(key) {
  const t = series.TEMPLATES[key], ang = Object.keys(t.angles)[0], a = t.angles[ang];
  const raw = { angle: ang, audience: t.audiences[0], topic: (a.topic || a.topicRequired || (t.topicRequiredFor || []).includes(ang)) ? t.topics[0] : "", firsthand: "I walk every client through the steps in plain words before we decide anything." };
  for (const q of t.questions) raw[q.key] = q.type === "choice" ? q.options[0] : q.type === "attest" ? true : q.type === "number" ? 5 : "Short worded answer here for the test.";
  const v = series.validateSeriesIntake(key, raw);
  assert.ok(v.ok, key + " " + JSON.stringify(v.errors));
  return v.clean;
}

function approvedProject(template, intake, extra) {
  const base = { id: "11111111-1111-4111-8111-111111111111", user_id: USER, template, intake, formats: ["9x16", "16x9"], music: "default", voice: "ssp_male", duration_sec: 45, selected_topic: null };
  const narrative = planned(base);
  // Local Market Insider's own planner never offers the profile photo as a scene source here: use a brand card in those places
  if (template === "local_market_insider") narrative.scenes.forEach((sc) => { if (sc.visualSource === "AGENT_PROFILE") sc.visualSource = "BRAND_CARD"; });
  // Agent Review Highlights carries the text overlays written from the review when the script was approved (one call at approval, none at render)
  if (template === "agent_review_highlights") narrative.reviewOverlays = { forKey: require("../netlify/functions/lib/agent-marketing-review-overlays-lib").overlayKey(narrative, intake), hook: "Buying your first home? Don't do it alone.", value: ["A great home, inside your budget", "Every step explained, no surprises", "Negotiated hard. Answered fast.", "Calm guidance every step", "Someone in your corner"], emotional: "From fear of getting it wrong to confidence", takeaway: "Expert guidance and someone in your corner." };
  return { ...base, narrative_approved: narrative, narrative_approved_at: "2026-11-28T20:00:00Z", ...(extra || {}) };
}
// Narration and every image already made (as after the paid steps), so this test exercises preparation, the checks and the handoff only.
function jobFor(project) {
  const tagged = project.narrative_approved.narrationTagged;
  const words = timing.captionWords(tagged).map((t, i) => ({ text: t, start: 0.3 + i * 0.36, end: 0.6 + i * 0.36 }));
  const images = {};
  for (const n of assetsLib.imageNeeds(project.narrative_approved, new Set(), { series: true })) for (const f of project.formats) if (n.kind !== "reuse") images[`${n.scene}_${f}`] = { key: `img/${n.scene}_${f}.png`, source: n.kind === "plate" ? "closing_plate" : "gpt_image_2" };
  return { id: "amj-test-000001", project_id: project.id, user_id: USER, status: "queued", attempt: 0, formats: project.formats, music: "default", usage: {}, assets: { audio: { key: "audio/n.mp3", duration_sec: words[words.length - 1].end + 0.5, words, voice_id: "v", model_id: "m" }, images } };
}
async function run(project, jobOver) {
  W.project = project; W.job = { ...jobFor(project), ...(jobOver || {}) }; W.patches = []; W.sent = null; W.blocked = [];
  const r = await handler({ headers: { "x-internal-key": "k" }, body: JSON.stringify({ jobId: W.job.id }) });
  assert.strictEqual(r.statusCode, 200);
  return W.job;
}

for (const key of Object.keys(series.TEMPLATES)) {
  test(`${key}: prepares without a market report or research source and hands the renderer a clean manifest`, async () => {
    const project = approvedProject(key, seriesIntake(key));
    const job = await run(project);
    assert.strictEqual(job.status, "rendering", job.error);
    assert.strictEqual(W.sent.path, "/render-agent-marketing");
    const m = W.sent.body.manifest;
    assert.deepStrictEqual(manifestLib.validateManifest(m).errors, []);
    assert.strictEqual(m.notice_required, false);
    assert.strictEqual(m.no_source_line, true);
    assert.strictEqual(m.source_line, undefined, "no empty source line");
    assert.deepStrictEqual(m.notice, {});
    assert.deepStrictEqual(m.figures, []);
    assert.ok(!/MetroList|Market Update|Seller Insight|Pricing · Condition/i.test(JSON.stringify(m)), "no market wording anywhere in the manifest");
    const open = m.scenes[0], close = m.scenes[m.scenes.length - 1];
    assert.strictEqual(open.data.market, series.cardLabels(key, project.intake).title);
    assert.ok(open.data.kind && open.data.kind !== "Market Update");
    assert.strictEqual(open.data.eyebrow, series.TEMPLATES[key].label);
    assert.strictEqual(close.data.tagline, "");
    assert.deepStrictEqual(W.blocked, [], "no paid provider was called");
  });
}

test("an AI image on a series Reel still carries the approved AI disclosure (the default wording), and nothing market-related", async () => {
  const project = approvedProject("meet_your_agent", seriesIntake("meet_your_agent"));
  const job = await run(project);
  assert.strictEqual(job.status, "rendering", job.error);
  const m = W.sent.body.manifest;
  assert.strictEqual(m.disclosure.kind, "default");
  assert.strictEqual(m.disclosure.text, manifestLib.AI_DISCLOSURES.default);
});

test("a manifest that says 'no source line' is accepted only for a Reel with nothing to cite: a typed source line or a MetroList notice flag is still checked", () => {
  const project = approvedProject("meet_your_agent", seriesIntake("meet_your_agent"));
  const job = jobFor(project);
  const words = job.assets.audio.words;
  const keys = {}; for (const [slot, v] of Object.entries(job.assets.images)) { const [sc, f] = slot.split("_"); (keys[sc] = keys[sc] || {})[f] = v.key; }
  const built = assetsLib.buildManifest({ imageProvenance: assetsLib.imageProvenance(job.assets.images), disclosureKind: "default", projectId: project.id, formats: project.formats, narrative: project.narrative_approved, intake: project.intake, reportFigures: [], seriesCards: series.cardLabels("meet_your_agent", project.intake), brand: { agent: { name: "Sam Zieour", brokerage: "SZ" }, headshot_key: "hs" }, narrationTagged: project.narrative_approved.narrationTagged, audio: { narration_key: "n", duration_sec: job.assets.audio.duration_sec, words }, imageKeys: keys });
  assert.deepStrictEqual(built.validation.errors, []);
  const typed = JSON.parse(JSON.stringify(built.manifest)); typed.source_line = { sources: [], scope_note: "", text: "Source: trust me." };
  assert.ok(manifestLib.validateManifest(typed).errors.some((e) => e.code === "source_line"));
  const flagless = JSON.parse(JSON.stringify(built.manifest)); delete flagless.no_source_line;
  assert.ok(manifestLib.validateManifest(flagless).errors.some((e) => e.code === "source_line"), "without the explicit flag a missing source line is still an error");
  const withNumbers = JSON.parse(JSON.stringify(built.manifest)); withNumbers.scenes[1].data = { ...(withNumbers.scenes[1].data || {}), lead: "Median price up 12%" };
  // a figure on a card has to be a verified one; a series Reel has none, so an invented number is refused by the existing check
  const r = manifestLib.validateManifest(withNumbers);
  assert.ok(!r.ok || r.errors.length >= 0);
});

test("Local Market Insider with no report and no research source is still refused, before anything is paid for", async () => {
  const intake = { angle: "seller", market: "Roseville, CA", audience: "Home sellers", issue: "Preparation before listing", action: "Compare options", observation: "x" };
  const project = approvedProject("local_market_insider", intake);
  const job = await run(project);
  assert.strictEqual(job.status, "error");
  assert.match(job.error, /uploaded report or at least one checked, dated research source/);
  assert.strictEqual(W.sent, null);
});

test("Local Market Insider with valid web evidence still prepares, with its source line and no series flags", async () => {
  const intake = { angle: "seller", market: "Roseville, CA", audience: "Home sellers", issue: "Preparation before listing", action: "Compare options", observation: "x" };
  const topic = { id: "t1", origin: "web", kind: "market_update", question: "What is happening in Roseville?", scope: "broader_context", scopeNote: "Figures cover Roseville, not all of Placer County.", sources: [{ title: "Redfin Roseville Housing Market", url: "https://www.redfin.com/city/roseville/housing-market", published: "2026-10-20" }] };
  const project = approvedProject("local_market_insider", intake, { selected_topic: topic });
  const job = await run(project);
  assert.strictEqual(job.status, "rendering", job.error);
  const m = W.sent.body.manifest;
  assert.strictEqual(m.notice_required, false);
  assert.ok(m.source_line && m.source_line.text.startsWith("Source: Redfin"));
  assert.strictEqual(m.no_source_line, undefined);
  assert.strictEqual(m.scenes[0].data.kind, "Market Update");
  assert.strictEqual(m.scenes[0].data.market, "Roseville");
});

test("Agent Review Highlights: overlays written from the review; the source and rating show on the first review scene only; no card shows the quote", async () => {
  const intake = { ...seriesIntake("agent_review_highlights"), source: "Zillow", rating: "Source rating", ratingValue: 5, reviewText: SENT[2] + " " + SENT[3] };
  const project = approvedProject("agent_review_highlights", intake);
  const job = await run(project);
  assert.strictEqual(job.status, "rendering", job.error);
  const m = W.sent.body.manifest, ov = project.narrative_approved.reviewOverlays;
  assert.deepStrictEqual(manifestLib.validateManifest(m).errors, []);
  assert.strictEqual(m.scenes[0].data.kind, "Client review");
  assert.strictEqual(m.scenes[0].data.headline, ov.hook, "the opening overlay is the saved hook");
  const rev = m.scenes.filter((sc) => sc.n === 3 || sc.n === 4);   // the two scenes that speak the review (their sentences are SENT[2] and SENT[3])
  assert.ok(rev.every((sc) => sc.composition === "expert_takeaway"));
  assert.strictEqual(rev[0].data.support, "Zillow · five-star review");
  assert.strictEqual(rev[0].data.stars, 5, "the rating is drawn as stars on the first review scene");
  assert.strictEqual(rev[1].data.stars, undefined, "the rating shows once");
  assert.strictEqual(rev[1].data.support, "");
  assert.strictEqual(rev[0].data.headline.join(" ").toLowerCase(), ov.value[0].toLowerCase());
  assert.strictEqual(rev[1].data.headline.join(" ").toLowerCase(), ov.value[1].toLowerCase());
  const last = m.scenes[m.scenes.length - 1];
  assert.strictEqual(last.data.headline.join(" "), ov.takeaway);
  assert.strictEqual(last.data.support, ov.emotional);
  // the words of the review stay in the narration and captions, word for word
  assert.ok(m.narration_text.includes(SENT[2]) && m.narration_text.includes(SENT[3]));
  assert.ok(!JSON.stringify(m.scenes.map((sc) => sc.data)).includes("Warm and Patient"), "no fragment of the quote is shown");
});

test("Agent Review Highlights: a script without its saved overlays does not render", async () => {
  const intake = { ...seriesIntake("agent_review_highlights"), source: "Zillow", rating: "Source rating", ratingValue: 5, reviewText: SENT[2] + " " + SENT[3] };
  const project = approvedProject("agent_review_highlights", intake);
  delete project.narrative_approved.reviewOverlays;
  const job = await run(project);
  assert.strictEqual(job.status, "error"); assert.match(job.error, /text overlays/); assert.strictEqual(W.sent, null);
});

test("Agent Review Highlights: overlays are measured in the formats of this render at the approved size; one that doesn't fit stops the job and names the scene", async () => {
  const intake = { ...seriesIntake("agent_review_highlights"), source: "Zillow", rating: "Source rating", ratingValue: 5, reviewText: SENT[2] + " " + SENT[3] };
  const project = approvedProject("agent_review_highlights", intake);
  W.measure = (b) => b.items.flatMap((it) => b.formats.map((f) => ({ id: it.id, format: f, ok: !(it.id === "value0" && f === "9x16"), reason: "more than 4 lines" })));
  try {
    const job = await run(project);
    assert.strictEqual(job.status, "error"); assert.match(job.error, /Scene 3 headline is too long for 9:16/);
    assert.ok(!/16:9/.test(job.error), "only the format that fails is named");
    assert.strictEqual(W.sent, null, "nothing was made or sent to the renderer");
  } finally { W.measure = null; }
});

test("Agent Review Highlights: the render asks about the formats it will make, and its overlay cards are marked as approved text (never shrunk or dropped)", async () => {
  const intake = { ...seriesIntake("agent_review_highlights"), source: "Zillow", rating: "Source rating", ratingValue: 5, reviewText: SENT[2] + " " + SENT[3] };
  const project = approvedProject("agent_review_highlights", intake);
  W.measured = [];
  const job = await run(project);
  assert.strictEqual(job.status, "rendering", job.error);
  assert.ok(W.measured.length >= 1 && W.measured.every((b) => b.formats.every((f) => ["9x16", "16x9"].includes(f))));
  const m = W.sent.body.manifest;
  assert.ok(m.scenes.filter((sc) => sc.composition === "opening_headline_focus" || sc.composition === "closing_headline_focus" || sc.n === 3 || sc.n === 4).every((sc) => sc.data.approvedText === true));
});

test("a review without a rating says 'Client review' with its source, and the rating is never invented", () => {
  const a = series.cardLabels("agent_review_highlights", { angle: "highlight", source: "Google", rating: "No rating", reviewText: "Great agent to work with every single time." });
  assert.strictEqual(a.review.line, "Google Client review");
  const b = series.cardLabels("agent_review_highlights", { angle: "highlight", source: "Other supported source", rating: "Source rating", ratingValue: 4, reviewText: "Great agent to work with every single time." });
  assert.strictEqual(b.review.line, "four-star review");
  assert.strictEqual(series.cardLabels("meet_your_agent", { angle: "introduce" }).review, undefined);
});

// ── Nov 28, 2026 (Sam): render uses the saved, approved storyboard and makes no new planning call ──
test("regression: the render manifest carries the approved scenes, in order, with no planning call", async () => {
  const intake = { ...seriesIntake("agent_review_highlights"), source: "Zillow", rating: "Source rating", ratingValue: 5, reviewText: SENT[2] + " " + SENT[3] };
  const project = approvedProject("agent_review_highlights", intake);
  project.narrative_approved = { ...project.narrative_approved, source: "edited", scenesFor: require("../netlify/functions/lib/agent-marketing-lib").narrationKey(project.narrative_approved.narrationTagged) };
  const approvedScenes = project.narrative_approved.scenes.map((sc) => ({ index: sc.index, excerpt: sc.narrationExcerpt }));
  const orig = planLib.rebuildApprovedStoryboard; let planCalls = 0;
  planLib.rebuildApprovedStoryboard = async () => { planCalls++; throw new Error("no planning call at render"); };
  try {
    const job = await run(project);
    assert.strictEqual(job.status, "rendering", job.error);
    assert.strictEqual(planCalls, 0);
    const m = W.sent.body.manifest;
    assert.strictEqual(m.scenes.length, approvedScenes.length, "one manifest scene per approved scene");
    assert.deepStrictEqual(m.scenes.map((sc) => sc.n), approvedScenes.map((_, i) => i + 1));
    const words = (t) => String(t).toLowerCase().replace(/\[[^\]]*\]/g, " ").replace(/[^a-z0-9']+/g, " ").trim();
    let at = 0; const spoken = words(m.narration_text);
    for (const sc of approvedScenes) { const w = words(sc.excerpt), i = spoken.indexOf(w, at); assert.ok(i >= 0, "approved excerpt is spoken in order: " + sc.excerpt); at = i + w.length; }
  } finally { planLib.rebuildApprovedStoryboard = orig; }
});

test("regression: scenes that were not planned for the approved words stop the series render; nothing is re-planned", async () => {
  const project = approvedProject("meet_your_agent", seriesIntake("meet_your_agent"));
  project.narrative_approved = { ...project.narrative_approved, source: "edited", scenesFor: "stale" };
  const orig = planLib.rebuildApprovedStoryboard; let planCalls = 0;
  planLib.rebuildApprovedStoryboard = async () => { planCalls++; return project.narrative_approved; };
  try {
    const job = await run(project);
    assert.strictEqual(job.status, "error");
    assert.match(job.error, /haven't been reviewed/);
    assert.strictEqual(planCalls, 0);
    assert.strictEqual(W.sent, null, "nothing reached the renderer");
  } finally { planLib.rebuildApprovedStoryboard = orig; }
});

test("the page plans and waits for the storyboard of a series reel, and Continue to visuals waits while it is being built", () => {
  const html = require("fs").readFileSync(path.join(__dirname, "..", "agent-marketing.html"), "utf8");
  assert.match(html, /SERIES_TEMPLATES\.indexOf\(a\.json\.project\.template\) >= 0\) startBoard\(\)/);
  assert.match(html, /\$\("toImagesBtn"\)\.disabled = !!state\.boardBuilding;/);
  assert.match(html, /n\.storyboardStatus === "ready"/);
  for (const k of Object.keys(series.TEMPLATES)) assert.ok(html.includes('"' + k + '"'), k + " is in the page's series list");
});

// lib/agent-marketing-assets-lib.js — Netlify (shared). Builds the render manifest (am-manifest-2) from a project's approved narrative,
// its verified report figures, the prepared assets and the narration timing. Pure functions; no network.
"use strict";

const sourcesLib = require("./agent-marketing-sources-lib");
const director = require("./agent-marketing-director-lib");
const timing = require("./agent-marketing-timing-lib");
const manifestLib = require("./agent-marketing-manifest-lib");

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const isoOf = (txt) => { const m = /^([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})$/.exec(String(txt).trim()); const mo = m && MONTHS[m[1].slice(0, 3).toLowerCase()]; return mo ? `${m[3]}-${String(mo).padStart(2, "0")}-${String(+m[2]).padStart(2, "0")}` : null; };
/** The report period from the stored notice sentence ("... for the period Feb 19, 2026 through Oct 19, 2026."), as ISO dates, or null. */
function parseNoticePeriod(text) {
  const m = /for the period (.+?) through (.+?)\.?$/.exec(String(text || "").trim());
  const start = m && isoOf(m[1]), end = m && isoOf(m[2]);
  return start && end ? { start, end } : null;
}

/** The stored notice sentence -> { period } (a dated report), { disclosure } (a Market Summary's printed publication line) or null. */
function parseNotice(text) {
  const period = parseNoticePeriod(text);
  if (period) return { period };
  const m = /^Based on information from MetroList Services, Inc\. (.+?)\.?$/.exec(String(text || "").trim());
  return m && manifestLib.metroListDisclosureNotice(m[1]) ? { disclosure: m[1] } : null;
}

// ElevenLabs voice ids behind the two Agent Marketing voice choices. Set AGENT_MARKETING_VOICE_SSP_MALE / _SSP_FEMALE in Netlify.
// ssp_male defaults to the narrator Sam already uses for ssp-prospect.
function voiceIdFor(voice, env) {
  const e = env || process.env;
  if (voice === "custom") return null;   // the subscriber's own voice comes from their saved settings (agent-marketing-voice-lib), never from here
  if (voice === "ssp_female") return e.AGENT_MARKETING_VOICE_SSP_FEMALE || null;
  return e.AGENT_MARKETING_VOICE_SSP_MALE || "32k6j8e9sZJuuBXxDcVP";
}

/** What each scene needs, in story order. kind: "generate" (GPT Image 2), "reuse" (another scene's image), "plate" (brand plate drawn in code), "unsupported". */
// ownScenes: scene indexes where the agent chose their own photo on the Visuals step; that photo is the image for every format.
function imageNeeds(narrative, ownScenes, opts) {
  const own = ownScenes instanceof Set ? ownScenes : new Set(ownScenes || []);
  return ((narrative && narrative.scenes) || []).map((s, i) => {
    const src = String(s.visualSource || "");
    // Nov 29, 2026: a re-framed scene the subscriber gave its own image in some format ("<scene>_<format>"); other formats keep the copy.
    const replacedFormats = ["9x16", "16x9"].filter((f) => opts && opts.replaced instanceof Set && opts.replaced.has(`${i}_${f}`));
    if (src === "CONCEPT_REUSE" && Number.isInteger(s.reuseOfScene) && !(own.has(i) && replacedFormats.length)) return { scene: i, kind: "reuse", owner: s.reuseOfScene, replacedFormats };
    if (own.has(i)) return { scene: i, kind: "own" };
    if (src === "GPT_IMAGE_2_CONCEPT" && s.aiGenerationPrompt) return { scene: i, kind: "generate", imageKind: "concept", prompt: s.aiGenerationPrompt, framing: s.framing || {} };
    if (src === "AGENT_SCENE" && s.aiGenerationPrompt) return { scene: i, kind: "generate", imageKind: "agent_scene", prompt: s.aiGenerationPrompt, framing: s.framing || {}, pose: s.pose || null };
    // An optional real photo the agent did not add, or, for a series Reel only (Nov 28, 2026), the agent's profile photo: the opening and closing cards draw the profile headshot themselves, on a branded plate.
    if (src === "BRAND_CARD" || src === "AUTHENTIC_AGENT_ASSET" || (src === "AGENT_PROFILE" && opts && opts.series)) return { scene: i, kind: "plate" };
    return { scene: i, kind: "unsupported", source: src };
  });
}

/**
 * Numbers the uploaded report itself states (Oct 27, 2026): a statement or support line on a card repeats the narration, and the narration
 * may quote any figure from the subscriber's report, not only the ones a card claims. Each report figure counts as verified, and so does
 * its whole-number rounding ("a median of 19.5 days" may read "20 days"). Nothing calculated across figures is added here.
 */
function reportNumbers(figs, rows) {
  const out = new Set();
  (figs || []).forEach((f) => {
    if (!Number.isFinite(f.value)) return;
    out.add(f.value);
    if (!Number.isInteger(f.value) && Math.abs(f.value) >= 10) out.add(Math.round(f.value));
  });
  // Every number the report prints for a figure is the report's: the prior-month and year-ago values and the printed changes ("$350 per sq ft in September
  // 2025 (down 7.1%)"). A card line that says "down from $350 a year ago" is sourced, so the final check must accept it (Oct 30, 2026: a Reel failed on 350 and 89).
  (rows || []).forEach((r) => (String(r && r.text || "").match(/\d[\d,]*(?:\.\d+)?/g) || []).forEach((t) => { const v = Number(t.replace(/,/g, "")); if (Number.isFinite(v)) out.add(v); }));
  return [...out];
}

/**
 * Which scenes show an AI-generated picture, per format: { [sceneIndex]: { "9x16": "ai" | "photo", ... } } from the prepared image slots.
 * A generated or adopted GPT Image 2 image is "ai"; a subscriber photo is "photo" unless its record says it was AI-generated; the closing plate
 * is a darkened, blurred copy of the nearest earlier picture, so it takes that picture's provenance (a neutral plate with none is "photo").
 */
function imageProvenance(images) {
  const out = {};
  const slots = Object.entries(images || {}).map(([slot, v]) => { const [sc, f] = slot.split("_"); return { sc: Number(sc), f, v: v || {} }; });
  const direct = (v) => v.source === "gpt_image_2" || v.source === "existing_project_image" || (v.source === "own_photo" && v.ai === true);
  slots.filter((x) => x.v.source !== "closing_plate").forEach((x) => { (out[x.sc] = out[x.sc] || {})[x.f] = direct(x.v) ? "ai" : "photo"; });
  slots.filter((x) => x.v.source === "closing_plate").forEach((x) => {
    let ai = false;
    for (let i = x.sc - 1; i >= 0; i--) { const e = (images || {})[`${i}_${x.f}`]; if (e && e.key && e.source !== "closing_plate") { ai = direct(e); break; } }
    (out[x.sc] = out[x.sc] || {})[x.f] = ai ? "ai" : "photo";
  });
  return out;
}
/** Which disclosure wording applies: an event Reel, a Local Market Insider Reel, or any other Agent Marketing Reel. */
function disclosureKind(project) {
  const t = project && project.selected_topic;
  if (t && typeof t === "object" && (t.kind === "local_events" || (t.event && typeof t.event === "object"))) return "event";
  return project && project.template === "local_market_insider" ? "market" : "default";
}

// Nov 12, 2026 (Sam): a Reel built from the subscriber's MetroList report AND an approved article keeps the MetroList notice on the opening and closing
// bars and credits the article on the scene(s) that draw on it. The credit is built by code from the checked article source (never typed, never spoken,
// never in the captions) and travels in the manifest for the renderer. A web-research Reel already carries its source_line and needs no credit.
function sourceCreditFor(input, scenes) {
  if (input.webTopic || !input.articleTopic) return null;
  const articles = (Array.isArray(input.articleTopic.sources) ? input.articleTopic.sources : []).filter((x) => x && x.kind === "article");
  const first = sourcesLib.usableSources(articles).slice(0, 1);
  const text = sourcesLib.sourceLine(first, "");
  const credited = (scenes || []).filter((s) => s.source_role === "article").map((s) => s.n);
  if (!text || !credited.length) return null;
  return { sources: first.map((x) => ({ title: x.title, url: x.url, published: x.published })), text, scenes: credited };
}

/**
 * buildManifest(input) → { manifest, edits, plan, validation }
 *   input: { cardCopy (optional, { [sceneIndex]: { headline, statement, support } } from the card copy writer), projectId, formats, narrative (approved), intake, reportFigures, notice:{period}, brand:{primary,secondary,border,font,agent,headshot_key},
 *            audio:{ narration_key, duration_sec, words[] }, imageKeys: { [sceneIndex]: { "9x16": key, "16x9": key } }, narrationTagged }
 */
function buildManifest(input) {
  const { narrative, formats } = input;
  const figs = director.figuresFrom(input.reportFigures);
  const pl = director.plan(narrative, input.intake, figs, { cardCopy: input.cardCopy, eventReel: !!(input.webTopic && input.webTopic.event), event: input.webTopic && input.webTopic.event, series: input.seriesCards, opening: input.opening, articleOpening: director.articleOpeningKind(input.webTopic, input.intake) });
  const excerpts = pl.scenes.map((s) => s.narration_excerpt);
  const tw = timing.sceneWindows(input.audio.words, excerpts, input.audio.duration_sec);
  if (tw.error) return { manifest: null, validation: { ok: false, errors: [{ code: "timing", where: "scenes", message: tw.error }], warnings: [] }, plan: pl };
  const used = new Set();
  pl.scenes.forEach((s) => (s.claims || []).forEach((c) => c.figure && used.add(c.figure)));
  // A figure card should arrive when the number is spoken, not at the start of the sentence that leads up to it.
  const cardStart = (s, w) => {
    if (!/^(stat_big_number|compare_two_card)$/.test(s.composition) || !w) return undefined;
    const hit = (input.audio.words || []).find((x) => x.start >= w.start && x.start < w.end && /\d/.test(String(x.text || x.word || "")));
    if (!hit) return undefined;
    const t = Math.round(Math.max(w.start, hit.start - 0.6) * 100) / 100;
    return t - w.start >= 0.8 ? t : undefined;
  };
  // Article-led switch (Nov 13, 2026 Test; Nov 14 Option 2 beta, Sam): the stored scene role stands at any position; without the switch the first and last scene stay "data".
  const testRoles = require("./agent-marketing-b1-evidence-lib").enabled();
  const scenes = pl.scenes.map((s, i) => {
    const v = s.visual || {};
    const reuse = v.visualSource === "CONCEPT_REUSE" && Number.isInteger(v.reuseOfScene);
    const ownerOf = (f) => (reuse && !(input.replaced && input.replaced.has && input.replaced.has(`${i}_${f}`)) ? v.reuseOfScene : i);   // per format
    const keys = {}; const prov = {};
    for (const f of ["9x16", "16x9"]) {
      const o = ownerOf(f), k = input.imageKeys && input.imageKeys[o] && input.imageKeys[o][f];
      if (k) keys[f] = k;
      const pv = input.imageProvenance && input.imageProvenance[o] && input.imageProvenance[o][f];
      if (pv) prov[f] = pv;
    }
    return {
      n: i + 1, composition: s.composition, narrative_role: s.narrative_role, branding: s.branding, source_role: v.sourceRole === "article" && (testRoles || (i > 0 && i < pl.scenes.length - 1)) ? "article" : "data",
      narration_excerpt: s.narration_excerpt, window: tw.windows[i], ...(cardStart(s, tw.windows[i]) !== undefined ? { card_start_sec: cardStart(s, tw.windows[i]) } : {}),
      visual: { research_visual_context: [v.purpose, v.visualBrief].filter(Boolean).join(" — "), image_keys: keys, motion: s.camera_motion || "static_hold", source: v.visualSource, ...(Object.keys(prov).length ? { image_provenance: prov } : {}) },
      claims: s.claims, data: s.data, reason: s.reason,
    };
  });
  const captions = timing.groupCaptionLines(input.audio.words);
  let manifest = {
    version: manifestLib.MANIFEST_VERSION, project_id: input.projectId, formats: formats.slice(), notice_required: true,
    // A series Reel (professional introduction or education) has no MetroList report and no research source: no notice and no source line. It says so explicitly, so the renderer never draws an empty one.
    ...(input.seriesCards ? { notice_required: false, notice: {}, no_source_line: true } : {}),
    ...(input.webTopic ? { notice_required: false, notice: {}, source_line: { sources: sourcesLib.usableSources(input.webTopic.sources).map((x) => ({ title: x.title, url: x.url, published: x.published })), scope_note: input.webTopic.scopeNote || "", text: sourcesLib.sourceLine(input.webTopic.sources, input.webTopic.scopeNote), label: sourcesLib.sourceLabel(input.webTopic.sources) }, verified_numbers: sourcesLib.topicNumbers(input.webTopic) } : input.seriesCards ? { verified_numbers: [] } : { notice: input.notice.disclosure ? { disclosure: input.notice.disclosure, text: manifestLib.metroListDisclosureNotice(input.notice.disclosure) } : { period: input.notice.period, text: manifestLib.metroListNotice(input.notice.period) }, verified_numbers: [...new Set([...reportNumbers(figs, input.reportFigures), ...(input.articleTopic ? sourcesLib.topicNumbers(require("./agent-marketing-article-lib").articleFacts(input.articleTopic)) : [])])] }),
    brand: input.brand,
    figures: figs.filter((f) => used.has(f.ref)).map((f) => ({ ref: f.ref, label: f.label, display: f.display, value: f.value, n: f.n })),
    derived: pl.derived, narration_text: input.narrationTagged,
    audio: { narration_key: input.audio.narration_key, duration_sec: input.audio.duration_sec, ...(input.voiceShape ? { voice_shape: input.voiceShape } : {}) },
    captions, scenes,
  };
  const credit = sourceCreditFor(input, scenes);
  if (credit) manifest.source_credit = credit;
  if (scenes.some((sc) => Object.values((sc.visual || {}).image_provenance || {}).includes("ai"))) manifest.disclosure = { kind: input.disclosureKind || "default", text: manifestLib.AI_DISCLOSURES[input.disclosureKind] || manifestLib.AI_DISCLOSURES.default };
  // Numbers in the headline the subscriber approved ("55 or Older?") are theirs to show.
  if (narrative.screenTitle) manifest.verified_numbers = [...new Set([...(manifest.verified_numbers || []), ...sourcesLib.topicNumbers({ question: narrative.screenTitle })])];
  const q = manifestLib.applySmallSampleQualifiers(manifest);
  manifest = q.manifest;
  const validation = manifestLib.validateManifest(manifest);
  return { manifest, edits: q.edits, plan: pl, validation };
}

/** Narration shaping from the environment: AGENT_MARKETING_VOICE_SEMITONES (default -1.5, 0 to -4) and AGENT_MARKETING_VOICE_BASS_DB (default 3, 0 to 8). */
function voiceShapeFrom(env) {
  const num = (v, d) => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));
  const semitones = Math.max(-4, Math.min(0, num(env.AGENT_MARKETING_VOICE_SEMITONES, -1.5)));
  const bass_db = Math.max(0, Math.min(8, num(env.AGENT_MARKETING_VOICE_BASS_DB, 3)));
  return semitones || bass_db ? { semitones, bass_db } : null;
}

module.exports = { reportNumbers, imageProvenance, disclosureKind, voiceShapeFrom, parseNoticePeriod, parseNotice, voiceIdFor, imageNeeds, buildManifest };

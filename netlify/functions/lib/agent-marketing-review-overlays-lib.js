"use strict";
// Agent Review Highlights: the text overlays of the reel (Nov 28, 2026, Sam).
// One AI call, made when the script is approved (with the storyboard), analyses the client's review and writes the overlays: the value the client
// experienced and the unspoken need that was met. The overlays are saved with the approved script, shown on the storyboard, and the render uses exactly
// those words. Nothing is written or changed at render time.

const am = require("./agent-marketing-lib");

const SYSTEM = `You are a world-class direct response marketing strategist and customer psychology analyst specializing in real estate testimonials.
Analyze the testimonial and identify:
1. VALUE PROVIDED: the specific services, actions, expertise or outcomes the client consciously experienced, in 3-5 concise categories. Tangible benefits and observable actions.
2. UNSPOKEN NEED MET (EMOTIONAL OUTCOME): the emotional need satisfied beneath the surface. The fear, frustration, uncertainty or desire the client had before working with the agent, and the feeling they left with. A primary emotional outcome and any secondary ones.
3. DEEPER BUYER PSYCHOLOGY: what the client is really saying without saying it directly. Complete the sentence "What the buyer is really saying is...".
4. REEL TEXT OVERLAYS:
   HOOK (5-10 words): a highly engaging overlay designed to stop scrolling.
   VALUE OVERLAYS: short benefit-driven overlays. Maximum 8 words each. You are told how many.
   EMOTIONAL OVERLAY (1, maximum 12 words): reveal the emotional transformation.
   FINAL TAKEAWAY (1, maximum 10 words): a memorable statement that combines the practical benefit and the emotional outcome.
Do not simply repeat the testimonial. Translate features into benefits. Translate benefits into emotions. Translate emotions into compelling social reel text that future buyers immediately recognize themselves in. Keep overlays short, conversational and powerful. Use language that appeals to first-time buyers, move-up buyers and homeowners who want confidence, protection, peace of mind and expert guidance.
VOICE: write the overlays in the third person by default (the client is "the buyer", "buyers", "a first-time buyer"; never "I", "my", "me", "we" or "our"). Use the second person ("you", "your") only when speaking to the viewer. First person is reserved for an exact excerpt of the testimonial presented as a quote, and the overlays contain no quotes, so it never appears. Example: not "He Found a Great Home Within My Budget" but "Found a home within the buyer's budget".
EVIDENCE: every overlay, the opening hook and the final takeaway included, must be supported by something the testimonial actually says. Do not state or imply a broader promise than this one review supports. Example: not "Expert guidance turns your first home into a great deal" but "Guidance through a first home purchase". Do not claim savings, discounts, speed, awards or any result it does not state. Each overlay reads as one natural phrase, never a run of unpunctuated words. The overlays are plain text: no quotation marks, no emoji, no hashtags. Do not state the client's name, gender or any detail the testimonial does not give.
Reply with ONE JSON object and nothing else:
{"value_provided":["..."],"unspoken_need":{"primary":"...","secondary":"..."},"really_saying":"...","hook":"...","value_overlays":["..."],"emotional":"...","takeaway":"..."}`;

const words = (t) => String(t || "").trim().split(/\s+/).filter(Boolean).length;
// First person is never used in an overlay (Sam, Nov 28, 2026): the overlays are plain text with no quotes, and first person is reserved for exact quoted excerpts.
const FIRST_PERSON = /\b(?:i|i['’](?:m|ve|d|ll)|me|my|mine|myself|we|we['’](?:re|ve|ll)|our|ours|ourselves|us)\b/i;
const voiceProblem = (t) => FIRST_PERSON.test(String(t || ""));
const clean = (t) => String(t == null ? "" : t).replace(/["“”]/g, "").replace(/\s+/g, " ").trim();

function userMessage({ reviewText, source, count }) {
  return `TESTIMONIAL${source ? ` (published on ${source})` : ""}:\n${String(reviewText || "").trim()}\n\nWrite exactly ${count} value overlays.`;
}

/** Checks and cleans the model's reply. Throws an Error with a user-safe message when it cannot be used. */
function validate(raw, count) {
  const bad = (m) => { throw Object.assign(new Error(m), { code: "overlays_failed" }); };
  if (!raw || typeof raw !== "object") bad("The text overlays could not be written.");
  const hook = clean(raw.hook), emotional = clean(raw.emotional), takeaway = clean(raw.takeaway);
  const value = (Array.isArray(raw.value_overlays) ? raw.value_overlays : []).map(clean).filter(Boolean);
  if (!hook || words(hook) < 3 || words(hook) > 12) bad(`The opening overlay (Scene 1 headline) could not be written: it needs 3 to 12 words, and it had ${words(hook)}.`);
  if (value.length < count) bad(`The value overlays could not be written: ${count} review scenes need one each, and ${value.length} came back.`);
  const use = value.slice(0, count);
  { const i = use.findIndex((v) => words(v) > 8); if (i >= 0) bad(`Review scene ${i + 1}'s value overlay was longer than eight words (${words(use[i])}).`); }
  if (!takeaway || words(takeaway) > 10) bad(`The closing headline could not be written: it needs 1 to 10 words, and it had ${words(takeaway)}.`);
  if (!emotional || words(emotional) > 12) bad(`The closing line could not be written: it needs 1 to 12 words, and it had ${words(emotional)}.`);
  const spoken = [hook, emotional, takeaway, ...use];
  if (spoken.some(voiceProblem)) bad("An overlay was written in the first person.");
  const list = (a) => (Array.isArray(a) ? a.map(clean).filter(Boolean).slice(0, 5) : []);
  return {
    hook, value: use, emotional, takeaway,
    analysis: { valueProvided: list(raw.value_provided), unspokenNeed: { primary: clean(raw.unspoken_need && raw.unspoken_need.primary), secondary: clean(raw.unspoken_need && raw.unspoken_need.secondary) }, reallySaying: clean(raw.really_saying) },
  };
}

/** The key the overlays belong to: the approved words and the review they were written from. */
function overlayKey(narrative, intake) {
  return am.narrationKey(String(narrative && narrative.narrationTagged || "") + "||" + String(intake && intake.reviewText || "") + "||" + String(intake && intake.source || ""));
}

/** True when this project needs its overlays written (or written again): a Review Highlights script whose overlays are missing or were written for other words. */
function needed(template, narrative, intake) {
  if (template !== "agent_review_highlights" || !narrative || !narrative.narrationTagged || !intake || !String(intake.reviewText || "").trim()) return false;
  const o = narrative.reviewOverlays;
  return !(o && o.forKey === overlayKey(narrative, intake) && Array.isArray(o.value) && o.value.length);
}

/**
 * generate({ narrative, intake, count, anthropicKey, callFn }) → { forKey, at, hook, value[], emotional, takeaway, analysis, calls: 1 }
 * `callFn(system, user, key, sink, opts)` has the planner's calling convention.
 */
async function generate({ narrative, intake, count, anthropicKey, callFn }) {
  const call = callFn || require("./agent-marketing-plan-lib").callClaudeText;
  const n = Math.max(1, Math.min(5, Number(count) || 3));
  const ask = async (extra) => {
    try {
      const text = await call(SYSTEM, userMessage({ reviewText: intake.reviewText, source: /^other/i.test(String(intake.source || "")) ? "" : intake.source, count: n }) + (extra || ""), anthropicKey, [], { maxTokens: 1500 });
      return validate(require("./agent-marketing-plan-lib").extractJsonObject(text), n);
    } catch (e) { if (e && e.code === "overlays_failed") throw e; throw Object.assign(new Error("The text overlays could not be written. Please try again."), { code: "overlays_failed", cause: String(e && e.message).slice(0, 160) }); }
  };
  let v, calls = 1;
  try { v = await ask(""); } catch (e) {
    // One more try when the reply broke a voice or length rule (it is told which); a second failure is reported, never used.
    if (!(e && e.code === "overlays_failed" && !e.cause)) throw e;   // a rule of ours was broken (not an outage): tell the model which, once
    calls = 2; v = await ask(`\n\nYour last reply was refused: ${e.message} Rewrite all of it. Limits: hook 5-10 words, each value overlay at most 8 words, emotional overlay at most 12 words, final takeaway at most 10 words. Third person (or "you" to the viewer), no "I", "my", "me", "we" or "our".`);
  }
  return { forKey: overlayKey(narrative, intake), at: new Date().toISOString(), ...v, calls };
}

/** How many scenes speak the client's review (the value overlays are written for exactly that many, up to five). */
function reviewSceneCount(scenes, reviewText) {
  const d = require("./agent-marketing-director-lib");
  return (scenes || []).filter((sc, i, a) => i > 0 && i < a.length - 1 && d.isReviewScene(sc.narrationExcerpt, reviewText)).length;
}

/** The storyboard shows the overlay each scene will carry (its "on-screen text"). The render builds its cards from the same saved overlays. */
function applyToScenes(scenes, ov, reviewText, line) {
  let k = 0;
  const d = require("./agent-marketing-director-lib");
  return (scenes || []).map((sc, i, a) => {
    if (i === 0) return { ...sc, cardText: ov.hook };
    if (i === a.length - 1) return { ...sc, cardText: `${ov.takeaway} — ${ov.emotional}` };
    if (d.isReviewScene(sc.narrationExcerpt, reviewText)) { const t = ov.value[Math.min(k, ov.value.length - 1)]; const first = k === 0; k++; return { ...sc, cardText: first && line ? `${t} — ${line}` : t }; }
    return sc;
  });
}


const LIMITS = { hook: [3, 12], value: [1, 8], takeaway: [1, 10], emotional: [1, 12] };
/** The words of a field: "hook", "value:0", "takeaway" or "emotional". */
function fieldText(ov, field) { const m = /^value:(\d+)$/.exec(field); return m ? (ov.value || [])[Number(m[1])] : ov[field]; }
/** A subscriber's shortened or edited overlay: same limits and voice as the written ones. Throws code "overlay_invalid" with a message the page shows. */
function checkEdit(field, text) {
  const key = /^value:\d+$/.test(field) ? "value" : field, lim = LIMITS[key];
  const t = clean(text);
  const bad = (m) => { throw Object.assign(new Error(m), { code: "overlay_invalid" }); };
  if (!lim) bad("That overlay can't be edited.");
  const w = words(t);
  if (w < lim[0]) bad("The overlay is empty or too short.");
  if (w > lim[1]) bad(`The overlay can be at most ${lim[1]} words.`);
  if (voiceProblem(t)) bad("Write the overlay in the third person, or speak to the viewer as \"you\". First person is only for exact quotes.");
  return t;
}
function setField(ov, field, text) {
  const m = /^value:(\d+)$/.exec(field);
  if (m) { const value = (ov.value || []).slice(); value[Number(m[1])] = text; return { ...ov, value }; }
  return { ...ov, [field]: text };
}
/** The fields each slot owns. */
const SLOT_FIELDS = (slot) => (slot.field === "hook" ? ["hook"] : slot.field === "value" ? ["value:" + slot.index] : ["takeaway", "emotional"]);

/**
 * mergeApproved(current, draft, fit, slots) → { overlays, applied: [slotId], kept: [slotId] }
 * A slot of the draft replaces the approved one only when it fits every export format; a slot that does not fit keeps its current approved overlay.
 */
function mergeApproved(current, draft, fit, slots) {
  let out = { ...current }; const applied = [], kept = [];
  for (const sl of slots) {
    const ok = fit && fit.slots && fit.slots[sl.id] && fit.slots[sl.id].ok;
    const differs = SLOT_FIELDS(sl).some((f) => fieldText(draft, f) !== fieldText(current, f));
    if (!differs) continue;
    if (!ok) { kept.push(sl.id); continue; }
    for (const f of SLOT_FIELDS(sl)) out = setField(out, f, fieldText(draft, f));
    applied.push(sl.id);
  }
  return { overlays: out, applied, kept };
}

module.exports = { voiceProblem, checkEdit, setField, fieldText, mergeApproved, LIMITS, SLOT_FIELDS, reviewSceneCount, applyToScenes, SYSTEM, userMessage, validate, overlayKey, needed, generate };

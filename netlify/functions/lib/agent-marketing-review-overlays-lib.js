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
Every value overlay must be supported by something the testimonial actually says: do not claim savings, discounts, speed, awards or any result it does not state. Each overlay reads as one natural phrase, never a run of unpunctuated words. The overlays are plain text: no quotation marks, no emoji, no hashtags. Do not state the client's name, gender or any detail the testimonial does not give.
Reply with ONE JSON object and nothing else:
{"value_provided":["..."],"unspoken_need":{"primary":"...","secondary":"..."},"really_saying":"...","hook":"...","value_overlays":["..."],"emotional":"...","takeaway":"..."}`;

const words = (t) => String(t || "").trim().split(/\s+/).filter(Boolean).length;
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
  if (!hook || words(hook) < 3 || words(hook) > 12) bad("The opening overlay could not be written.");
  if (value.length < count) bad("The value overlays could not be written.");
  const use = value.slice(0, count);
  if (use.some((v) => words(v) > 8)) bad("A value overlay was longer than eight words.");
  if (!emotional || words(emotional) > 12 || !takeaway || words(takeaway) > 10) bad("The closing overlays could not be written.");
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
  let raw;
  try {
    const text = await call(SYSTEM, userMessage({ reviewText: intake.reviewText, source: /^other/i.test(String(intake.source || "")) ? "" : intake.source, count: n }), anthropicKey, [], { maxTokens: 1500 });
    raw = require("./agent-marketing-plan-lib").extractJsonObject(text);
  } catch (e) { throw Object.assign(new Error("The text overlays could not be written. Please try again."), { code: "overlays_failed", cause: String(e && e.message).slice(0, 160) }); }
  const v = validate(raw, n);
  return { forKey: overlayKey(narrative, intake), at: new Date().toISOString(), ...v, calls: 1 };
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

module.exports = { reviewSceneCount, applyToScenes, SYSTEM, userMessage, validate, overlayKey, needed, generate };

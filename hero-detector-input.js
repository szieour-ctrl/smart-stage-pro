// hero-detector-input.js — what Claude Vision is sent for Hero Shot detection (browser global `HeroDetectorInput`, also require()-able).
// Phase 1d (Dec 16, 2026). The Vision API resizes an image before the model sees it when EITHER the long edge OR the visual-token
// budget is exceeded, and the model answers in the pixels of the resized image. So the image we send must satisfy both limits,
// otherwise pixel answers come back in a space nobody told us about.
//   visual tokens = ceil(width/28) * ceil(height/28)
//   Standard tier (every model before Claude 4.7): long edge <= 1568 px AND <= 1568 visual tokens
//   High-resolution tier (Claude 4.7 and later):   long edge <= 2576 px AND <= 4784 visual tokens (we keep a 1536 px cap)
// Source: https://platform.claude.com/docs/en/build-with-claude/vision
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HeroDetectorInput = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // The model used for Hero Shot detection. The server sends exactly this string; the browser reads the tier from it.
  const MODEL = 'claude-sonnet-4-6';
  const PATCH = 28;
  const TIERS = {
    standard: { name: 'standard', maxLongEdge: 1568, maxVisualTokens: 1568, ourLongEdgeCap: 1568 },
    high: { name: 'high-resolution', maxLongEdge: 2576, maxVisualTokens: 4784, ourLongEdgeCap: 1536 },
  };
  const visualTokens = (w, h) => Math.ceil(w / PATCH) * Math.ceil(h / PATCH);
  // "claude-sonnet-4-6" -> 4.6, "claude-opus-4-7" -> 4.7, "claude-sonnet-5-5" -> 5.5. Dated or unknown IDs fall back to standard.
  function modelVersion(id) {
    const m = /^claude-(?:[a-z]+-)?(\d+)-(\d{1,2})(?:-|$)/.exec(String(id || '')) || /^claude-(\d+)-(\d{1,2})-[a-z]+/.exec(String(id || ''));
    return m ? Number(m[1]) + Number(m[2]) / 100 : null;
  }
  function tierFor(id) { const v = modelVersion(id); return v !== null && v >= 4.07 ? TIERS.high : TIERS.standard; }
  const withinLimits = (w, h, t) => Math.max(w, h) <= t.maxLongEdge && visualTokens(w, h) <= t.maxVisualTokens;
  // The size to send for an original of ow x oh: never larger than the original, aspect ratio kept, both limits met.
  // Standard tier: the longest side in whole 28 px steps that fits (3:2 -> 1344 x 896 = 1,536 tokens).
  function fit(ow, oh, id) {
    const t = tierFor(id === undefined ? MODEL : id);
    const long = Math.max(ow, oh), short = Math.min(ow, oh);
    let w = ow, h = oh;
    if (t === TIERS.high) {
      if (long > t.ourLongEdgeCap) { const s = t.ourLongEdgeCap / long; w = Math.max(1, Math.round(ow * s)); h = Math.max(1, Math.round(oh * s)); }
    } else if (!(Math.max(ow, oh) <= t.ourLongEdgeCap && visualTokens(ow, oh) <= t.maxVisualTokens)) {
      for (let L = Math.floor(Math.min(t.ourLongEdgeCap, long) / PATCH) * PATCH; L >= PATCH; L -= PATCH) {
        const S = Math.max(1, Math.round(L * short / long));
        if (visualTokens(L, S) <= t.maxVisualTokens) { w = ow >= oh ? L : S; h = ow >= oh ? S : L; break; }
      }
    }
    return { w, h };
  }
  // Everything the diagnostic JSON records about the resolution rules in force for a given encoded size.
  function describe(w, h, id) {
    const model = id === undefined ? MODEL : id, t = tierFor(model);
    const tokens = visualTokens(w, h);
    return { model, tier: t.name, maxLongEdge: t.maxLongEdge, maxVisualTokens: t.maxVisualTokens, ourLongEdgeCap: t.ourLongEdgeCap,
      encoded: { w, h }, visualTokens: tokens, withinLimits: withinLimits(w, h, t), wouldBeResizedByApi: !withinLimits(w, h, t) };
  }
  return { MODEL, PATCH, TIERS, visualTokens, modelVersion, tierFor, withinLimits, fit, describe };
});

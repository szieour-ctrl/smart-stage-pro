// hero-framing.js — Hero Shot composition geometry (browser global `HeroFraming`, also require()-able).
//
// Vision answers WHERE THE SUBJECT IS (subject box, surrounding architecture, focal point).
// This file answers WHAT TO PHOTOGRAPH: an exact 3:2 capture rectangle in whole source
// pixels, so the later 3:2 pre-crop in callStageAPI() has nothing left to cut off.
//
// All boxes passed in and out are fractions (0–1) of the source image: {x, y, w, h}.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HeroFraming = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const SUBJECT_PAD = 0.06;       // breathing room around the preferred area, per side
  const AI_MIN_WIDTH = 0.28;      // AI never frames tighter than this share of the widest 3:2
  const USER_MIN_WIDTH = 0.15;    // subscriber may go tighter
  const CONTEXT_WIDEN_LIMIT = 1.5; // context may widen the subject's own frame by at most this much
  const SAME_SUBJECT_IOU = 0.6;
  const SAME_FRAME_IOU = 0.5;
  const SAME_PHOTO_IOU = 0.8;      // frames this alike give the same photograph, whatever the subject label

  // Framing profiles. `legacy` is exactly the constants above and is what every subscriber still gets.
  // The others are the Phase 1 composition experiment (administrator only): each category frames, and is judged, on its own terms.
  //   pad            breathing room around the kept area, per side
  //   minWidth       narrowest frame, as a share of the widest 3:2
  //   widen          how far context may widen the subject's own frame (1 = ignore context)
  //   useContext     whether Vision's context box is honoured at all
  //   minProminence  the subject must fill at least this share of the capture's area (checked before any generation)
  //   minVisual      the same check on VISUAL prominence (geometric share × how much of the box the subject really fills)
  //   maxSourceUse   the capture may use at most this share of the source's area (a larger one repeats the original)
  //   minCapturePx   narrowest capture, in source pixels, that still holds enough detail for a 1536px input
  const PROFILES = {
    legacy:        { pad: SUBJECT_PAD, minWidth: AI_MIN_WIDTH, widen: CONTEXT_WIDEN_LIMIT, useContext: true },
    environmental: { pad: 0.08, minWidth: 0.45, widen: 1.25, useContext: false, minProminence: 0.30, minVisual: 0.18, maxSourceUse: 0.65, minCapturePx: 1000 },
    // Furniture groupings and dining sets (R08, R09): a zone, framed more tightly than a whole-room shot.
    grouping:      { pad: 0.08, minWidth: 0.22, widen: 1.0,  useContext: false, minProminence: 0.25, minVisual: 0.15, maxSourceUse: 0.80, minCapturePx: 700 },
    feature:       { pad: 0.14, minWidth: 0.18, widen: 1.0,  useContext: false, minProminence: 0.15, minVisual: 0.10, maxSourceUse: 0.60, minCapturePx: 700 },
    // Reserved for the future Hero Fixture Macro category (faucets, hardware, finishes). Defined so the framing code is ready for it;
    // nothing selects it yet — categoryFor() never returns "macro" while `enabled` is false.
    macro:         { pad: 0.10, minWidth: 0.08, widen: 1.0,  useContext: false, minProminence: 0.35, maxSourceUse: 0.30, minCapturePx: 500, enabled: false },
  };

  // Which framing profile a shot gets. Decided from the rule Vision matched, not from anything Vision says about itself.
  const ENVIRONMENTAL_RULES = ['R01_ROOM_MASTER_HERO', 'R02_OPEN_PLAN_LIFESTYLE_HERO', 'R03_FOREGROUND_DEPTH_HERO',
    'R12_INDOOR_OUTDOOR_CONNECTION_HERO'];
  const GROUPING_RULES = ['R08_FURNITURE_GROUPING_HERO', 'R09_DINING_TABLE_HERO'];
  // Rules whose small, close shots are candidates for the future Hero Fixture Macro category. Only labelled for now.
  const MACRO_CANDIDATE_RULES = ['R06_SINK_HERO', 'R11_FIXTURE_DETAIL'];
  function categoryFor(shot) {
    const c = shot && shot.category;
    if (c === 'macro' && PROFILES.macro.enabled) return 'macro';
    if (c === 'environmental' || c === 'feature' || c === 'grouping') return c;
    const rule = shot && shot.rule_id;
    return ENVIRONMENTAL_RULES.includes(rule) ? 'environmental' : GROUPING_RULES.includes(rule) ? 'grouping' : 'feature';
  }
  const isMacroCandidate = shot => MACRO_CANDIDATE_RULES.includes(shot && shot.rule_id);

  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

  // Returns a usable box inside the image, or null.
  function cleanBox(b) {
    if (!b || ![b.x, b.y, b.w, b.h].every(n => typeof n === 'number' && isFinite(n))) return null;
    const x1 = clamp(b.x, 0, 1), y1 = clamp(b.y, 0, 1);
    const x2 = clamp(b.x + b.w, 0, 1), y2 = clamp(b.y + b.h, 0, 1);
    return x2 - x1 > 0.01 && y2 - y1 > 0.01 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
  }

  function union(a, b) {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
  }

  // Widest 3:2 frame (width = 3k px) that fits in the image, expressed as k.
  const maxUnits = (W, H) => Math.max(1, Math.floor(Math.min(W / 3, H / 2)));
  const minUnits = (W, H, share) => Math.max(1, Math.round(maxUnits(W, H) * share));

  // Build a frame of 3k × 2k px at the wanted top-left, kept inside the image.
  function frame(k, left, top, W, H) {
    const cw = 3 * k, ch = 2 * k;
    const x = clamp(Math.round(left), 0, W - cw), y = clamp(Math.round(top), 0, H - ch);
    return { x: x / W, y: y / H, w: cw / W, h: ch / H };
  }

  function toPixels(box, W, H) {
    return { x: Math.round(box.x * W), y: Math.round(box.y * H), w: Math.round(box.w * W), h: Math.round(box.h * H) };
  }

  function contains(outer, inner, W, H) {
    const o = toPixels(outer, W, H), i = toPixels(inner, W, H), t = 1;
    return i.x >= o.x - t && i.y >= o.y - t && i.x + i.w <= o.x + o.w + t && i.y + i.h <= o.y + o.h + t;
  }

  // shot: { subject_bbox | bbox, context_bbox?, focal_point? }
  // Returns { box, subjectFits, contextFits }.
  // `tighten` (used only to keep two different subjects distinct) halves the padding and lowers the minimum width.
  function computeCapture(shot, W, H, profileName, tighten) {
    const base = PROFILES[profileName] || PROFILES.legacy;
    const P = tighten ? { ...base, pad: base.pad * 0.5, minWidth: base.minWidth * 0.6 } : base;
    const subject = cleanBox(shot.subject_bbox) || cleanBox(shot.bbox) || { x: 0, y: 0, w: 1, h: 1 };
    const context = P.useContext === false ? null : cleanBox(shot.context_bbox);
    const preferred = context ? union(subject, context) : subject;
    const fp = shot.focal_point;
    const focal = fp && isFinite(fp.x) && isFinite(fp.y) && typeof fp.x === 'number'
      ? { x: clamp(fp.x, subject.x, subject.x + subject.w), y: clamp(fp.y, subject.y, subject.y + subject.h) }
      : { x: subject.x + subject.w / 2, y: subject.y + subject.h / 2 };

    const kMax = maxUnits(W, H);
    const unitsFor = (b, pad) => Math.ceil(Math.max(b.w * W * (1 + 2 * pad) / 3, b.h * H * (1 + 2 * pad) / 2));
    // What has to stay inside: context + subject if it fits, otherwise the subject alone.
    // Context is dropped when honouring it would shrink the subject into a room shot.
    const forSubject = Math.max(unitsFor(subject, 0), minUnits(W, H, P.minWidth));
    let keep = preferred;
    if (unitsFor(preferred, 0) > Math.min(kMax, forSubject * P.widen)) keep = subject;
    const k = clamp(unitsFor(keep, P.pad), minUnits(W, H, P.minWidth), kMax);

    const place = (focalPx, lo, size, frameSize, limit) => {
      // Centre on the focal point, then slide only as far as needed to keep `keep` inside.
      let start = focalPx - frameSize / 2;
      if (size <= frameSize) start = clamp(start, lo + size - frameSize, lo);
      else start = clamp(start, lo, lo + size - frameSize); // too big: stay within it
      return clamp(start, 0, limit - frameSize);
    };
    const left = place(focal.x * W, keep.x * W, keep.w * W, 3 * k, W);
    const top = place(focal.y * H, keep.y * H, keep.h * H, 2 * k, H);
    const box = frame(k, left, top, W, H);
    return { box, subjectFits: contains(box, subject, W, H), contextFits: contains(box, preferred, W, H),
      metrics: { ...captureMetrics(shot, box, W, H, profileName), subjectFits: contains(box, subject, W, H) } };
  }

  // The numbers behind one automatic composition, recorded with the shot: what Vision boxed, what SSP calculated,
  // how prominent the subject is in that frame and how much of the source the frame uses.
  function captureMetrics(shot, box, W, H, profileName) {
    const subject = cleanBox(shot.subject_bbox) || cleanBox(shot.bbox) || { x: 0, y: 0, w: 1, h: 1 };
    const context = cleanBox(shot.context_bbox);
    const r = n => Math.round(n * 1000) / 1000;
    const fill = typeof shot.subject_fill === 'number' && isFinite(shot.subject_fill) ? clamp(shot.subject_fill, 0.05, 1) : null;
    const inter = overlap(subject, box).aInB * subject.w * subject.h;   // part of the subject that lies inside the frame
    return {
      profile: PROFILES[profileName] ? profileName : 'legacy',
      visionSubject: subject, visionContext: context, finalCapture: box,
      capturePx: { w: Math.round(box.w * W), h: Math.round(box.h * H) },
      subjectAreaShare: r(inter / (box.w * box.h)),            // prominence: share of the capture the subject fills
      subjectWidthShare: r(Math.min(subject.w, box.w) / box.w),
      // Geometric prominence counts the whole box, floor and rug included. Vision also reports how much of its box the
      // subject really fills (subject_fill, same call); visual prominence is the product. null when Vision gave no fill.
      subjectFill: fill,
      visualProminence: fill == null ? null : r((inter / (box.w * box.h)) * fill),
      sourceUsedPct: r((box.w * box.h)),                        // share of the source photograph the capture uses
    };
  }

  // The geometric version of the post-generation prominence check, run before anything is generated.
  // Returns { pass, reasons[] }. The legacy profile has no thresholds and always passes.
  function prominenceGate(metrics, profileName) {
    const P = PROFILES[profileName];
    const reasons = [];
    if (!P || P.minProminence === undefined) return { pass: true, reasons };
    if (metrics.subjectAreaShare < P.minProminence) reasons.push(`subject fills only ${Math.round(metrics.subjectAreaShare * 100)}% of the frame (needs ${Math.round(P.minProminence * 100)}%)`);
    if (metrics.visualProminence != null && P.minVisual !== undefined && metrics.visualProminence < P.minVisual) reasons.push(`the subject itself fills only about ${Math.round(metrics.visualProminence * 100)}% of the frame (needs ${Math.round(P.minVisual * 100)}%)`);
    if (metrics.sourceUsedPct > P.maxSourceUse) reasons.push(`uses ${Math.round(metrics.sourceUsedPct * 100)}% of the photo, so it repeats the original (limit ${Math.round(P.maxSourceUse * 100)}%)`);
    if (metrics.capturePx.w < P.minCapturePx) reasons.push(`only ${metrics.capturePx.w}px wide in the source, too little detail`);
    return { pass: reasons.length === 0, reasons };
  }

  // Phase 1 composition plan: frame every shot with its own category profile and record the numbers, then sort each into
  //   recommended — preselected in the Selector
  //   available   — marginal but possibly useful: shown, NOT preselected, open to manual selection and Refine Composition
  //   excluded    — effectively the whole source, or a near-identical repeat of a stronger shot: not offered at all
  // `all` is recommended + available in the order Vision gave them. Every reason is carried, nothing is hidden silently.
  const FULL_SOURCE_USE = 0.90;     // a capture this large is the source photograph again

  // How strong a composition is: how prominent the subject really is, whether it is complete in the frame, and how
  // distinct the frame is from the source photograph.
  const strength = m => (m.visualProminence != null ? m.visualProminence : m.subjectAreaShare) * 0.5 + (m.subjectFits ? 0.3 : 0) + (1 - m.sourceUsedPct) * 0.2;
  const sameSubject = (a, b) => {
    if (identity(a) && identity(a) === identity(b)) return true;
    const ba = cleanBox(a.subject_bbox) || cleanBox(a.bbox), bb = cleanBox(b.subject_bbox) || cleanBox(b.bbox);
    return !!(ba && bb && overlap(ba, bb).iou >= SAME_SUBJECT_IOU);
  };

  function planComposition(shots, W, H) {
    const build = (s, tighten) => {
      const category = categoryFor(s);
      const ai = computeCapture(s, W, H, category, tighten);
      return { ...s, category, capture: ai.box, metrics: ai.metrics, gate: prominenceGate(ai.metrics, category), macroCandidate: isMacroCandidate(s), reframed: !!tighten };
    };
    const excluded = [], live = [];
    shots.forEach(s => {
      const p = build(s, false);
      if (p.metrics.sourceUsedPct > FULL_SOURCE_USE) excluded.push({ shot: p, reasons: [`uses ${Math.round(p.metrics.sourceUsedPct * 100)}% of the photo — effectively the original`] });
      else live.push(p);
    });

    // Near-identical frames: keep the stronger composition. Two DIFFERENT subjects that landed on the same frame first
    // get tighter, subject-specific framing; only if they are still the same photograph is the weaker one dropped.
    const accepted = [];
    [...live].sort((a, b) => strength(b.metrics) - strength(a.metrics)).forEach(c => {
      const twin = accepted.find(t => overlap(c.capture, t.capture).iou >= SAME_PHOTO_IOU);
      if (!twin) { accepted.push(c); return; }
      if (!sameSubject(c, twin)) {
        const c2 = build(c, true), t2 = build(twin, true);
        const stillTwin = overlap(c2.capture, t2.capture).iou >= SAME_PHOTO_IOU;
        const clashes = accepted.some(o => o !== twin && (overlap(c2.capture, o.capture).iou >= SAME_PHOTO_IOU || overlap(t2.capture, o.capture).iou >= SAME_PHOTO_IOU));
        if (!stillTwin && !clashes && c2.metrics.sourceUsedPct <= FULL_SOURCE_USE) {
          accepted[accepted.indexOf(twin)] = t2; accepted.push(c2);
          return;
        }
      }
      excluded.push({ shot: c, reasons: [`near-identical to shot ${twin.id}, which is the stronger composition`] });
    });
    const kept = live.filter(s => accepted.some(a => a.id === s.id)).map(s => accepted.find(a => a.id === s.id));

    const alike = findSimilar(kept);
    let all = kept.map(s => {
      const reasons = [...s.gate.reasons];
      if (s.reframed) reasons.push('framed tighter to stay distinct from a similar shot');
      if (alike[s.id]) reasons.push(`similar to shot ${alike[s.id]}`);
      // a note about tighter framing does not make a shot marginal; the gate and similarity do
      const marginal = s.gate.reasons.length > 0 || !!alike[s.id];
      return { ...s, tier: marginal ? 'available' : 'recommended', reasons };
    });
    // At most one environmental overview is recommended per photograph: the strongest. Others stay available.
    const envBest = all.filter(s => s.tier === 'recommended' && s.category === 'environmental').sort((a, b) => strength(b.metrics) - strength(a.metrics))[0];
    all = all.map(s => (s.tier === 'recommended' && s.category === 'environmental' && s !== envBest)
      ? { ...s, tier: 'available', reasons: [...s.reasons, `only one overview is recommended per photo (shot ${envBest.id} is stronger)`] } : s);
    all = applyContainment(all);
    return { all, recommended: all.filter(s => s.tier === 'recommended'), available: all.filter(s => s.tier === 'available'), excluded };
  }


  // ---- Phase 1c (administrator only; planComposition is only called for the composition experiment) ----

  // Subject containment (thresholds approved Dec 16, 2026): two shots are the same composition only when ALL THREE hold:
  //   at least 80% of the smaller subject box lies inside the larger one,
  //   at least 70% of the smaller capture lies inside the larger one, and
  //   the two captures' IoU is at least 40%.
  // Then the weaker (existing strength comparison) is demoted to Available — never excluded, and still open to manual selection.
  // A tight close-up inside a wide frame fails the IoU test, so a distinct feature is never demoted for sitting inside another.
  const CONTAINMENT = 0.80, CAPTURE_CONTAINMENT = 0.70, CAPTURE_IOU = 0.40;
  const VERSION = { composition: 'v2', phase: '1c', containment: { subject: CONTAINMENT, captureInside: CAPTURE_CONTAINMENT, captureIou: CAPTURE_IOU } };
  const subjectOf = s => cleanBox(s.subject_bbox) || cleanBox(s.bbox);
  const area = b => b.w * b.h;
  function containment(a, b) {
    const sa = subjectOf(a), sb = subjectOf(b);
    if (!sa || !sb || !a.capture || !b.capture) return null;
    const ov = overlap(sa, sb);
    const aSmaller = area(sa) <= area(sb);
    const subjectInside = aSmaller ? ov.aInB : ov.bInA;
    if (subjectInside < CONTAINMENT) return null;
    const oc = overlap(a.capture, b.capture);
    const captureInside = area(a.capture) <= area(b.capture) ? oc.aInB : oc.bInA;
    if (captureInside < CAPTURE_CONTAINMENT || oc.iou < CAPTURE_IOU) return null;
    return { innerId: aSmaller ? a.id : b.id, outerId: aSmaller ? b.id : a.id, subjectInside, captureInside, frameOverlap: oc.iou };
  }

  function applyContainment(all) {
    const pool = all.filter(s => s.tier === 'recommended').sort((a, b) => strength(b.metrics) - strength(a.metrics));
    const demoted = new Map();
    pool.forEach(keep => {
      if (demoted.has(keep.id)) return;
      pool.forEach(other => {
        if (other === keep || demoted.has(other.id) || demoted.has(keep.id)) return;
        if (strength(other.metrics) > strength(keep.metrics)) return; // `keep` is the stronger of the pair
        const c = containment(keep, other);
        if (c) demoted.set(other.id, { by: keep.id, byName: keep.name, ...c });
      });
    });
    const kept = new Map();
    demoted.forEach((d, loserId) => { if (!kept.has(d.by)) kept.set(d.by, { other: loserId, ...d }); });
    return all.map(s => {
      const d = demoted.get(s.id);
      if (d) {
        const reason = `same composition as shot ${d.by}${d.byName ? ' (' + d.byName + ')' : ''}: ${Math.round(d.subjectInside * 100)}% of the smaller subject lies inside the larger and ${Math.round(d.captureInside * 100)}% of the smaller capture lies inside the larger (frames overlap ${Math.round(d.frameOverlap * 100)}%); shot ${d.by} is the stronger composition`;
        return { ...s, tier: 'available', reasons: [...s.reasons, reason], containment: { role: 'demoted', other: d.by, subjectInside: d.subjectInside, captureInside: d.captureInside } };
      }
      const k = kept.get(s.id);
      return k ? { ...s, containment: { role: 'kept', other: k.other, subjectInside: k.subjectInside, captureInside: k.captureInside } } : s;
    });
  }

  // Diagnostic flags (information only: they never change a tier, a gate or a recommendation).
  //   SMALL_SUBJECT     the subject box is under 6% of the photo, so a small error in Vision's box moves the crop off the object
  //   CLIPPED_BY_SOURCE a fixture's subject box touches the edge of the source photo and may be cut by it
  //   AT_CAPTURE_EDGE   the subject sits within 2% of the capture frame's edge, or is cut by it
  //   LOW_NATIVE_RES    the capture is under 1000 source pixels wide (the strictest existing floor, environmental)
  const DIAG = { smallSubjectArea: 0.06, sourceEdge: 0.01, captureEdge: 0.02, nativeWidthPx: 1000 };
  function diagnosticFlags(shot) {
    const flags = [];
    const sub = subjectOf(shot);
    if (!sub) return flags;
    const pct = n => Math.round(n * 1000) / 10 + '%';
    if (area(sub) < DIAG.smallSubjectArea) {
      const cues = [];
      const f = shot.focal_point;
      if (f && Number.isFinite(f.x) && Number.isFinite(f.y) && !(f.x >= sub.x && f.x <= sub.x + sub.w && f.y >= sub.y && f.y <= sub.y + sub.h)) cues.push("Vision's focal point lies outside its own subject box");
      if (shot.confidence && shot.confidence !== 'high') cues.push(`Vision confidence ${shot.confidence}`);
      if (shot.subject_fill != null && shot.subject_fill < 0.5) cues.push(`subject fills only ${Math.round(shot.subject_fill * 100)}% of its box`);
      flags.push({ code: 'SMALL_SUBJECT', label: 'Small subject — localization uncertain', detail: `subject box is ${pct(area(sub))} of the photo${cues.length ? '; ' + cues.join('; ') : ''}` });
    }
    const fixture = !!shot.macroCandidate || isMacroCandidate(shot);
    if (fixture) {
      const e = [];
      if (sub.x <= DIAG.sourceEdge) e.push('left');
      if (sub.y <= DIAG.sourceEdge) e.push('top');
      if (sub.x + sub.w >= 1 - DIAG.sourceEdge) e.push('right');
      if (sub.y + sub.h >= 1 - DIAG.sourceEdge) e.push('bottom');
      if (e.length) flags.push({ code: 'CLIPPED_BY_SOURCE', label: 'Fixture possibly clipped by the source photo', detail: `subject box touches the ${e.join(' and ')} edge of the photo` });
    }
    const cap = shot.capture;
    if (cap && cap.w > 0 && cap.h > 0) {
      const m = { left: (sub.x - cap.x) / cap.w, top: (sub.y - cap.y) / cap.h, right: (cap.x + cap.w - sub.x - sub.w) / cap.w, bottom: (cap.y + cap.h - sub.y - sub.h) / cap.h };
      const cut = Object.keys(m).filter(k => m[k] < 0), tight = Object.keys(m).filter(k => m[k] >= 0 && m[k] < DIAG.captureEdge);
      if (cut.length) flags.push({ code: 'AT_CAPTURE_EDGE', label: 'Subject against the capture boundary', detail: `subject is cut by the ${cut.join(' and ')} edge of the capture` });
      else if (tight.length) flags.push({ code: 'AT_CAPTURE_EDGE', label: 'Subject against the capture boundary', detail: `subject is within 2% of the ${tight.join(' and ')} edge of the capture` });
    }
    const px = shot.metrics && shot.metrics.capturePx;
    if (px && px.w < DIAG.nativeWidthPx) flags.push({ code: 'LOW_NATIVE_RES', label: 'Insufficient native crop resolution', detail: `capture is ${px.w}×${px.h}px in the source (flag below ${DIAG.nativeWidthPx}px wide)` });
    return flags;
  }

  // Pairing current and proposed shots for the comparison sheet: subject identity and geometric overlap decide; the matched
  // rule only breaks ties between shots that already overlap. Shots with no honest counterpart stay in their own row.
  // Items: { subject_key, rule_id, subject_bbox, frame }.  Returns { pairs: [{ci, pi, basis}], onlyCur: [ci], onlyProp: [pi] }.
  function matchSubjects(curItems, propItems) {
    const cands = [];
    curItems.forEach((c, ci) => propItems.forEach((p, pi) => {
      const sa = cleanBox(c.subject_bbox), sb = cleanBox(p.subject_bbox);
      const si = sa && sb ? overlap(sa, sb).iou : 0;
      const fi = c.frame && p.frame ? overlap(c.frame, p.frame).iou : 0;
      const keyEq = !!identity(c) && identity(c) === identity(p);
      const ruleEq = !!c.rule_id && c.rule_id === p.rule_id;
      let score = 0, basis = '';
      if (si >= 0.3) { score = 2 + si + (keyEq ? 0.5 : 0) + (ruleEq ? 0.1 : 0); basis = keyEq ? 'same subject, boxes overlap' : 'subject boxes overlap'; }
      else if (keyEq && (si >= 0.1 || fi >= 0.3)) { score = 1 + si + fi * 0.5; basis = 'same subject, partly overlapping'; }
      else if (ruleEq && (si >= 0.1 || fi >= 0.3)) { score = 0.5 + si + fi * 0.5; basis = 'same rule, partly overlapping'; }
      if (score > 0) cands.push({ ci, pi, score, basis });
    }));
    cands.sort((a, b) => b.score - a.score);
    const usedC = new Set(), usedP = new Set(), pairs = [];
    cands.forEach(k => { if (!usedC.has(k.ci) && !usedP.has(k.pi)) { usedC.add(k.ci); usedP.add(k.pi); pairs.push({ ci: k.ci, pi: k.pi, basis: k.basis }); } });
    return { pairs, onlyCur: curItems.map((_, i) => i).filter(i => !usedC.has(i)), onlyProp: propItems.map((_, i) => i).filter(i => !usedP.has(i)) };
  }

  // Manual adjustment. Sizes stay 3:2 and inside the image.
  function moveBox(box, dxPx, dyPx, W, H) {
    const p = toPixels(box, W, H);
    return frame(Math.round(p.w / 3), p.x + dxPx, p.y + dyPx, W, H);
  }

  // Resize to widthPx, keeping the point (anchorX, anchorY — 0..1 within the frame) still.
  function resizeBox(box, widthPx, W, H, anchorX = 0.5, anchorY = 0.5) {
    const p = toPixels(box, W, H);
    const k = clamp(Math.round(widthPx / 3), minUnits(W, H, USER_MIN_WIDTH), maxUnits(W, H));
    return frame(k, p.x + (p.w - 3 * k) * anchorX, p.y + (p.h - 2 * k) * anchorY, W, H);
  }

  // Zoom 1 = widest possible 3:2 frame.
  const zoomOf = (box, W, H) => (3 * maxUnits(W, H)) / (box.w * W);
  const maxZoom = (W, H) => maxUnits(W, H) / minUnits(W, H, USER_MIN_WIDTH);
  const setZoom = (box, zoom, W, H) => resizeBox(box, (3 * maxUnits(W, H)) / clamp(zoom, 1, maxZoom(W, H)), W, H);

  function overlap(a, b) {
    const iw = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const ih = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const inter = iw * ih, areaA = a.w * a.h, areaB = b.w * b.h;
    return {
      iou: inter / (areaA + areaB - inter || 1),
      aInB: inter / (areaA || 1),   // share of a that b covers
      bInA: inter / (areaB || 1),
    };
  }

  const identity = s => String(s.subject_key || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

  // A shot is "similar to" an earlier one when it is the same subject (same identity, or
  // nearly the same subject area) in a like frame, or the frames are so alike that the
  // photographs would be the same. Partial overlap alone never counts, and nothing is removed — the caller only labels and un-preselects.
  function findSimilar(shots) {
    const out = {};
    shots.forEach((s, i) => {
      for (let j = 0; j < i; j++) {
        const t = shots[j];
        if (out[t.id]) continue;
        const sameSubject = (identity(s) && identity(s) === identity(t)) ||
          overlap(s.subject_bbox || s.bbox, t.subject_bbox || t.bbox).iou >= SAME_SUBJECT_IOU;
        const frames = overlap(s.capture, t.capture).iou;
        if (frames >= SAME_PHOTO_IOU || (sameSubject && frames >= SAME_FRAME_IOU)) { out[s.id] = t.id; break; }
      }
    });
    return out;
  }

  return { PROFILES, categoryFor, isMacroCandidate, FULL_SOURCE_USE, strength, captureMetrics, prominenceGate, planComposition, cleanBox, computeCapture, moveBox, resizeBox, setZoom, zoomOf, maxZoom, overlap, contains, toPixels, findSimilar, containment, applyContainment, diagnosticFlags, matchSubjects, DIAG, CONTAINMENT, CAPTURE_CONTAINMENT, CAPTURE_IOU, VERSION };
});

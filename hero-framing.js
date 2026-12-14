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
  function computeCapture(shot, W, H) {
    const subject = cleanBox(shot.subject_bbox) || cleanBox(shot.bbox) || { x: 0, y: 0, w: 1, h: 1 };
    const context = cleanBox(shot.context_bbox);
    const preferred = context ? union(subject, context) : subject;
    const fp = shot.focal_point;
    const focal = fp && isFinite(fp.x) && isFinite(fp.y) && typeof fp.x === 'number'
      ? { x: clamp(fp.x, subject.x, subject.x + subject.w), y: clamp(fp.y, subject.y, subject.y + subject.h) }
      : { x: subject.x + subject.w / 2, y: subject.y + subject.h / 2 };

    const kMax = maxUnits(W, H);
    const unitsFor = (b, pad) => Math.ceil(Math.max(b.w * W * (1 + 2 * pad) / 3, b.h * H * (1 + 2 * pad) / 2));
    // What has to stay inside: context + subject if it fits, otherwise the subject alone.
    // Context is dropped when honouring it would shrink the subject into a room shot.
    const forSubject = Math.max(unitsFor(subject, 0), minUnits(W, H, AI_MIN_WIDTH));
    let keep = preferred;
    if (unitsFor(preferred, 0) > Math.min(kMax, forSubject * CONTEXT_WIDEN_LIMIT)) keep = subject;
    const k = clamp(unitsFor(keep, SUBJECT_PAD), minUnits(W, H, AI_MIN_WIDTH), kMax);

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
    return { box, subjectFits: contains(box, subject, W, H), contextFits: contains(box, preferred, W, H) };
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

  return { cleanBox, computeCapture, moveBox, resizeBox, setZoom, zoomOf, maxZoom, overlap, contains, toPixels, findSimilar };
});

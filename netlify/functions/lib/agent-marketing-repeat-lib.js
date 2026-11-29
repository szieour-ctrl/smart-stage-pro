// agent-marketing-repeat-lib.js — repeated images between neighbouring scenes (Sam, Nov 29, 2026).
//
// Two scenes next to each other that show the same image read as a mistake unless the subscriber meant it. This file decides, for EACH export
// format on its own, which image every scene will actually show, finds neighbouring scenes that share one, and keeps the subscriber's
// "keep this repeat" choices. Nothing here calls an AI or changes an image.
//
// An image's identity, per format:
//   a re-framed scene (CONCEPT_REUSE)  → the identity of the scene it is made from (a different crop of the SAME picture is still a repeat)
//   the subscriber's own photo         → "own:" + the photo's storage key (the same file chosen for two scenes is one image)
//   a generated image                  → "scene:<scene>:<format>": its own picture. Two different scenes never share one, so a repeat of this kind
//                                        only comes from a re-framed scene; the kept choice does not depend on which version of the image is approved.
//   a re-framed scene the subscriber gave its own image (see replacedScenes) is its own picture, and no longer a repeat
//   a brand plate / profile card       → null: those cards are drawn in code and are not a picture to repeat
//
// A kept repeat is stored as { a, b, format, id } — scenes a and b, the format, and the identity they shared when the subscriber kept it.
// It stops counting the moment either scene's image changes in that format (the identities no longer match what was kept).

const FORMATS = ["9x16", "16x9"];
const FORMAT_NAME = { "9x16": "9:16", "16x9": "16:9" };

/**
 * A re-framed scene the subscriber gave an image of its own is no longer a copy of its source in THAT format: the subscriber's own photo (every
 * format), or a generated image approved for that format. A replacement in one format leaves the other format's approved image alone.
 * → Set of "<scene>_<format>".
 */
function replacedScenes({ scenes, approved, own, formats }) {
  const out = new Set();
  const ownOf = (i) => (own instanceof Map ? own.get(i) : own && own[i]) || null;
  (Array.isArray(scenes) ? scenes : []).forEach((s, i) => {
    if (!s || s.visualSource !== "CONCEPT_REUSE") return;
    for (const f of formats || FORMATS) if (ownOf(i) || (approved || []).some((r) => r.scene_index === i && r.format === f && r.asset_key)) out.add(`${i}_${f}`);
  });
  return out;
}

/**
 * identities({ scenes, approved, own, formats })
 *   scenes    narrative.scenes
 *   approved  approved generated image rows: [{ scene_index, format, asset_key }]  (format already resolved)
 *   own       Map or object: scene index → { key } for photos the subscriber chose themselves
 *   formats   the formats to look at
 * → { "9x16": [id|null per scene], "16x9": [...] }
 */
function identities({ scenes, approved, own, formats }) {
  const list = Array.isArray(scenes) ? scenes : [];
  const ownOf = (i) => (own instanceof Map ? own.get(i) : own && own[i]) || null;
  const out = {};
  const replaced = replacedScenes({ scenes: list, approved, own, formats });
  for (const f of formats || FORMATS) {
    const ids = new Array(list.length).fill(null);
    const of = (i, depth) => {
      const s = list[i];
      if (!s || depth > list.length) return null;
      const o = ownOf(i);
      if (s.visualSource === "CONCEPT_REUSE" && Number.isInteger(s.reuseOfScene) && s.reuseOfScene !== i && !replaced.has(`${i}_${f}`)) return of(s.reuseOfScene, depth + 1);
      if (o) return "own:" + (o.key || o.url || `scene${i}`);
      if (s.visualSource === "BRAND_CARD" || s.visualSource === "AUTHENTIC_AGENT_ASSET" || s.visualSource === "AGENT_PROFILE") return null;
      return `scene:${i}:${f}`;
    };
    for (let i = 0; i < list.length; i++) ids[i] = of(i, 0);
    out[f] = ids;
  }
  return out;
}

/** Neighbouring scenes (i, i+1) that show the same image, merged across formats: [{ a, b, formats:["9x16"], ids:{ "9x16": id } }]. */
function repeats(ids) {
  const byPair = new Map();
  for (const f of Object.keys(ids || {})) {
    const list = ids[f];
    for (let i = 0; i + 1 < list.length; i++) {
      if (list[i] && list[i] === list[i + 1]) {
        const k = `${i}-${i + 1}`;
        const p = byPair.get(k) || { a: i, b: i + 1, formats: [], ids: {} };
        p.formats.push(f); p.ids[f] = list[i];
        byPair.set(k, p);
      }
    }
  }
  return [...byPair.values()];
}

/**
 * The same check on the pictures themselves, for the final manifest: keys[scene][format] is the storage key of the image each scene will show.
 * Neighbouring scenes with the same key in a format are a repeat; a repeat the subscriber kept (same pair, same format) is allowed.
 * → [{ a, b, format }] not kept.
 */
function fromKeys(keys, nScenes, formats, acks) {
  const kept = cleanAcks(acks), out = [];
  for (const f of formats || FORMATS) {
    for (let i = 0; i + 1 < nScenes; i++) {
      const x = keys && keys[i] && keys[i][f], y = keys && keys[i + 1] && keys[i + 1][f];
      if (x && y && x === y && !kept.some((k) => k.a === i && k.b === i + 1 && k.format === f)) out.push({ a: i, b: i + 1, format: f });
    }
  }
  return out;
}

const cleanAcks = (acks) => (Array.isArray(acks) ? acks.filter((x) => x && Number.isInteger(x.a) && Number.isInteger(x.b) && FORMATS.includes(x.format) && typeof x.id === "string") : []);

/** The kept repeats that still hold: both scenes still show the image that was kept, in that format. */
function stillKept(acks, ids) {
  return cleanAcks(acks).filter((x) => ids && ids[x.format] && ids[x.format][x.a] === x.id && ids[x.format][x.b] === x.id);
}

/** Each repeat with, per format, whether the subscriber chose to keep it: [{ a, b, formats, ids, kept:{ fmt:bool }, open:[formats not kept] }]. */
function status(ids, acks) {
  const kept = stillKept(acks, ids);
  return repeats(ids).map((p) => {
    const k = {};
    p.formats.forEach((f) => { k[f] = kept.some((x) => x.a === p.a && x.b === p.b && x.format === f && x.id === p.ids[f]); });
    return { ...p, kept: k, open: p.formats.filter((f) => !k[f]) };
  });
}

/** Repeats the subscriber has not kept, restricted to the formats being made. */
function unresolved(ids, acks, formats) {
  return status(ids, acks).map((p) => ({ ...p, open: p.open.filter((f) => !formats || formats.includes(f)) })).filter((p) => p.open.length);
}

/** Adds the keep for a pair in the given formats (default: every format where it repeats). Returns the new list, never touching other pairs. */
function keep(acks, ids, a, b, formats) {
  const p = repeats(ids).find((x) => x.a === a && x.b === b);
  if (!p) return null;
  const fs = (formats && formats.length ? formats : p.formats).filter((f) => p.formats.includes(f));
  if (!fs.length) return null;
  const rest = cleanAcks(acks).filter((x) => !(x.a === a && x.b === b && fs.includes(x.format)));
  return rest.concat(fs.map((f) => ({ a, b, format: f, id: p.ids[f] })));
}

/** One sentence per open repeat for the subscriber, naming the scenes and the format(s). */
function messages(open) {
  return (open || []).map((p) => {
    const fs = p.open || p.formats;
    return `Scenes ${p.a + 1} and ${p.b + 1} use the same image in ${fs.map((f) => FORMAT_NAME[f]).join(" and ")}.`;
  });
}

module.exports = { fromKeys, replacedScenes, FORMATS, FORMAT_NAME, identities, repeats, stillKept, status, unresolved, keep, messages, cleanAcks };

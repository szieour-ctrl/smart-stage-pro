// lib/script-writer.js — stage 1 of the listing video writer: room groups, word limits, the request to the writer model and reading
// its storyboard back. The prompt is Sam's, verbatim (writer-prompt.js). Nothing here renders, voices or charges anything.
"use strict";
const PROMPT = require("./writer-prompt");

const MODEL = "claude-sonnet-4-6";
const THINKING_BUDGET = 10000;
const MAX_TOKENS = 16000;
const WPM = 130, CLOSING_WPM = 115;
// Screen time as the renderer builds a narrated video (renderPipeline.js / assemble.js): 0.8 s on every clip, 6 s on the opening
// photo, 17 s on the closing photo, less the transition into the next photo (0.1 s after a scene that ends on a shutter, else 0.6 s).
const PAD = 0.8, INTRO = 6, OUTRO = 17, CUT = 0.1, FADE = 0.6;
const MAX_IMAGES = 30;

const text = (v, n) => String(v == null ? "" : v).replace(/\u0000/g, "").trim().slice(0, n);

// What the browser sent, reduced to the fields used. Throws a sentence fit to show.
function cleanScenes(list) {
  if (!Array.isArray(list) || !list.length) throw new Error("Add photos to the video first.");
  if (list.length > MAX_IMAGES) throw new Error(`The writer takes up to ${MAX_IMAGES} photos.`);
  return list.map((s) => {
    const seconds = Number(s && s.seconds);
    if (!(seconds > 0 && seconds <= 60)) throw new Error("A photo has no scene length.");
    return { url: String(s.url || ""), seconds, cut: !!s.cut, room: text(s.room, 80), group: text(s.group, 80), hero: !!s.hero, parent: text(s.parent, 80), exterior: !!s.exterior };
  });
}

// Which photos belong together. Open-plan views share one key, the primary bed and bath share one, a Hero Shot takes its parent's.
function roomKeys(scenes) {
  const key = (s) => {
    const label = `${s.room} ${s.group}`.toLowerCase().replace(/_/g, " ");
    if (/primary|master/.test(label) && /bed|bath|suite|closet/.test(label)) return "primary suite";
    if (/open[ -]?(plan|concept)|great room/.test(label)) return "open plan";
    if (s.exterior && !s.group) return `exterior ${s.room}`.toLowerCase();
    return (s.group || s.room).toLowerCase().replace(/_/g, " ").trim();
  };
  const parents = new Map();
  scenes.forEach((s) => { if (!s.hero && s.room) parents.set(s.room.toLowerCase(), key(s)); });
  return scenes.map((s, i) => (s.hero && parents.get(s.parent.toLowerCase())) || key(s) || `photo ${i}`);
}

const onScreen = (s, i, n) => s.seconds + PAD + (i === 0 ? INTRO : 0) + (i === n - 1 && n > 1 ? OUTRO : 0) - (i === n - 1 ? 0 : s.cut ? CUT : FADE);
const round1 = (v) => Math.round(v * 10) / 10;

// Neighbouring photos with the same key form a group, in the video's own order. The closing photo is always its own group.
function plan(scenes) {
  const keys = roomKeys(scenes), n = scenes.length, groups = [];
  scenes.forEach((s, i) => {
    const closing = n > 1 && i === n - 1, last = groups[groups.length - 1];
    if (!last || closing || keys[i] !== last.key) groups.push({ key: keys[i], closing, images: [] });
    groups[groups.length - 1].images.push({ n: i + 1, seconds: onScreen(s, i, n), hero: s.hero });
  });
  return groups.map((g, i) => {
    const total = g.images.reduce((a, x) => a + x.seconds, 0), available = round1(total), wpm = g.closing ? CLOSING_WPM : WPM;
    let elapsed = 0;
    const images = g.images.map((x) => {
      const startWord = Math.floor(elapsed * wpm / 60 + 1e-9) + 1;
      elapsed += x.seconds;
      return { n: x.n, seconds: Math.round(x.seconds), hero: x.hero, startWord };
    });
    return { number: i + 1, key: g.key, closing: g.closing, seconds: available, maxWords: Math.floor(available * wpm / 60 + 1e-9), images };
  });
}

function suppliedInputs(groups, intake) {
  const lines = ["# SUPPLIED INPUTS", "", "## Ordered images and room groups", `The ${groups.reduce((a, g) => a + g.images.length, 0)} images above are in order.`, ""];
  for (const g of groups) {
    lines.push(`Group ${g.number}${g.closing ? " (closing)" : ""}: ${g.seconds} seconds available for narration; maximum ${g.maxWords} words`);
    for (const x of g.images) {
      lines.push(`- Image ${x.n}: ${x.seconds} seconds on screen${x.hero ? " (Hero Shot)" : ""}${g.images.length > 1 ? `, begins at word ${x.startWord}` : ""}`);
    }
  }
  const details = [intake.beds && `${intake.beds} bedrooms`, intake.baths && `${intake.baths} bathrooms`, intake.sqft && `${intake.sqft} sq ft`, intake.yearBuilt && `built ${intake.yearBuilt}`].filter(Boolean).join(", ");
  lines.push("", "## MLS public comments (Source of Truth)", intake.mls || "None supplied.", "", "## Property details", details ? details + "." : "None supplied.", "",
    "## Agent notes (Source of Truth)");
  if (intake.address) lines.push(`- Property address: ${intake.address}`);
  if (intake.notes) lines.push(intake.notes);
  if (!intake.address && !intake.notes) lines.push("None supplied.");
  lines.push("", "## Production settings", "- Closing: invite the viewer to see the home.");
  return lines.join("\n");
}

function cleanIntake(v) {
  const o = v || {}, num = (x) => text(x, 12).replace(/[^\d.,]/g, "");
  return { mls: text(o.mls, 6000), notes: text(o.notes, 4000), address: text(o.address, 200), beds: num(o.beds), baths: num(o.baths), sqft: num(o.sqft), yearBuilt: num(o.yearBuilt) };
}

// images: [{ mediaType, base64 }] in video order.
function buildRequest(images, groups, intake) {
  const content = [];
  images.forEach((img, i) => {
    content.push({ type: "text", text: `Image ${i + 1}:` });
    content.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.base64 } });
  });
  // The prompt and the listing inputs go as one block, as in the writer test.
  content.push({ type: "text", text: `${PROMPT.trim()}\n\n${suppliedInputs(groups, intake)}` });
  return { model: MODEL, max_tokens: MAX_TOKENS, thinking: { type: "enabled", budget_tokens: THINKING_BUDGET }, messages: [{ role: "user", content }] };
}

const words = (s) => (String(s).match(/[A-Za-z0-9’'$]+(?:[-.,][A-Za-z0-9’']+)*\+?/g) || []).length;

// The storyboard section, cut into the words spoken over each image. The full answer is kept alongside, so nothing is lost if the
// writer lays its sections out differently.
function readStoryboard(answer, imageCount) {
  const all = String(answer || "");
  const start = all.search(/^[#*\s]*B\.\s/m), end = all.search(/^[#*\s]*C\.\s/m);
  const board = start >= 0 ? all.slice(start, end > start ? end : all.length) : all;
  const parts = board.split(/\[Image\s+(\d+)\]/i), out = {};
  for (let i = 1; i < parts.length; i += 2) {
    const n = Number(parts[i]);
    if (n < 1 || n > imageCount || out[n] !== undefined) continue;
    const kept = [];
    // A bolded marker ("**[Image 1]** Welcome") leaves its closing asterisks in front of the words.
    const after = parts[i + 1].replace(/^[*_]+(?=[\s:|]|$)[ \t]*:?/, "");
    // In a table the words are in the cell beside the marker: "| [Image 1] | Welcome |". The longest cell of that row is the narration.
    const row = after.match(/^[ \t]*\|([^\n]*)/);
    for (const raw of row ? [row[1].split("|").map((c) => c.trim()).sort((a, b) => b.length - a.length)[0]] : after.split("\n")) {
      const line = raw.trim();
      if (!line) { if (kept.length) break; continue; }
      if (/^(\*\*|#|---|\||[-•]\s|group\b|actual\b|maximum\b|main\b|spoken\b|word\b)/i.test(line)) break;
      kept.push(line);
    }
    out[n] = kept.join(" ").replace(/[*_]*[([][^)\]]*music[^)\]]*[)\]][*_]*/gi, "").replace(/^[>\s]+/, "").trim();
  }
  return out;
}

const hasWords = (passages) => Object.values(passages || {}).some(Boolean);
// A finished script saved with no words over any photo is read again from the writer's stored answer. Free: no model call.
function recover(script) {
  if (!script || !script.answer || hasWords(script.passages)) return script;
  return { ...script, passages: readStoryboard(script.answer, (script.photos || []).length) };
}

module.exports = { hasWords, recover,  MODEL, THINKING_BUDGET, MAX_TOKENS, MAX_IMAGES, cleanScenes, cleanIntake, roomKeys, plan, suppliedInputs, buildRequest, readStoryboard, words };

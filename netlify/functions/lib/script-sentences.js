// lib/script-sentences.js — sentence editing on the storyboard (Sam's approved mockup): one sentence at a time; a sentence that runs
// across two photos edits as one; each group has a word limit (UX-001, Jan 1 2027). No model is called and nothing is charged.
// The writer's passages are never overwritten: edits are kept beside them, so "Restore original" always works.
"use strict";
const { words } = require("./script-writer");

const ABBREVIATION = /\b(?:St|Ct|Dr|Ln|Rd|Ave|Blvd|Mt|Mr|Mrs|sq|ft|approx)\.$/i;
// "BBQ" is read out as three letters by the voice, so the script itself says the word (Sam, Jan 1 2027). Applied wherever the
// script is read, so what the subscriber sees is what is spoken. Pasted listing notes are left as pasted.
const spoken = (text) => String(text || "")
  .replace(/\bB\.\s?B\.\s?Q\.(?=\s+[A-Z]|\s*$)/g, "BBQ.")
  .replace(/\b(?:B\.\s?B\.\s?Q\.|B\.\s?B\.\s?Q\b|(?:bar[- ]?b[- ]?(?:que|q)|bbq)(?=s?\b))/gi, (m, at, all) =>
    (/(^|[.!?…]["”’')\]]*\s+)$/.test(all.slice(0, at)) && /^B/.test(m) ? "Barbecue" : "barbecue"));
const tokens = (text) => String(text || "").split(/\s+/).filter(Boolean);
const endsSentence = (token) => /[.!?…]["”’')\]]*$/.test(token) && !ABBREVIATION.test(token);

// The writer's sentences, in order, each word still marked with the photo it was written over.
function sentences(script) {
  const out = [];
  for (const g of script.groups) {
    let open = [], k = 0;
    const end = () => { if (open.length) out.push({ id: `${g.number}.${++k}`, group: g.number, words: open }); open = []; };
    for (const img of g.images) for (const t of tokens(spoken((script.passages || {})[img.n]))) { open.push({ t, n: img.n }); if (endsSentence(t)) end(); }
    end();
  }
  return out;
}
const textOf = (list) => list.map((w) => w.t).join(" ");

// Which photo each word of an edited sentence belongs to: words that survived keep theirs, new words go with the word before them.
function place(original, edited) {
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9$]/g, "");
  const a = original.map((w) => norm(w.t)), next = tokens(edited), b = next.map(norm);
  const best = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i][j] = a[i] === b[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  const at = new Array(b.length).fill(null);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j] && best[i][j] === best[i + 1][j + 1] + 1) { at[j] = original[i].n; i++; j++; }
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  // A new word with no kept word before it starts where the sentence started; a replaced word keeps its position's photo.
  let last = original[0].n;
  return next.map((t, j) => {
    const here = original[Math.min(j, original.length - 1)].n, after = at.slice(j + 1).find((n) => n !== null);
    const n = at[j] !== null ? at[j] : Math.min(Math.max(here, last), after === undefined || after === null ? Infinity : after);
    last = n;
    return { t, n };
  });
}

// Returns "" when the edit may be saved, otherwise what the subscriber is told. The word limit belongs to the group, not the
// sentence: an over-long group is shown on the storyboard and held at the cost screen, never trimmed here.
const problem = (edited) => (words(edited) ? "" : "Type at least one word, or press Cancel.");

// The script as the screen shows it: current words over each photo, cut into tappable sentences.
function view(script) {
  const edits = script.edits || {}, parts = {}, passages = {}, list = {};
  for (const s of sentences(script)) {
    const original = textOf(s.words), placed = edits[s.id] ? place(s.words, spoken(edits[s.id])) : s.words;
    list[s.id] = { text: textOf(placed), original, edited: !!edits[s.id] };
    for (const w of placed) {
      const over = (parts[w.n] = parts[w.n] || []);
      if (over.length && over[over.length - 1].id === s.id) over[over.length - 1].text += ` ${w.t}`;
      else over.push({ id: s.id, text: w.t });
    }
  }
  Object.keys(parts).forEach((n) => { passages[n] = parts[n].map((p) => p.text).join(" "); });
  return { ...script, passages, parts, sentences: list };
}

// text === null restores the writer's sentence.
function edit(script, id, text) {
  const s = sentences(script).find((x) => x.id === id);
  if (!s) return { error: "That sentence is no longer in the script. Reload the screen." };
  const edits = { ...(script.edits || {}) }, original = textOf(s.words);
  const next = text === null ? original : tokens(spoken(text)).join(" ");
  const bad = problem(next);
  if (bad) return { error: bad };
  if (next === original) delete edits[id]; else edits[id] = next;
  return { script: { ...script, edits } };
}

module.exports = { sentences, place, problem, view, edit };

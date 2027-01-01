// lib/approved-narration.js — the finished video speaks the script the subscriber approved (demo account until released).
// Checked before anything is charged: the saved script must be the one on screen, written for these photos in this order, and
// within every group's word limit as the video is timed today. Nothing here rewrites or trims a word.
"use strict";
const writer = require("./script-writer");
const store = require("./writer-store");
const sentences = require("./script-sentences");

const pathOf = (u) => String(u || "").split("?")[0];
const samePhotos = (script, frames) => Array.isArray(script.photos) && script.photos.length === frames.length
  && frames.every((f, i) => pathOf(f.imageUrl) === script.photos[i]);
const groupText = (view, g) => g.images.map((i) => view.passages[i.n] || "").filter(Boolean).join(" ");
const title = (key) => String(key || "").replace(/^exterior /, "Exterior ").replace(/^./, (c) => c.toUpperCase());
const groupName = (g, i) => (g.closing ? "Closing" : i === 0 && /^exterior/i.test(g.key || "") ? "Opening" : title(g.key || `Group ${g.number}`));
const stop = (message) => ({ error: "script_review", message: `${message} Nothing was charged.` });

// → null: this listing has no written script, so the video is narrated as before.
//   { error, message }: the render must not start.
//   { payload }: what the render service records and speaks.
async function approve({ userId, listingId, frames, approved, get = store.get }) {
  const script = writer.recover(await get(`latest/${userId}/${listingId}`));
  if (!script || !writer.hasWords(script.passages)) return approved ? stop("The script could not be found. Reload the page.") : null;
  if (!approved || !Array.isArray(approved.groups)) return stop("Read your script and press Review cost again before rendering.");
  if (!samePhotos(script, frames)) return stop("The photos or their order changed since this script was written. Regenerate the script, or put the photos back.");
  let scenes;
  try { scenes = writer.cleanScenes(approved.scenes); } catch (e) { return stop(e.message); }
  if (scenes.length !== frames.length) return stop("The video changed after you reviewed the script. Reload the page.");
  const view = sentences.view(script), groups = writer.retime(scenes, script.groups);
  const texts = script.groups.map((g) => groupText(view, g));
  if (texts.length !== approved.groups.length || texts.some((t, i) => t !== approved.groups[i])) return stop("The script changed after you reviewed it. Read it again.");
  for (let i = 0; i < groups.length; i++) {
    const excess = writer.words(texts[i]) - groups[i].maxWords;
    if (excess > 0) return stop(`${groupName(groups[i], i)} is over its word budget by ${excess} word${excess === 1 ? "" : "s"}. Edit it in the storyboard.`);
  }
  return {
    payload: { groups: script.groups.map((g, i) => ({ number: g.number, name: groupName(g, i), images: g.images.map((x) => ({ text: view.passages[x.n] || "" })) })) },
  };
}

module.exports = { approve, samePhotos, groupText };

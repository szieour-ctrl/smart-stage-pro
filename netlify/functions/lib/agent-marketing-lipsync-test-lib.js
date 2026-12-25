// agent-marketing-lipsync-test-lib.js — "Try lip sync on this image" (Nov 29, 2026, Sam).
// On a generated image's review window the subscriber can send that image to HeyGen with a short line of their own narration (spoken by the voice they chose
// for the Reel) and watch the clip, before any Reel is made. It runs the same HeyGen call a real Reel makes, so the result is a fair preview.
// The state lives on the image's own record (generation.lipsyncTests); nothing else is touched. All outside calls are injected, so the rules below are testable.
"use strict";

const ASPECTS = { "9x16": "9:16", "16x9": "16:9" };
const MAX_PER_PROJECT = 6;            // a cap on tests per project: each one is a paid HeyGen clip
const MAX_WAIT_MS = 10 * 60 * 1000;   // a test still waiting after this is shown as failed (and may be tried again)
const MAX_WORDS = 20;                 // about 6 to 8 seconds of speech
const DEFAULT_LINE = "Most sellers stall because they don't know what happens first.";

const aspectFor = (format) => ASPECTS[String(format || "")] || null;

/** The line to speak: the subscriber's own words if given, else the start of the scene's narration, else a stock line. Never more than MAX_WORDS words. */
function pickLine(scene, custom) {
  const clean = (t) => String(t || "").replace(/\[[^\]]{0,40}\]/g, " ").replace(/\s+/g, " ").trim();   // audio tags are not spoken here
  let t = clean(custom) || clean(scene && scene.narrationExcerpt) || DEFAULT_LINE;
  const words = t.split(" ");
  if (words.length > MAX_WORDS) t = words.slice(0, MAX_WORDS).join(" ").replace(/[,;:\-–—]+$/, "") + (/[.!?]$/.test(words[MAX_WORDS - 1]) ? "" : ".");
  return t.slice(0, 220);
}

/** How big the face is, as the share of the picture's height, read from a short Claude vision answer. null when it cannot be told. */
function parseFace(text) {
  try {
    const m = String(text || "").match(/\{[\s\S]*\}/);
    const j = m ? JSON.parse(m[0]) : null;
    const f = j && Number(j.face_height_fraction);
    return Number.isFinite(f) && f > 0 && f <= 1 ? Math.round(f * 100) / 100 : null;
  } catch (e) { return null; }
}
const FACE_PROMPT = "Look at the main person in this picture. Return ONLY JSON: {\"face_height_fraction\": N} where N is the height of their face (hairline to chin) divided by the height of the whole picture, between 0 and 1.";

/** A plain sentence about the face size, for the subscriber. */
function faceNote(fraction) {
  if (fraction == null) return null;
  const pct = Math.round(fraction * 100);
  return pct < 15 ? `Your face fills about ${pct}% of this picture's height. That is small, and HeyGen often animates a small face less well.`
    : `Your face fills about ${pct}% of this picture's height.`;
}

/** The tests already made on this project's images (any image), as a count. */
function countTests(assets) {
  return (assets || []).reduce((n, a) => n + ((a.generation && Array.isArray(a.generation.lipsyncTests)) ? a.generation.lipsyncTests.length : 0), 0);
}

const publicTest = (t, clipUrl) => t && ({ id: t.id, status: t.status, line: t.line, aspect: t.aspect, face: t.face == null ? null : t.face, faceNote: faceNote(t.face), error: t.error || null, durationSec: t.durationSec || null, clipUrl: clipUrl || null });

/**
 * start({ asset, assets, scene, custom, deps }) -> { test } | { error: { status, message } }
 * deps: { now(), id(), tts(line) -> Buffer, put(key, buf, type), presign(key), imageBuffer(key) -> Buffer|null, vision(buf) -> text, heygen.create({...}), save(tests), keys: { audio(testId) } }
 */
async function start({ asset, assets, scene, custom, deps }) {
  const g = asset.generation || {};
  const aspect = aspectFor(g.format);
  if (!aspect) return { error: { status: 400, message: "This picture's shape cannot be tried with lip sync." } };
  if (!asset.asset_key || g.state !== "done") return { error: { status: 409, message: "That image is not ready." } };
  const tests = Array.isArray(g.lipsyncTests) ? g.lipsyncTests : [];
  const last = tests[tests.length - 1];
  if (last && last.status === "pending" && deps.now() - last.at < MAX_WAIT_MS) return { test: publicTest(last), already: true };
  if (countTests(assets) >= MAX_PER_PROJECT) return { error: { status: 429, message: `You have used the ${MAX_PER_PROJECT} lip sync tries for this project.` } };

  const line = pickLine(scene, custom);
  const id = deps.id();
  let face = null;
  try { const b = deps.imageBuffer ? await deps.imageBuffer(asset.asset_key) : null; if (b && deps.vision) face = parseFace(await deps.vision(b)); } catch (e) { face = null; }

  let audio;
  try { audio = await deps.tts(line); } catch (e) { return { error: { status: 502, message: String(e && e.message || "The voice could not speak this line.").slice(0, 200) } }; }
  const audioKey = deps.keys.audio(id);
  await deps.put(audioKey, audio, "audio/mpeg");
  let videoId;
  try {
    ({ videoId } = await deps.heygen.create({ imageUrl: await deps.presign(asset.asset_key), audioUrl: await deps.presign(audioKey), aspect, title: `lip sync try ${id}`.slice(0, 80), idempotencyKey: `lipsync-test-${id}` }));
  } catch (e) { return { error: { status: 502, message: String(e && e.message || "The lip sync service could not start this clip.").slice(0, 200) } }; }

  const rec = { id, status: "pending", line, aspect, face, videoId, audioKey, at: deps.now() };
  await deps.save([...tests, rec]);
  return { test: publicTest(rec) };
}

/** status({ asset, testId, deps }) -> { test } : asks HeyGen once; when the clip is ready it is stored beside the image and linked. */
async function status({ asset, testId, deps }) {
  const tests = (asset.generation && Array.isArray(asset.generation.lipsyncTests)) ? asset.generation.lipsyncTests : [];
  const rec = tests.find((t) => t.id === testId);
  if (!rec) return { error: { status: 404, message: "That try was not found." } };
  const save = async (next) => { const all = tests.map((t) => (t.id === testId ? next : t)); await deps.save(all); return next; };
  if (rec.status === "done" && rec.clipKey) return { test: publicTest(rec, await deps.presign(rec.clipKey)) };
  if (rec.status === "failed") return { test: publicTest(rec) };
  if (deps.now() - rec.at > MAX_WAIT_MS) return { test: publicTest(await save({ ...rec, status: "failed", error: "The lip sync service took too long. This try was not completed." })) };
  let g;
  try { g = await deps.heygen.get(rec.videoId); } catch (e) { return { test: publicTest(rec) }; }   // a hiccup: ask again on the next check
  if (g.status === "failed") return { test: publicTest(await save({ ...rec, status: "failed", error: String(g.failure || "The lip sync service could not make this clip.").slice(0, 200) })) };
  if (g.status === "completed" && g.videoUrl) {
    const clipKey = deps.keys.clip(rec.id);
    await deps.put(clipKey, await deps.heygen.download(g.videoUrl), "video/mp4");
    const next = await save({ ...rec, status: "done", clipKey, durationSec: g.duration });
    return { test: publicTest(next, await deps.presign(clipKey)) };
  }
  return { test: publicTest(rec) };
}

module.exports = { ASPECTS, MAX_PER_PROJECT, MAX_WAIT_MS, DEFAULT_LINE, aspectFor, pickLine, parseFace, FACE_PROMPT, faceNote, countTests, start, status, publicTest };

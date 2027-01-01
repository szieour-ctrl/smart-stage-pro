// lib/narration-check.js — stage one of the demo test: the render service records the approved script and reports whether
// each group fits, with no picture, no AI motion, no video and no Images. The render that follows reuses the recording.
"use strict";
const http = require("http");
const https = require("https");

// Only what sets a clip's length, under the names a render sends (video-job.js dispatch).
const lengthFrames = (frames) => frames.map((f, i) => ({
  imageUrl: f.imageUrl, beforeUrl: f.beforeUrl || null, isBeforeAfter: !!f.isBeforeAfter,
  useAiMotion: !!f.useAiMotion, roomType: f.roomType || "default", roomLabel: f.roomLabel || null,
  isHeroShot: !!f.isHeroShot, parentRoomLabel: f.parentRoomLabel || null,
  motionPreset: f.motionPreset || (f.useAiMotion ? null : "auto"), klingMotionPreset: f.motionPreset || (f.useAiMotion ? null : "auto"),
  durationSeconds: f.durationSeconds || null, sequenceOrder: i,
  addContinuationMotion: !!f.addContinuationMotion, continuationPreset: f.continuationPreset || null,
  continuationDurationSeconds: f.continuationDurationSeconds || null,
  useRevealEffect: !!f.useRevealEffect, revealPreset: f.revealPreset || null, endMotion: f.endMotion || null,
  revealEngine: f.useRevealEffect ? (f.revealEngine === "kling" ? "kling" : "ken_burns") : null,
}));

function call(method, pathname, body) {
  return new Promise((resolve) => {
    let url; try { url = new URL(`${process.env.RAILWAY_RENDER_URL}${pathname}`); } catch { return resolve({ status: 0, data: null }); }
    const text = body ? JSON.stringify(body) : null;
    const req = (url.protocol === "http:" ? http : https).request({ hostname: url.hostname, port: url.port || undefined, path: url.pathname, method,
      headers: { "x-railway-secret": process.env.RAILWAY_SECRET, ...(text ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) } : {}) } }, (res) => {
      let d = ""; res.on("data", (c) => (d += c));
      res.on("end", () => { try { resolve({ status: res.statusCode, data: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, data: null }); } });
    });
    req.on("error", () => resolve({ status: 0, data: null }));
    req.setTimeout(20000, () => req.destroy());
    if (text) req.write(text);
    req.end();
  });
}

const start = (job) => call("POST", "/narration-check", job);
const status = (id) => call("GET", `/narration-check/${id}`);

module.exports = { lengthFrames, start, status };

// detect-hero-shots-background.js — administrator's Hero Shot detection, run in the background (Dec 15, 2026).
// detect-hero-shots.js stores the photo in Blobs and starts this; the result is written back for the page to poll.
// Netlify caps a synchronous function at 26 s and the detection with the photographic-style fields can take longer.
const { _detectCore, _blobStore } = require("./detect-hero-shots");
const crypto = require("crypto");

function internalKeyOk(event) {
  const expected = process.env.INTERNAL_API_KEY;
  const got = event.headers?.["x-internal-key"] || event.headers?.["X-Internal-Key"];
  if (!expected || !got) return false;
  const a = Buffer.from(String(got)), b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

exports.handler = async (event) => {
  if (process.env.STAGE_BG_REQUIRE_KEY === "true" && !internalKeyOk(event)) {
    console.warn("detect-hero-shots-background: rejected call without a valid internal key");
    return;
  }
  let jobId, store;
  try {
    ({ jobId } = JSON.parse(event.body));
    if (!jobId || !/^hd-[a-z0-9-]+$/.test(jobId)) return;
    store = _blobStore();
    await store.setJSON(jobId, { status: "processing", startedAt: Date.now() });
    const input = await store.get("in-" + jobId, { type: "json" });
    if (!input) throw new Error("Detection input not found");
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY not configured");
    // Every signed-in subscriber gets the calibrated engine (style advice, pixel coordinates, Composition V2); only the administrator's job carries diagnostics.
    const result = await _detectCore(input, apiKey, !!input.admin, { engine: true });
    await store.setJSON(jobId, { status: "done", result });
  } catch (err) {
    console.error("detect-hero-shots-background error:", err.message);
    try { if (store && jobId) await store.setJSON(jobId, { status: "error", error: err.message }); } catch (e) {}
  } finally {
    try { if (store && jobId) await store.delete("in-" + jobId); } catch (e) {}
  }
};

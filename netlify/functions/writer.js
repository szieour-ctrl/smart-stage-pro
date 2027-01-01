// writer.js — stage 1 of the listing video writer (demo account until released).
//   POST {action:"plan", listingId, scenes}          groups and word limits. Free: no model call.
//   POST {action:"write", listingId, scenes, intake} starts writer-background.js (one paid model call) and returns a jobId.
//   POST {action:"status", jobId}                    that job, for the account that started it.
//   POST {action:"latest", listingId}                the account's last finished script for the listing, so a reload never pays twice.
"use strict";
const { authUser, getJson } = require("./lib/hero-auth");
const { isDemoAccount } = require("./lib/demo-account");
const { isReleased } = require("./lib/release-switch");
const writer = require("./lib/script-writer");
const store = require("./lib/writer-store");
const { selfBase } = require("./lib/self-dispatch-lib");
const { internalKey } = require("./lib/internal-call-lib");

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Bad request" }); }
  const user = await authUser(event);
  if (!user) return reply(401, { error: "Please sign in again." });
  if (!(await isDemoAccount(user.id)) && !(await isReleased("script_writer"))) return reply(403, { error: "The script writer is not available on this account." });

  try {
    if (body.action === "status") {
      const job = /^wr-[a-z0-9-]{8,60}$/.test(String(body.jobId)) ? await store.get(body.jobId) : null;
      if (job && job.userId !== user.id) return reply(404, { error: "Not found" });
      return reply(200, job || { status: "processing" });
    }
    if (!UUID.test(String(body.listingId))) return reply(400, { error: "Missing listing" });
    const owned = await getJson(`/rest/v1/listings?id=eq.${body.listingId}&select=user_id`);
    if (!(owned.status === 200 && owned.body && owned.body[0] && owned.body[0].user_id === user.id)) return reply(404, { error: "Listing not found" });
    const latestKey = `latest/${user.id}/${body.listingId}`;
    if (body.action === "latest") return reply(200, (await store.get(latestKey)) || { status: "none" });

    let scenes;
    try { scenes = writer.cleanScenes(body.scenes); } catch (e) { return reply(400, { error: e.message }); }
    const groups = writer.plan(scenes);
    if (body.action === "plan") return reply(200, { groups });
    if (body.action !== "write") return reply(400, { error: "Unknown action" });

    const intake = writer.cleanIntake(body.intake);
    if (!intake.mls && !intake.notes) return reply(400, { error: "Paste the MLS remarks or add your notes first." });
    if (scenes.some((s) => !store.allowedImage(s.url))) return reply(400, { error: "A photo is still uploading. Try again in a moment." });
    if (!process.env.ANTHROPIC_API_KEY) return reply(500, { error: "The writer is not configured." });
    // One script at a time for a listing: a second press while one is running joins it instead of paying again.
    const running = await store.get(`running/${user.id}/${body.listingId}`);
    if (running && Date.now() - running.startedAt < 10 * 60 * 1000) {
      const job = await store.get(running.jobId);
      if (job && job.status === "processing") return reply(200, { jobId: running.jobId, groups: job.groups });
    }
    const jobId = `wr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const startedAt = Date.now();
    await store.set(jobId, { status: "processing", userId: user.id, listingId: body.listingId, groups, scenes, intake, startedAt });
    await store.set(`running/${user.id}/${body.listingId}`, { jobId, startedAt });
    const url = `${selfBase(event, process.env.URL || `https://${event.headers.host}`)}/.netlify/functions/writer-background`;
    const sent = await fetch(url, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "x-internal-key": internalKey(url) }, body: JSON.stringify({ jobId }) });
    if (!sent.ok) {
      await store.set(jobId, { status: "error", userId: user.id, error: "The writer did not start. Nothing was run." });
      return reply(502, { error: "The writer did not start. Nothing was run." });
    }
    return reply(200, { jobId, groups });
  } catch (err) {
    console.error("[writer]", err.message);
    return reply(500, { error: "The script writer is unavailable right now." });
  }
};

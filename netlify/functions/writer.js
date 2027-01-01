// writer.js — stage 1 of the listing video writer (demo account until released).
//   POST {action:"plan", listingId, scenes}          groups and word limits. Free: no model call.
//   POST {action:"write", listingId, scenes, intake, acceptCharge} starts writer-background.js (one paid model call) and returns a jobId.
//        A rewrite costs 3 Images (lib/writer-charge.js) and runs only when acceptCharge says the caller was shown that.
//   POST {action:"edit", listingId, id, text}       saves one edited sentence (text null restores it). Free: no model call.
//   POST {action:"status", jobId}                    that job, for the account that started it.
//   POST {action:"builder_save", listingId, state} / {action:"builder_load", listingId}
//        the video being built (photos, order, motions, choices), so a reload keeps it. Free.
//   POST {action:"latest", listingId}                the account's last finished script for the listing, so a reload never pays twice.
"use strict";
const { authUser, getJson } = require("./lib/hero-auth");
const { isDemoAccount } = require("./lib/demo-account");
const { isReleased } = require("./lib/release-switch");
const writer = require("./lib/script-writer");
const store = require("./lib/writer-store");
const charges = require("./lib/writer-charge");
const sentences = require("./lib/script-sentences");
const { samePhotos } = require("./lib/approved-narration");
const { selfBase } = require("./lib/self-dispatch-lib");
const { internalKey } = require("./lib/internal-call-lib");

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEAD_AFTER = 16 * 60 * 1000;   // the background function cannot live past 15 minutes

// A run that died without reporting gives its Images back the next time anyone looks at it.
async function settle(jobId, job) {
  if (!job || job.status !== "processing" || Date.now() - job.startedAt < DEAD_AFTER) return job;
  const ended = { status: "error", userId: job.userId, error: "The writer stopped before finishing.", refunded: await charges.refund(job.userId, job.charged, jobId) };
  await store.set(jobId, ended);
  return ended;
}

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
      const now = await settle(body.jobId, job);
      return reply(200, now ? (now.status === "done" ? sentences.view(writer.recover(now)) : now) : { status: "processing" });
    }
    if (!UUID.test(String(body.listingId))) return reply(400, { error: "Missing listing" });
    const owned = await getJson(`/rest/v1/listings?id=eq.${body.listingId}&select=user_id`);
    if (!(owned.status === 200 && owned.body && owned.body[0] && owned.body[0].user_id === user.id)) return reply(404, { error: "Listing not found" });
    const builderKey = `builder/${user.id}/${body.listingId}`;
    if (body.action === "builder_load") return reply(200, { state: (await store.get(builderKey)) || null });
    if (body.action === "builder_save") {
      const state = body.state;
      if (!state || !Array.isArray(state.frames) || state.frames.length > 30 || JSON.stringify(state).length > 300000) return reply(400, { error: "That cannot be saved." });
      await store.set(builderKey, state);
      return reply(200, { saved: true });
    }
    const latestKey = `latest/${user.id}/${body.listingId}`;
    const runningKey = `running/${user.id}/${body.listingId}`;
    const running = await store.get(runningKey);
    const active = running && (await settle(running.jobId, await store.get(running.jobId)));
    const latest = writer.recover(await store.get(latestKey));
    // running: a script being written right now, so a reloaded screen picks it up instead of asking for another.
    const writing = active && active.status === "processing" ? { jobId: running.jobId, startedAt: active.startedAt } : null;
    if (body.action === "latest") return reply(200, { ...(latest ? sentences.view(latest) : { status: "none" }), rewriteImages: charges.REWRITE_IMAGES, running: writing });
    if (body.action === "edit") {
      if (!latest) return reply(404, { error: "There is no script to edit yet." });
      const text = body.text === null ? null : String(body.text || "").slice(0, 1000);
      const result = sentences.edit(latest, String(body.id), text);
      if (result.error) return reply(400, { error: result.error });
      await store.set(latestKey, result.script);
      return reply(200, sentences.view(result.script));
    }

    let scenes;
    try { scenes = writer.cleanScenes(body.scenes); } catch (e) { return reply(400, { error: e.message }); }
    const groups = writer.plan(scenes);
    // current: the saved script's groups timed as the video stands now, when it was written for these photos in this order.
    if (body.action === "plan") {
      const same = latest && samePhotos(latest, scenes.map((s) => ({ imageUrl: s.url })));
      return reply(200, { groups, current: same ? writer.retime(scenes, latest.groups) : null,
        screen: writer.screenSeconds(scenes, body.narrated !== false) });
    }
    if (body.action !== "write") return reply(400, { error: "Unknown action" });

    const intake = writer.cleanIntake(body.intake);
    if (!intake.mls && !intake.notes) return reply(400, { error: "Paste the MLS remarks or add your notes first." });
    if (scenes.some((s) => !store.allowedImage(s.url))) return reply(400, { error: "A photo is still uploading. Try again in a moment." });
    if (!process.env.ANTHROPIC_API_KEY) return reply(500, { error: "The writer is not configured." });
    // One script at a time for a listing: a second press while one is running joins it instead of paying again.
    if (active && active.status === "processing") return reply(200, { jobId: running.jobId, groups: active.groups });
    const charge = latest ? charges.REWRITE_IMAGES : 0;
    if (charge && body.acceptCharge !== charge) return reply(409, { error: `This listing already has a script. Writing it again costs ${charge} Images.`, code: "CONFIRM_CHARGE", charge });
    const jobId = `wr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const startedAt = Date.now();
    await store.set(jobId, { status: "processing", userId: user.id, listingId: body.listingId, groups, scenes, intake, startedAt, charged: charge });
    await store.set(runningKey, { jobId, startedAt });
    if (charge) {
      const debit = await charges.debitCredit(user.id, charge, "script_rewrite");
      if (debit.status !== 200) {
        await store.set(jobId, { status: "error", userId: user.id, error: "Not charged." });
        if (debit.status !== 402) return reply(502, { error: "The charge did not go through. Nothing was run." });
        return reply(402, { error: debit.data.code === "NO_SUB" ? "Your subscription is not active. Nothing was run."
          : `Writing it again costs ${charge} Images and your balance is ${debit.data.balance}. Nothing was run.`, code: debit.data.code });
      }
    }
    const url = `${selfBase(event, process.env.URL || `https://${event.headers.host}`)}/.netlify/functions/writer-background`;
    const sent = await fetch(url, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "x-internal-key": internalKey(url) }, body: JSON.stringify({ jobId }) }).catch((err) => { console.error("[writer] dispatch:", err.message); return null; });
    if (!sent || !sent.ok) {
      const refunded = await charges.refund(user.id, charge, jobId);
      await store.set(jobId, { status: "error", userId: user.id, error: "The writer did not start. Nothing was run.", refunded });
      return reply(502, { error: `The writer did not start. Nothing was run.${refunded ? ` Your ${charge} Images were returned.` : ""}` });
    }
    return reply(200, { jobId, groups });
  } catch (err) {
    console.error("[writer]", err.message);
    return reply(500, { error: "The script writer is unavailable right now." });
  }
};

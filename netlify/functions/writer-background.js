// writer-background.js — runs one writer job saved by writer.js. Background function: the model call takes 3 to 4 minutes.
"use strict";
const https = require("https");
const sharp = require("sharp");
const writer = require("./lib/script-writer");
const store = require("./lib/writer-store");
const charges = require("./lib/writer-charge");

const MAX_DIM = 1568;

function callModel(payload, apiKey) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request({ hostname: "api.anthropic.com", path: "/v1/messages", method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* reported below */ }
        if (res.statusCode !== 200 || !data) return reject(new Error(`Writer model ${res.statusCode}: ${(data && data.error && data.error.message) || "unreadable answer"}`));
        resolve(data);
      });
    });
    req.setTimeout(12 * 60 * 1000, () => req.destroy(new Error("Writer model timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

async function run(jobId, call = callModel) {
  const job = await store.get(jobId);
  if (!job || job.status !== "processing" || job.claimed) return;   // a retried delivery never pays a second time
  await store.set(jobId, { ...job, claimed: true });
  const done = async (result) => {
    await store.set(jobId, result);
    if (result.status === "done") await store.set(`latest/${job.userId}/${job.listingId}`, result);
  };
  try {
    const images = await Promise.all(job.scenes.map(async (s) => {
      const small = await sharp(await store.download(s.url)).rotate().resize({ width: MAX_DIM, height: MAX_DIM, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
      return { mediaType: "image/jpeg", base64: small.toString("base64") };
    }));
    const data = await call(writer.buildRequest(images, job.groups, job.intake), process.env.ANTHROPIC_API_KEY);
    const answer = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    const passages = writer.readStoryboard(answer, job.scenes.length);
    if (!Object.keys(passages).length) throw new Error(data.stop_reason === "max_tokens" ? "The writer ran out of room before finishing." : "The writer returned no script.");
    await done({ status: "done", userId: job.userId, listingId: job.listingId, groups: job.groups, intake: job.intake,
      photos: job.scenes.map((s) => String(s.url).split("?")[0]), passages, answer, cutOff: data.stop_reason === "max_tokens", usage: data.usage || null, finishedAt: Date.now() });
  } catch (err) {
    console.error(`[writer-background] ${jobId}: ${err.message}`);
    await done({ status: "error", userId: job.userId, error: err.message, refunded: await charges.refund(job.userId, job.charged, jobId) });
  }
}

exports.run = run;
exports.handler = async (event) => {
  const key = event.headers && (event.headers["x-internal-key"] || event.headers["X-Internal-Key"]);
  if (!process.env.INTERNAL_API_KEY || key !== process.env.INTERNAL_API_KEY) return { statusCode: 403, body: "" };
  let jobId = "";
  try { jobId = JSON.parse(event.body || "{}").jobId || ""; } catch { return { statusCode: 400, body: "" }; }
  await run(jobId);
  return { statusCode: 200, body: "" };
};

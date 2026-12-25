// agent-marketing-prepare-background.js — Netlify Background Function. Prepares everything an Agent Marketing Reel needs, then hands the
// frozen manifest to Railway. Dispatched only by agent-marketing-render.js (shared internal key).
//
// Steps (each one saved in the job record as it finishes, so a retry never repeats paid work):
//   1. narration  ElevenLabs with-timestamps -> audio + word timings        (assets.audio)
//   2. images     one per scene per SELECTED format: GPT Image 2, an approved wide image already in the project, or a brand plate drawn in code
//                                                                           (assets.images["<scene>_<format>"])
//   3. manifest   am-manifest-2 built from the approved narrative and the verified figures, then validated; blocking errors stop the job
//   4. dispatch   presigned asset links + manifest -> Railway POST /render-agent-marketing
// Charges are taken and returned through lib/agent-marketing-charge-lib.js. Usage (images made, narration characters) is logged on the job.
const https = require("https");
const crypto = require("crypto");
const sharp = require("sharp");
const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { supabase, getProfileRow } = require("./lib/marketing-profile-lib");
const am = require("./lib/agent-marketing-lib");
const img = require("./lib/agent-marketing-images-lib");
const poseLib = require("./lib/agent-marketing-pose-lib");
const timing = require("./lib/agent-marketing-timing-lib");
const assetsLib = require("./lib/agent-marketing-assets-lib");
const voiceLib = require("./lib/agent-marketing-voice-lib");
const sourcesLib = require("./lib/agent-marketing-sources-lib");
const planLib = require("./lib/agent-marketing-plan-lib");
const cardCopyLib = require("./lib/agent-marketing-cardcopy-lib");
const rptLib = require("./lib/agent-marketing-repeat-lib");

// Narration model. Eleven v4 (Oct 2026) by default; set AGENT_MARKETING_TTS_MODEL to change it without a code change.
const TTS_MODEL = process.env.AGENT_MARKETING_TTS_MODEL || "eleven_v4";
const IMAGE_MODEL = process.env.AGENT_MARKETING_IMAGE_MODEL || "gpt-image-2";
const s3 = new S3Client({ region: process.env.S3_REGION, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY } });
const BUCKET = () => process.env.S3_BUCKET_NAME;
const put = (Key, Body, ContentType) => s3.send(new PutObjectCommand({ Bucket: BUCKET(), Key, Body, ContentType }));
const presign = (Key, secs) => getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET(), Key }), { expiresIn: secs });

function postJson(hostname, path, headers, bodyObj, timeoutMs) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const req = https.request({ hostname, path, method: "POST", headers: { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const raw = Buffer.concat(chunks).toString("utf8"); let json = null; try { json = JSON.parse(raw); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, raw: raw.slice(0, 400) }); });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Request timed out")));
    req.on("error", reject); req.write(body); req.end();
  });
}

async function patchJob(id, fields) {
  const r = await supabase("PATCH", "agent_marketing_jobs", { ...fields, updated_at: new Date().toISOString() }, `?id=eq.${encodeURIComponent(id)}`);
  if (r.status >= 300) console.error("agent-marketing job update failed:", r.status, JSON.stringify(r.data || "").slice(0, 200));
}
async function fail(job, message) {
  console.error(`[agent-marketing-prepare] ${job.id}: ${message}`);
  await patchJob(job.id, { status: "error", error: String(message).slice(0, 900), step: "Stopped" });
  try { await require("./lib/agent-marketing-charge-lib").refund(job.user_id, job.id); } catch (e) { console.error("agent-marketing refund failed:", e.message); }
}

// ── 1. narration ──────────────────────────────────────────────────────────────────────────────────────────────
async function ownVoice(userId) {
  const r = await supabase("GET", "agent_marketing_voices", null, `?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
  const row = Array.isArray(r.data) && r.data[0];
  if (!row) throw new Error("Your own voice is not set up. Save it in Marketing Profile, or switch to an SSP voice.");
  try { return voiceLib.credentialsFrom(row); } catch { throw new Error("Your saved ElevenLabs key could not be read. Save it again in Marketing Profile, or switch to an SSP voice."); }
}

async function prepareNarration(job, project, tagged, pronunciations) {
  if (job.assets && job.assets.audio && job.assets.audio.key) return job.assets.audio;
  // "custom" is the subscriber's own ElevenLabs voice: their key, their voice, billed to their account (slice 3). Anything else uses SSP's key.
  const own = project.voice === "custom" ? await ownVoice(job.user_id) : null;
  const voiceId = own ? own.voiceId : assetsLib.voiceIdFor(project.voice);
  if (!voiceId) throw new Error("This voice is not configured yet.");
  const apiKey = own ? own.apiKey : process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error("Narration is not configured.");
  const noTags = String(process.env.AGENT_MARKETING_NARRATE_WITHOUT_TAGS || "").trim() === "1";   // test switch: same approved script, spoken without its audio tags
  const sent0 = timing.applyPronunciations(tagged, pronunciations);
  const sent = noTags ? timing.withoutTags(sent0) : sent0; // respellings are spoken, never shown: the captions below are mapped back to the written words
  const res = await postJson("api.elevenlabs.io", timing.endpointPath(voiceId), { "xi-api-key": apiKey }, timing.buildRequest(sent, { modelId: TTS_MODEL }), 180000);
  const j = res.json;
  if (own && res.status !== 200) throw new Error(voiceLib.explainFailure(res.status, res.json).message + " Your own voice could not narrate this reel. Fix it in Marketing Profile, or switch to an SSP voice, then run it again.");
  if (res.status !== 200 || !j || !j.audio_base64) throw new Error(`The narration service returned ${res.status}${res.json && res.json.detail && res.json.detail.message ? ": " + res.json.detail.message : ""}`);
  const audio = Buffer.from(j.audio_base64, "base64");
  const al = j.alignment;
  const lastEnd = al && al.character_end_times_seconds && al.character_end_times_seconds[al.character_end_times_seconds.length - 1];
  const check = timing.checkAlignment(al, sent, lastEnd);
  if (!check.ok) throw new Error("The narration timings were not usable: " + check.problems.join(" "));
  let words = timing.restorePronunciations(timing.wordsFromAlignment(al), pronunciations, tagged);
  if (!timing.wordsMatchCaption(words, tagged)) {
    const same = timing.reconcileWords(words, tagged); // differs only in punctuation or case: the caption keeps the approved spelling
    if (!same) throw new Error("The narration timings do not match the approved words.");
    words = same;
  }
  const key = `agent-marketing-assets/${job.user_id}/${job.project_id}/${job.id}/narration.mp3`;
  await put(key, audio, "audio/mpeg");
  const durationSec = Math.round(Math.max(lastEnd + 0.4, (audio.length * 8) / 128000) * 100) / 100; // default output is 128 kbps mp3
  const rec = { key, duration_sec: durationSec, words: words.map((w) => ({ text: w.text, start: w.start, end: w.end })), voice_id: voiceId, model_id: TTS_MODEL, audio_tags: !noTags, characters: sent.length, pronunciations_applied: sent !== tagged ? timing.cleanPronunciations(pronunciations).length : 0 };
  const usage = { ...(job.usage || {}), narration_characters: sent.length, ...(own ? { narration_own_key: true } : {}) };
  job.assets = { ...(job.assets || {}), audio: rec }; job.usage = usage;
  await patchJob(job.id, { assets: job.assets, usage });
  return rec;
}

// ── 2. images ─────────────────────────────────────────────────────────────────────────────────────────────────
function postEdit(prompt, refBuffer, refMime, size) {
  const refs = Array.isArray(refBuffer) ? refBuffer : [{ buffer: refBuffer, mime: refMime }];   // Nov 28, 2026: headshot first, then the approved pose
  return new Promise((resolve, reject) => {
    const boundary = "----AMBoundary" + crypto.randomBytes(6).toString("hex");
    const field = (n, v) => `--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}`;
    const text = Buffer.from([field("model", IMAGE_MODEL), field("prompt", prompt), field("n", "1"), field("size", size), field("quality", img.settings().quality), field("output_format", "png")].join("\r\n") + "\r\n", "utf8");
    const files = refs.flatMap((r, n) => [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="reference${n + 1}.png"\r\nContent-Type: ${r.mime}\r\n\r\n`, "utf8"), r.buffer, Buffer.from("\r\n", "utf8")]);
    const body = Buffer.concat([text, ...files, Buffer.from(`--${boundary}--\r\n`, "utf8")]);
    const req = https.request({ hostname: "api.openai.com", path: "/v1/images/edits", method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": `multipart/form-data; boundary=${boundary}`, "Content-Length": body.length } }, (res) => {
      let d = ""; res.setEncoding("utf8"); res.on("data", (c) => (d += c)); res.on("end", () => { try { resolve({ status: res.statusCode, json: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, json: null }); } });
    });
    req.setTimeout(240000, () => req.destroy(new Error("Image request timed out")));
    req.on("error", reject); req.write(body); req.end();
  });
}
// reference: { buffer, mime } for an image of the agent (their own profile photo), else a plain concept image.
async function generateImage(prompt, size, reference) {
  const res = reference
    ? await postEdit(prompt, reference.refs || reference.buffer, reference.mime, size)
    : await postJson("api.openai.com", "/v1/images/generations", { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, { model: IMAGE_MODEL, prompt, n: 1, size, quality: img.settings().quality, output_format: "png" }, 240000);
  const b64 = res.json && res.json.data && res.json.data[0] && res.json.data[0].b64_json;
  if (res.status >= 300 || !b64) {
    const msg = res.json && res.json.error && res.json.error.message ? res.json.error.message : `Image service returned ${res.status}`;
    throw new Error(/safety|policy|moderation/i.test(msg) ? "An image was declined by the image service. Adjust that scene's description and try again." : `An image could not be created (${String(msg).slice(0, 120)})`);
  }
  return Buffer.from(b64, "base64");
}
async function fetchPhoto(url) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error("One of your chosen photos could not be loaded. Choose it again on the Visuals step.");
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > 25 * 1024 * 1024) throw new Error("One of your chosen photos is too large to use.");
  return b;
}
// Closing plate (no picture of its own): a darkened, softly blurred version of the nearest earlier scene's image, so the closing
// text sits on the same photography as the rest of the Reel. No brand colours; with no earlier picture, a neutral warm charcoal.
async function objectBuffer(Key) {
  const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET(), Key }));
  const chunks = [];
  for await (const c of r.Body) chunks.push(c);
  return Buffer.concat(chunks);
}
const objectExists = async (Key) => { try { await s3.send(new HeadObjectCommand({ Bucket: BUCKET(), Key })); return true; } catch (e) { return false; } };
async function closingPlate(format, sourceBuf) {
  const [w, h] = format === "9x16" ? [1080, 1920] : [1920, 1080];
  if (sourceBuf) return sharp(sourceBuf).rotate().resize(w, h, { fit: "cover" }).blur(38).modulate({ brightness: 0.5, saturation: 0.85 }).png().toBuffer();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><radialGradient id="g" cx="0.3" cy="0.25" r="0.9"><stop offset="0" stop-color="#4a4238"/><stop offset="1" stop-color="#1c1a18"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function prepareImages(job, project, narrative, brand, formats, profile) {
  const images = { ...((job.assets && job.assets.images) || {}) };
  // photos the agent chose themselves on the Visuals step (not generated by us): used for every format
  const ownRes = await supabase("GET", "agent_marketing_assets", null, `?project_id=eq.${job.project_id}&user_id=eq.${job.user_id}&status=eq.approved&source=neq.gpt_image_2&select=scene_index,version,asset_key,original_url,ai_generated&order=version.desc`);
  const ownRows = new Map();
  for (const r of (Array.isArray(ownRes.data) ? ownRes.data : [])) if (!ownRows.has(r.scene_index) && (r.asset_key || /^https:\/\//.test(r.original_url || ""))) ownRows.set(r.scene_index, r);
  // images the agent APPROVED on the Visuals step are reused for their own format (a 9:16 image for the 9:16 Reel, a 16:9 image for the 16:9 Reel)
  const rows = await supabase("GET", "agent_marketing_assets", null, `?project_id=eq.${job.project_id}&user_id=eq.${job.user_id}&source=eq.gpt_image_2&select=scene_index,version,status,asset_key,generation&order=version.desc`);
  const existing = (Array.isArray(rows.data) ? rows.data : []).filter((r) => r.asset_key && r.status === "approved" && r.generation && r.generation.state === "done" && (r.generation.format === "16x9" || r.generation.format === "9x16"));
  // Nov 29, 2026: the images each format will show, checked for neighbouring scenes that repeat one before anything is generated; checked again on the final selections below.
  const approvedFmt = existing.map((r) => ({ scene_index: r.scene_index, format: r.generation.format, asset_key: r.asset_key }));
  const ownMap = new Map([...ownRows].map(([k, r]) => [k, { key: r.asset_key || r.original_url }]));
  const replaced = rptLib.replacedScenes({ scenes: narrative.scenes, approved: approvedFmt, own: ownMap, formats });
  const repeatGate = (approved) => {
    const ids = rptLib.identities({ scenes: narrative.scenes, approved, own: ownMap, formats });
    const open = rptLib.unresolved(ids, (project.narrative || {}).imageRepeatKeep, formats);
    if (open.length) throw new Error(`${rptLib.messages(open).join(" ")} Open the storyboard, replace one of the images or choose to keep the repeat, then render again.`);
  };
  repeatGate(approvedFmt);
  Object.defineProperty(job, "__replaced", { value: replaced, enumerable: false, configurable: true });   // not stored with the job; buildManifest reads it
  const needs = assetsLib.imageNeeds(narrative, new Set(ownRows.keys()), { series: require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template), replaced });
  const unsupported = needs.filter((n) => n.kind === "unsupported");
  if (unsupported.length) throw new Error(`Scene ${unsupported[0].scene + 1} uses a visual source (${unsupported[0].source || "none"}) that Agent Marketing rendering does not support yet.`);
  const todo = [];
  for (const n of needs) for (const f of formats) {
    const slot = `${n.scene}_${f}`;
    if ((n.kind === "reuse" && !(n.replacedFormats || []).includes(f)) || (images[slot] && images[slot].key)) continue;
    // Nov 29, 2026: a card set to "My scene image" shows the Image of you the subscriber approved for it, even where the template would otherwise draw a brand plate (the closing).
    const sceneRole = ["opening", "closing"].find((r) => ((job.assets && job.assets.cards) || {})[r] === "scene" && require("./lib/agent-marketing-scene-card-lib").sceneIndexFor(narrative, r) === n.scene);
    if (sceneRole) {
      const mine = existing.find((r) => r.scene_index === n.scene && r.generation.format === f && r.generation.kind === "agent_scene");
      if (mine) { images[slot] = { key: mine.asset_key, source: "existing_project_image" }; continue; }
    }
    if (n.kind === "plate") { todo.push({ slot, n, f, plate: true }); continue; }
    if (n.kind === "own") { todo.push({ slot, n, f, own: ownRows.get(n.scene) }); continue; }
    const adopt = existing.find((r) => r.scene_index === n.scene && r.generation.format === f);   // the image the agent approved for THIS format
    if (adopt) { images[slot] = { key: adopt.asset_key, source: "existing_project_image" }; continue; }
    todo.push({ slot, n, f });
  }
  if (todo.some((t) => !t.plate) && !process.env.OPENAI_API_KEY) throw new Error("Image generation is not configured.");
  // Vertical recomposition applies to a newly generated 9:16 image when the project has both formats and there is a 16:9 image to compose from.
  const recompose = !!(job.assets && job.assets.recompose);
  const wideFor = (scene) => {
    const approved = existing.find((r) => r.scene_index === scene && r.generation.format === "16x9");
    if (approved) return approved.asset_key;
    const made = images[`${scene}_16x9`];
    return made && made.key && made.source === "gpt_image_2" ? made.key : null;
  };
  const isRecompose = (t) => recompose && t.f === "9x16" && !t.own && !t.plate && (project.formats || []).includes("16x9");
  const usage = { ...(job.usage || {}) };
  let done = 0;
  const worker = async (t) => {
    const base = `agent-marketing-assets/${job.user_id}/${job.project_id}/${job.id}/${t.slot}`;
    let buf, source;
    if (t.plate) {
      let src = null;
      for (let i = t.n.scene - 1; i >= 0 && !src; i--) { const e = images[`${i}_${t.f}`]; if (e && e.key && e.source !== "closing_plate") { try { src = await objectBuffer(e.key); } catch (_) { /* fall back to neutral */ } } }
      buf = await closingPlate(t.f, src); source = "closing_plate";
    }
    else if (t.own) {
      const [w, h] = t.f === "9x16" ? [1080, 1920] : [1920, 1080];
      const src = t.own.asset_key ? await objectBuffer(t.own.asset_key) : await fetchPhoto(t.own.original_url);
      buf = await sharp(src).rotate().resize(w, h, { fit: "cover", position: t.f === "9x16" ? sharp.strategy.attention : "centre" }).png().toBuffer(); source = "own_photo";
    }
    else if (isRecompose(t) && wideFor(t.n.scene)) {
      // Vertical recomposition: composed from the 16:9 image of this scene (approved earlier, or made just before this one in this run).
      const wide = wideFor(t.n.scene), kind = t.n.imageKind;
      const mimeOf = (k) => (/\.jpe?g$/i.test(k) ? "image/jpeg" : /\.webp$/i.test(k) ? "image/webp" : "image/png");
      let reference = { buffer: await objectBuffer(wide), mime: mimeOf(wide) };
      if (kind === "agent_scene") {
        const refKey = img.pickReferenceKey(profile);
        if (!refKey) throw new Error("Add a headshot or full-body photo to your Marketing Profile first, so the image of you can be made.");
        reference = { refs: [reference, { buffer: await objectBuffer(refKey), mime: mimeOf(refKey) }] };
      }
      const prompt = img.buildRecomposePrompt({ kind, scenePrompt: t.n.prompt, framing: t.n.framing && t.n.framing[t.f], people: img.peopleAllowedFor(project), facing: require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template) && img.isEdgeScene(narrative, t.n.scene) });
      buf = await generateImage(prompt, img.tallSize(), reference);
      source = "gpt_image_2"; usage.images_generated = (usage.images_generated || 0) + 1; usage.images_recomposed = (usage.images_recomposed || 0) + 1; usage.image_model = "gpt-image-2"; usage.image_quality = img.settings().quality;
    }
    else {
      let prompt = img.buildFormatPrompt({ kind: t.n.imageKind, scenePrompt: t.n.prompt, format: t.f, framing: t.n.framing && t.n.framing[t.f], people: img.peopleAllowedFor(project), facing: require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template) && img.isEdgeScene(narrative, t.n.scene) });
      let reference = null;
      if (t.n.imageKind === "agent_scene") {
        const refKey = img.pickReferenceKey(profile);
        if (!refKey) throw new Error("Add a headshot or full-body photo to your Marketing Profile first, so the image of you can be made.");
        const mimeOf = (k) => (/\.jpe?g$/i.test(k) ? "image/jpeg" : /\.webp$/i.test(k) ? "image/webp" : "image/png");
        reference = { buffer: await objectBuffer(refKey), mime: mimeOf(refKey) };
        // Nov 28, 2026: a series Reel's supporting shot of the agent uses the approved pose beside the headshot; with no approved pose it uses the profile photo as before.
        if (poseLib.isEnabledFor(project) && t.n.pose) {
          const r = poseLib.resolvePose({ suggested: t.n.pose, approved: await poseLib.approvedPoses(job.user_id, supabase) });
          if (r.pose) {
            const headKey = profile.headshot_key || refKey;
            reference = { refs: [{ buffer: await objectBuffer(headKey), mime: mimeOf(headKey) }, { buffer: await objectBuffer(r.pose.key), mime: mimeOf(r.pose.key) }] };
            prompt = poseLib.promptWithPose(prompt, r.pose);
          }
        }
      }
      buf = await generateImage(prompt, t.f === "9x16" ? img.tallSize() : img.SIZES[img.WIDE], reference);
      source = "gpt_image_2"; usage.images_generated = (usage.images_generated || 0) + 1; usage.image_model = "gpt-image-2"; usage.image_quality = img.settings().quality;
    }
    const key = `${base}_${crypto.randomBytes(3).toString("hex")}.png`;
    await put(key, buf, "image/png");
    images[t.slot] = { key, source, ...(source === "own_photo" ? { ai: !!(t.own && t.own.ai_generated) } : {}) };
    done++;
    job.assets = { ...(job.assets || {}), images }; job.usage = usage;
    await patchJob(job.id, { assets: job.assets, usage, step: `Images ${done} of ${todo.length}` });
  };
  // pictures first, then the vertical recompositions that are built from the wide ones; plates built from pictures go last
  const runAll = async (queue) => { const runners = Array.from({ length: Math.min(3, queue.length) }, async () => { for (let t = queue.shift(); t; t = queue.shift()) await worker(t); }); await Promise.all(runners); };
  const plates = todo.filter((t) => t.plate);
  await runAll(todo.filter((t) => !t.plate && !isRecompose(t)));
  await runAll(todo.filter((t) => !t.plate && isRecompose(t)));
  for (const t of plates) await worker(t);
  // final selections, each format on its own: the images that will actually be used (generated this run or approved earlier)
  repeatGate(Object.entries(images).filter(([, v]) => v && v.key && (v.source === "gpt_image_2" || v.source === "existing_project_image")).map(([slot, v]) => { const [sc, f] = slot.split("_"); return { scene_index: Number(sc), format: f, asset_key: v.key }; }));
  job.assets = { ...(job.assets || {}), images };
  return images;
}

// ── 4. hand to Railway ────────────────────────────────────────────────────────────────────────────────────────
function railwayPost(pathname, payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${process.env.RAILWAY_RENDER_URL}${pathname}`);
    const body = JSON.stringify(payload);
    const req = https.request({ hostname: url.hostname, path: url.pathname, method: "POST", headers: { "x-railway-secret": process.env.RAILWAY_SECRET, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      let d = ""; res.setEncoding("utf8"); res.on("data", (c) => (d += c)); res.on("end", () => { let j = null; try { j = JSON.parse(d); } catch { /* */ } resolve({ status: res.statusCode, json: j }); });
    });
    req.setTimeout(30000, () => req.destroy(new Error("Railway request timed out")));
    req.on("error", reject); req.write(body); req.end();
  });
}
// Railway returns the exact narration seconds for one scene as an mp3 (the optional lip-sync step sends them to HeyGen).
function railwayExcerpt(narrationUrl, start, end) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${process.env.RAILWAY_RENDER_URL}/agent-marketing-excerpt`);
    const body = JSON.stringify({ url: narrationUrl, start, end });
    const req = https.request({ hostname: url.hostname, path: url.pathname, method: "POST", headers: { "x-railway-secret": process.env.RAILWAY_SECRET, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => (res.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(`The excerpt service returned ${res.statusCode}`))));
    });
    req.setTimeout(60000, () => req.destroy(new Error("The excerpt request timed out")));
    req.on("error", reject); req.write(body); req.end();
  });
}
// Optional Lip sync (off unless the job asked for it). Never stops the Reel: anything that goes wrong leaves the still headshot and is reported.
async function runLipSync(job, manifest, audio, profile) {
  const badgeLib = require("./lib/agent-marketing-badge-lib");
  const lip = require("./lib/agent-marketing-lipsync-lib");
  if (!lip.requested(job)) return { manifest, report: null };
  await patchJob(job.id, { step: "Animating your headshot" });
  try {
    const hg = lip.live(process.env) ? require("./lib/heygen-lib").client({ apiKey: process.env.HEYGEN_API_KEY }) : null;
    const r = await lip.prepareLipSync({
      job, manifest, audio, headshotKey: profile.headshot_key,
      presenter: manifest.brand && manifest.brand.presenter_key ? { key: manifest.brand.presenter_key, roles: manifest.brand.presenter_roles || [] } : null,
      // Nov 29, 2026: cards the subscriber set to "My scene image": each gets one clip per format, made from the very picture the card shows (manifest scene.visual.image_keys).
      scene: (() => {
        const roles = ["opening", "closing"].filter((r) => ((job.assets && job.assets.cards) || {})[r] === "scene");
        if (!roles.length) return null;
        const images = {}; (manifest.scenes || []).forEach((s) => { if (s.visual && s.visual.image_keys) images[s.n] = s.visual.image_keys; });
        return { roles, formats: job.formats || [], images };
      })(),
      env: process.env,
      deps: {
        badgeImage: (key, aspect) => badgeLib.ensureBadge({ key, aspect, exists: objectExists, get: objectBuffer, put }),
        cutExcerpt: railwayExcerpt, put, presign, heygen: hg,
        saveState: async (state) => { job.assets = { ...(job.assets || {}), lipsync: state }; await patchJob(job.id, { assets: job.assets }); },
      },
    });
    job.usage = { ...(job.usage || {}), lipsync: r.report, lipsync_budget: r.budget };
    await patchJob(job.id, { usage: job.usage });
    return { manifest: r.manifest, report: r.report };
  } catch (e) {
    console.error("[agent-marketing-lipsync] failed, using still headshots:", e.message);
    const report = lip.targets(manifest).map((t) => ({ n: t.n, role: t.role, status: "fallback", reason: String(e.message).slice(0, 120) }));
    job.usage = { ...(job.usage || {}), lipsync: report };
    try { await patchJob(job.id, { usage: job.usage }); } catch (pe) { /* the Reel goes on */ }
    return { manifest, report };
  }
}
// The branding the Reel carries, from the subscriber's default Marketing Profile. The logo is optional (Nov 9, 2026): it is passed only when the profile has one.
function brandFromProfile(profile) {
  return { primary: profile.brand_primary, secondary: profile.brand_secondary, border: profile.brand_border, font: profile.brand_font || undefined, headshot_key: profile.headshot_key, ...(profile.logo_key ? { logo_key: profile.logo_key } : {}), agent: { name: profile.licensed_name, brokerage: profile.brokerage_name || "" } };
}
// Every storage key the renderer needs a download link for.
function dispatchKeys(manifest, headshotKey) {
  const keys = new Set([manifest.audio.narration_key]);
  if (headshotKey) keys.add(headshotKey);
  if (manifest.brand && manifest.brand.logo_key) keys.add(manifest.brand.logo_key);
  if (manifest.brand && manifest.brand.presenter_key) keys.add(manifest.brand.presenter_key);
  manifest.scenes.forEach((s) => Object.values(s.visual.image_keys || {}).forEach((k) => keys.add(k)));
  manifest.scenes.forEach((s) => { if (s.lipsync && s.lipsync.clip_key) keys.add(s.lipsync.clip_key); if (s.lipsync && s.lipsync.clip_keys) Object.values(s.lipsync.clip_keys).forEach((k) => { if (k) keys.add(k); }); });
  return keys;
}
async function dispatchRender(job, manifest, headshotKey) {
  const keys = dispatchKeys(manifest, headshotKey);
  const assets = {};
  for (const k of keys) assets[k] = await presign(k, 12 * 3600);
  const r = await railwayPost("/render-agent-marketing", { jobId: job.id, manifest, assets, musicStyle: job.music || "default" });
  return r;
}

exports.brandFromProfile = brandFromProfile;
exports.dispatchKeys = dispatchKeys;
exports.handler = async (event) => {
  const h = event.headers || {};
  const key = process.env.INTERNAL_API_KEY || "";
  // Development deploys only: the page starts this job with the subscriber's own login token (see self-dispatch-lib pageDispatch).
  let pageUser = null;
  if (!key || h["x-internal-key"] !== key) {
    pageUser = await require("./lib/self-dispatch-lib").pageDispatchUser(event);
    if (!pageUser) return { statusCode: 401, body: "" };
  }
  let job = null;
  try {
    const body = JSON.parse(event.body || "{}");
    if (!/^[\w-]{6,80}$/.test(String(body.jobId || ""))) return { statusCode: 400, body: "" };
    const jr = await supabase("GET", "agent_marketing_jobs", null, `?id=eq.${encodeURIComponent(body.jobId)}&select=*&limit=1`);
    job = Array.isArray(jr.data) ? jr.data[0] : null;
    if (!job || !am.isEnabledFor(job.user_id) || (pageUser && job.user_id !== pageUser)) return { statusCode: 404, body: "" };
    if (!["queued", "error"].includes(job.status) && !(job.status === "done" && body.rerender === true && body.retry) || (job.status === "error" && !body.retry)) return { statusCode: 200, body: "" }; // late or duplicate call
    await patchJob(job.id, { status: "preparing", error: null, step: "Starting", attempt: body.retry ? job.attempt + 1 : job.attempt });

    const pr = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${job.project_id}&user_id=eq.${job.user_id}&select=*&limit=1`);
    const project = Array.isArray(pr.data) ? pr.data[0] : null;
    if (!project) return await fail(job, "The project was not found."), { statusCode: 200, body: "" };
    let narrative = project.narrative_approved;
    if (!narrative || !project.narrative_approved_at || !Array.isArray(narrative.scenes) || !narrative.narrationTagged) return await fail(job, "The narration has not been approved yet."), { statusCode: 200, body: "" };
    // Nov 14, 2026 (Sam, Option 2 beta; article-led switch only): an approved script that no longer matches the scenes it carries gets its storyboard rebuilt from the
    // approved words, with ONE planning call. The narration is never changed. If the storyboard cannot be built the job stops with an explicit, retryable error and
    // the earlier scenes are NOT used. An unchanged script keeps its storyboard and makes no call.
    // Nov 28, 2026 (Sam): a series reel renders the storyboard the subscriber approved, exactly as saved. It never makes a planning call here; scenes that do not match the
    // approved words stop the job so the storyboard is reviewed again.
    if (require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template)) {
      if (am.storyboardNeeded(narrative)) return await fail(job, "The scenes for this script haven't been reviewed yet. Open the storyboard, review the scenes, then render again."), { statusCode: 200, body: "" };
      if (require("./lib/agent-marketing-review-overlays-lib").needed(project.template, narrative, project.intake)) return await fail(job, "The text overlays for this review haven't been prepared yet. Open the storyboard, review it, then render again."), { statusCode: 200, body: "" };
      // Overlays are checked against the space of every format of THIS render, at the approved size, before anything is made (Sam, Nov 28, 2026): one that does not fit stops the job and names the scene.
      if (project.template === "agent_review_highlights" && project.intake && String(project.intake.reviewText || "").trim()) {
        try {
          const fitLib = require("./lib/agent-marketing-overlay-fit-lib");
          const fit = await fitLib.check({ ov: narrative.reviewOverlays, labels: require("./lib/agent-marketing-series-lib").cardLabels(project.template, project.intake, narrative), reviewText: project.intake.reviewText, scenes: narrative.scenes, formats: job.formats });
          if (!fit.ok) return await fail(job, `${fit.problems.join(". ")}. Open the storyboard, shorten the overlay or rewrite it, then render again.`), { statusCode: 200, body: "" };
        } catch (e) { return await fail(job, e && e.code === "fit_unavailable" ? "The text fit check isn't available right now. Please try rendering again in a moment." : "The text overlays could not be checked. Please try again."), { statusCode: 200, body: "" }; }
      }
    } else if (require("./lib/agent-marketing-b1-evidence-lib").enabled() && am.storyboardNeeded(narrative)) {
      await patchJob(job.id, { step: "Planning the scenes from your script" });
      let rebuilt;
      try { rebuilt = await planLib.rebuildApprovedStoryboard({ project, narrative, anthropicKey: process.env.ANTHROPIC_API_KEY }); }
      catch (e) { return await fail(job, e && e.code === "storyboard_failed" ? e.message : "We couldn't build the scene plan from your approved script. Your script is unchanged. Please try again."), { statusCode: 200, body: "" }; }
      let kept = null;
      try { kept = await supabase("PATCH", "agent_marketing_projects", { narrative_approved: rebuilt }, `?id=eq.${project.id}&user_id=eq.${job.user_id}`); } catch (e) { kept = null; }
      if (!kept || kept.status < 200 || kept.status >= 300) return await fail(job, "The scene plan could not be saved. Your script is unchanged. Please try again."), { statusCode: 200, body: "" };
      narrative = rebuilt;
    } else if (!require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template)) {
      // A script approved before its scene text was re-matched to an edited narration is re-matched here (the words and their order are the narration's own).
      narrative = { ...narrative, scenes: require("./lib/agent-marketing-timing-lib").realignScenes(narrative.scenes, narrative.narrationTagged).scenes };
    }
    const topic = project.selected_topic || {};
    if (project.selected_topic && narrative.intakeHash && narrative.intakeHash !== planLib.intakeHash(project.intake, project.selected_topic)) return await fail(job, "Your approved script was written for a different topic or different answers than the ones now on this project. Go back to the Script step, write a new script for your topic, approve it, and make the Reel again."), { statusCode: 200, body: "" };
    const reportFigures = topic.reportFigures;
    const noticeInfo = assetsLib.parseNotice(narrative.notice || topic.reportNotice);
    // Two kinds of Reel: from an uploaded MetroList report (verified figures + the MetroList notice), or from web research (checked,
    // dated sources + an on-screen source line, text cards only for now).
    // Nov 28, 2026: a series Reel (a professional introduction or an educational reel) has no MetroList report and no research source. It carries no notice and no source line.
    // Local Market Insider keeps its evidence requirement below, unchanged.
    const isSeries = require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template);
    const fromReport = !isSeries && Array.isArray(reportFigures) && reportFigures.length > 0;
    if (fromReport && !noticeInfo) return await fail(job, "The report has no dates or printed publication line for the MetroList notice. Upload a MetroList report that shows one."), { statusCode: 200, body: "" };
    if (!isSeries && !fromReport && !sourcesLib.sourceLine(topic.sources, topic.scopeNote)) return await fail(job, sourcesLib.usableSources(topic.sources).length ? "The source note for this topic is too long to show on screen. Run the research again to get a shorter one." : "This Reel needs either your uploaded report or at least one checked, dated research source."), { statusCode: 200, body: "" };
    const profile = await getProfileRow(job.user_id);
    if (!profile || !profile.licensed_name || !profile.headshot_key) return await fail(job, "Your Agent Profile needs your name and headshot before a Reel can be made."), { statusCode: 200, body: "" };
    const brand = brandFromProfile(profile);
    // Nov 29, 2026 (Sam): the subscriber chooses, for each of the opening and closing cards, the headshot circle (the default) or the seated-at-desk picture from their Appearance Sheet.
    // The choice was made where the Reel is made (job.assets.cards). A card is only switched when the pose is approved; on any failure reading the sheet the headshot stays.
    // Dec 12, 2026 (Sam): every Reel with opening and closing cards offers it, Article-Led ones included.
    try {
        const cards = (job.assets && job.assets.cards) || {};
        const roles = ["opening", "closing"].filter((r) => cards[r] === "seated");
        if (roles.length) {
          const seated = await poseLib.seatedDesk(job.user_id, supabase);
          if (seated && seated.key) { brand.presenter_key = seated.key; brand.presenter_roles = roles; job.usage = { ...(job.usage || {}), presenter: { pose: "seated_desk", asset_id: seated.assetId, cards: roles } }; }
        }
    } catch (e) { /* the sheet could not be read: the headshot stays */ }
    const formats = job.formats;
    job.music = project.music || "default";

    await patchJob(job.id, { step: "Recording the narration" });
    // The agent's saved corrections (any word that is common for them: a name, a place) plus this project's own, only where the word is in this script.
    let savedProns = [];
    try { const sp = await supabase("GET", "agent_marketing_pronunciations", null, `?user_id=eq.${job.user_id}&select=items&limit=1`); savedProns = (Array.isArray(sp.data) && sp.data[0] && sp.data[0].items) || []; } catch (e) { /* the project's own corrections are still used */ }
    const prons = timing.usablePronunciations(narrative.narrationTagged, timing.mergePronunciations(savedProns, narrative.pronunciations));
    const audio = await prepareNarration(job, project, narrative.narrationTagged, prons);
    await patchJob(job.id, { step: "Creating the images" });
    const images = await prepareImages(job, project, narrative, brand, formats, profile);
    const imageKeys = {};
    for (const [slot, v] of Object.entries(images)) { const [sc, f] = slot.split("_"); (imageKeys[sc] = imageKeys[sc] || {})[f] = v.key; }

    await patchJob(job.id, { step: "Writing the card text" });
    // Claude writes the statement cards' text as the agent's perspective, within the word caps; a card that fails its checks (or any problem here) falls back to capped narration text.
    let cardCopy = {};
    const ccNotes = [];
    // A series Reel's cards use the script's own words (capped); the card writer's prompt is written for local-market videos, so it is not used for them.
    const askCardCopy = isSeries ? async () => ({}) : () => cardCopyLib.writeCardCopy({ project, narrative, intake: project.intake, reportFigures: fromReport ? reportFigures : [], anthropicKey: process.env.ANTHROPIC_API_KEY, log: (m) => { ccNotes.push(String(m).slice(0, 160)); console.log("[agent-marketing-card-copy]", m); } });
    try {
      cardCopy = await askCardCopy();
      // Oct 29, 2026: a Reel came back with no statement or support lines on its middle cards (the writer's reply was unusable); one more ask before falling back.
      if (!Object.keys(cardCopy).length && cardCopyLib.statementScenes(narrative, project.intake, []).length) cardCopy = await askCardCopy();
    }
    catch (e) { ccNotes.push("failed: " + String(e.message).slice(0, 160)); console.error("[agent-marketing-card-copy] failed, using fallback text:", e.message); }
    // Oct 30, 2026: big-number cards without a template line (median sold price, average for-sale price) showed the figure alone; Claude writes the comparison line from the scene's own narration.
    if (!isSeries) try {
      const trails = await cardCopyLib.writeTrails({ project, narrative, intake: project.intake, reportFigures: fromReport ? reportFigures : [], anthropicKey: process.env.ANTHROPIC_API_KEY, log: (m) => { ccNotes.push(String(m).slice(0, 160)); console.log("[agent-marketing-card-copy]", m); } });
      for (const [k, v] of Object.entries(trails)) cardCopy[k] = { ...(cardCopy[k] || {}), ...v };
    } catch (e) { ccNotes.push("trail failed: " + String(e.message).slice(0, 120)); }
    job.usage = { ...(job.usage || {}), card_copy: { accepted: Object.keys(cardCopy).length, notes: ccNotes.slice(0, 8) } };
    await patchJob(job.id, { usage: job.usage });
    await patchJob(job.id, { step: "Checking the facts and layout" });
    const built = assetsLib.buildManifest({ replaced: job.__replaced, imageProvenance: assetsLib.imageProvenance(images), disclosureKind: assetsLib.disclosureKind(project), cardCopy, voiceShape: assetsLib.voiceShapeFrom(process.env), projectId: project.id, formats, narrative, opening: job.assets && job.assets.opening, intake: project.intake, reportFigures: fromReport ? reportFigures : [], articleTopic: fromReport && topic.origin === "web" ? topic : undefined, notice: fromReport ? noticeInfo : undefined, webTopic: fromReport || isSeries ? undefined : topic, seriesCards: isSeries ? require("./lib/agent-marketing-series-lib").cardLabels(project.template, project.intake, narrative) : undefined, brand, narrationTagged: narrative.narrationTagged, audio: { narration_key: audio.key, duration_sec: audio.duration_sec, words: audio.words }, imageKeys });
    await patchJob(job.id, { validation: built.validation, manifest: built.manifest });
    if (!built.validation.ok) return await fail(job, "The Reel did not pass its checks: " + built.validation.errors.map((e) => e.message).join(" | ")), { statusCode: 200, body: "" };

    // Nov 29, 2026: the last look, at what the renderer will actually be given. Each format is read from its own image keys, so one format can repeat while the other does not.
    {
      const sc = (built.manifest && built.manifest.scenes) || [];
      const open = rptLib.fromKeys(sc.map((x) => (x.visual && x.visual.image_keys) || {}), sc.length, formats, (project.narrative || {}).imageRepeatKeep);
      if (open.length) return await fail(job, `${rptLib.messages(open.map((x) => ({ a: x.a, b: x.b, formats: [x.format] }))).join(" ")} Open the storyboard, replace one of the images or choose to keep the repeat, then render again.`), { statusCode: 200, body: "" };
    }

    const withLip = await runLipSync(job, built.manifest, audio, profile);
    if (withLip.manifest !== built.manifest) await patchJob(job.id, { manifest: withLip.manifest });
    await patchJob(job.id, { status: "ready", step: "Sending to the renderer" });
    const r = await dispatchRender(job, withLip.manifest, profile.headshot_key);
    if (r.status !== 202) return await fail(job, r.status === 429 ? "The renderer is busy. Please try again in a few minutes." : `The renderer did not accept the job (${r.status}).`), { statusCode: 200, body: "" };
    await patchJob(job.id, { status: "rendering", step: "Rendering" });
  } catch (err) {
    console.error("[agent-marketing-prepare-background] failed:", err.message);
    if (job) { try { await fail(job, err.message); } catch (e) { console.error("could not write error state:", e.message); } }
  }
  return { statusCode: 200, body: "" };
};

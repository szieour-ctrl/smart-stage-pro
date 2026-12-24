// agent-marketing-images.js — Netlify Function. Concept images (GPT Image 2) for Agent Marketing (Oct 22, 2026).
// Same switch as the rest of the feature; 404 when off.
//
//   GET  ?projectId=                       → every image slot (scene x format): latest state, preview link, what the next
//                                            generation costs, and the project's generation count and cap
//   POST { action: "generate", projectId, sceneIndex, format, confirmCharge? }
//        Starts one generation. The first image of a slot and one redo are included; later redos cost Images and are only
//        started when confirmCharge is true (otherwise the call answers 402 with the exact price so the page can ask).
//   POST { action: "elaborate", projectId, sceneIndex, kind: "concept"|"agent_scene", note? }
//        Turns the agent's optional note into one scrubbed image description (Claude + the content gate). Spends no try.
//        generate then accepts that text as `description` (it is re-checked on the server) plus `kind` and the raw `note`.
//   POST { action: "accept", projectId, assetId }            → makes it the approved image for that scene + format
//   POST { action: "reject", projectId, assetId }            → discards a draft
//   POST { action: "crop", projectId, assetId, cropX }       → saves where the vertical 9:16 window sits (centre, 0..1)
//   POST { action: "keep", projectId, assetId }              → saves an image to My Marketing Photos for reuse
//
// Rules in code: any scene can get a generated image (the agent chooses concept image or image of you; their own photo is the
// other choice, in agent-marketing-media). The agent scene needs a
// photo in the user's Marketing Profile; the 16:9 version of a scene is built from the approved 9:16 image when there is one;
// a hard cap on generations per project; charges are made before the call and refunded if it fails.
const { S3Client, GetObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3");
const { selfBase } = require("./lib/self-dispatch-lib");   // Nov 5, 2026: background jobs stay on the deploy that received the request
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { supabase } = require("./lib/marketing-profile-lib");
const { requireUser } = require("./lib/reel-auth-lib");
const quota = require("./lib/reel-quota-lib");
const am = require("./lib/agent-marketing-lib");
const img = require("./lib/agent-marketing-images-lib");
const elab = require("./lib/agent-marketing-image-elaborate-lib");
const gate = require("./lib/agent-marketing-gate");
const lipTest = require("./lib/agent-marketing-lipsync-test-lib");
const lipLib = require("./lib/agent-marketing-lipsync-lib");
const crypto = require("crypto");
const https = require("https");
const poseLib = require("./lib/agent-marketing-pose-lib");

const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (statusCode, obj) => ({ statusCode, headers, body: JSON.stringify(obj) });
const rowsOf = (r) => (r && Array.isArray(r.data) ? r.data : []);
const s3 = new S3Client({ region: process.env.S3_REGION, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY } });
async function presignGet(key) {
  try { return await getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key }), { expiresIn: 3600 }); } catch (e) { return null; }
}
// A link that saves the picture as a file (Nov 29, 2026, Sam): the subscriber can download any generated image, for example to try it elsewhere.
const downloadName = (a) => {
  const g = a.generation || {};
  const ext = (String(a.asset_key || "").match(/\.(png|jpe?g|webp)$/i) || [null, "png"])[1].toLowerCase();
  return `smart-stage-scene-${(Number(a.scene_index) || 0) + 1}-${String(g.format || "image")}-v${Number(a.version) || 1}.${ext}`;
};
async function presignDownload(key, filename) {
  try { return await getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: key, ResponseContentDisposition: `attachment; filename="${filename}"` }), { expiresIn: 3600 }); } catch (e) { return null; }
}
// ── "Try lip sync on this image" (Nov 29, 2026, Sam): the outside calls, handed to the rules in lib/agent-marketing-lipsync-test-lib ──
function postJsonTo(hostname, path, headers, bodyObj, timeoutMs) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const req = https.request({ hostname, path, method: "POST", headers: { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Request timed out")));
    req.on("error", reject); req.write(body); req.end();
  });
}
async function bucketBuffer(Key) {
  const r = await s3.send(new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key }));
  const chunks = []; for await (const c of r.Body) chunks.push(c); return Buffer.concat(chunks);
}
// The same voice the Reel will use: an SSP voice, or the subscriber's own ElevenLabs voice on their own key.
async function speak(project, userId, line) {
  const assetsLib = require("./lib/agent-marketing-assets-lib"), timing = require("./lib/agent-marketing-timing-lib"), voiceLib = require("./lib/agent-marketing-voice-lib");
  let voiceId, apiKey;
  if (project.voice === "custom") {
    const r = await supabase("GET", "agent_marketing_voices", null, `?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`);
    const row = rowsOf(r)[0];
    if (!row) throw new Error("Your own voice is not set up. Save it in Marketing Profile, or switch to an SSP voice.");
    const c = voiceLib.credentialsFrom(row); voiceId = c.voiceId; apiKey = c.apiKey;
  } else { voiceId = assetsLib.voiceIdFor(project.voice); apiKey = process.env.ELEVENLABS_API_KEY; }
  if (!voiceId || !apiKey) throw new Error("The voice for this Reel is not configured.");
  const res = await postJsonTo("api.elevenlabs.io", timing.endpointPath(voiceId), { "xi-api-key": apiKey }, timing.buildRequest(line, { modelId: process.env.AGENT_MARKETING_TTS_MODEL || "eleven_v4" }), 120000);
  if (res.status !== 200 || !res.json || !res.json.audio_base64) throw new Error(`The voice service returned ${res.status}.`);
  return Buffer.from(res.json.audio_base64, "base64");
}
async function lookAtFace(buf) {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const jpg = await require("sharp")(buf).resize({ width: 768, height: 768, fit: "inside" }).jpeg({ quality: 80 }).toBuffer();
  const res = await postJsonTo("api.anthropic.com", "/v1/messages", { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    { model: process.env.APPEARANCE_VISION_MODEL || "claude-sonnet-4-6", max_tokens: 60, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpg.toString("base64") } }, { type: "text", text: lipTest.FACE_PROMPT }] }] }, 12000);
  const t = res.json && res.json.content && res.json.content.find((b) => b.type === "text");
  return t ? t.text : null;
}
function lipTestDeps(asset, project, userId) {
  const bucketPut = (Key, Body, ContentType) => s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key, Body, ContentType }));
  const dir = `agent-marketing-assets/${userId}/${project.id}/lipsync-test`;
  return {
    now: () => Date.now(), id: () => crypto.randomBytes(5).toString("hex"),
    tts: (line) => speak(project, userId, line), put: bucketPut, presign: presignGet, imageBuffer: bucketBuffer, vision: lookAtFace,
    heygen: require("./lib/heygen-lib").client({ apiKey: process.env.HEYGEN_API_KEY }),
    keys: { audio: (id) => `${dir}/${id}.mp3`, clip: (id) => `${dir}/${id}.mp4` },
    save: async (tests) => { const up = await supabase("PATCH", "agent_marketing_assets", { generation: { ...(asset.generation || {}), lipsyncTests: tests } }, `?id=eq.${asset.id}&user_id=eq.${userId}`); if (up.status >= 300) throw new Error("Could not save this try."); asset.generation = { ...(asset.generation || {}), lipsyncTests: tests }; },
  };
}
const SELECTABLE = ["narrative_approved", "images", "ready_to_render"];

async function loadProject(id, userId) {
  if (!am.UUID_RE.test(String(id || ""))) return { error: reply(400, { error: "Missing or invalid project id" }) };
  const r = await supabase("GET", "agent_marketing_projects", null, `?id=eq.${id}&user_id=eq.${userId}&select=id,status,formats,narrative,template,intake,selected_topic,article_evidence_id&limit=1`);
  const row = rowsOf(r)[0];
  if (!row) return { error: reply(404, { error: "Project not found" }) };
  // B1 article evidence (development only, Nov 8, 2026): image notes and descriptions are checked with the same evidence as the script.
  // With AGENT_MARKETING_B1_EVIDENCE unset the row is unchanged.
  return { row: await require("./lib/agent-marketing-b1-stageb-run-lib").withPlanEvidence(row) };
}
const rpt = require("./lib/agent-marketing-repeat-lib");
// Nov 29, 2026: which image each scene shows in each format, from the approved images and the subscriber's own photos.
async function repeatState(project, assets, userId) {
  const ownRes = await supabase("GET", "agent_marketing_assets", null, `?project_id=eq.${project.id}&user_id=eq.${userId}&status=eq.approved&source=neq.gpt_image_2&select=scene_index,version,asset_key,original_url&order=version.desc`);
  const own = new Map();
  for (const r of rowsOf(ownRes)) if (!own.has(r.scene_index) && (r.asset_key || r.original_url)) own.set(r.scene_index, { key: r.asset_key || r.original_url });
  const approved = assets.filter((a) => a.status === "approved" && img.stateOf(a) === "done" && a.asset_key).map((a) => ({ scene_index: a.scene_index, format: img.fmtOf(a), asset_key: a.asset_key }));
  const formats = img.formatsOf(project);
  const ids = rpt.identities({ scenes: (project.narrative || {}).scenes, approved, own, formats });
  const acks = (project.narrative || {}).imageRepeatKeep;
  return { ids, acks, status: rpt.status(ids, acks), formats };
}
const loadAssets = async (projectId, userId) => rowsOf(await supabase("GET", "agent_marketing_assets", null, `?project_id=eq.${projectId}&user_id=eq.${userId}&source=eq.gpt_image_2&select=*&order=created_at.asc&limit=200`));

// A generation that never finished (worker died) is closed out and its charge refunded, so it cannot block the slot.
async function reapStale(assets, userId) {
  const now = Date.now();
  for (const a of assets) {
    const g = a.generation || {};
    if (g.state === "generating" && g.startedAt && now - Date.parse(g.startedAt) > img.STALE_GENERATING_MS) {
      const gen = { ...g, state: "error", error: "Timed out", finishedAt: new Date().toISOString() };
      await supabase("PATCH", "agent_marketing_assets", { generation: gen, status: "rejected" }, `?id=eq.${a.id}&user_id=eq.${userId}`);
      if (g.charged && g.charged.credits && !g.refunded) {
        try { const r = await quota.callDebitCredit(userId, g.charged.credits, "agent_marketing_image_refund_dispatch_failed", true); if (r.status === 200) gen.refunded = true; } catch (e) { console.error("stale refund failed:", e.message); }
        await supabase("PATCH", "agent_marketing_assets", { generation: gen }, `?id=eq.${a.id}&user_id=eq.${userId}`);
      }
      a.generation = gen; a.status = "rejected";
    }
  }
}

// The image a revision edits: this project's own finished image for this scene (kept or waiting for approval), never a failed or rejected one.
function reviseBase(assets, id, sceneIndex, format) {
  const a = (assets || []).find((x) => x.id === id);
  if (!a || a.scene_index !== sceneIndex || !a.asset_key) return null;
  if (format && img.fmtOf(a) !== format) return null;   // a 9:16 image is only revised into a 9:16 image
  const g = a.generation || {};
  if (g.state !== "done" || (a.status !== "proposed" && a.status !== "approved")) return null;
  return a;
}

async function viewOf(a) {
  const g = a.generation || {};
  return { id: a.id, sceneIndex: a.scene_index, format: g.format, kind: g.kind || null, state: g.state, status: a.status, version: a.version, error: g.state === "error" ? g.error : null, description: g.scenePrompt || null, note: g.note || null, fullPrompt: g.prompt || null, recomposedFrom: g.recomposedFrom || null, cropX: typeof g.cropX === "number" ? img.clampCrop(g.cropX) : img.defaultCropX(g.kind), url: g.state === "done" && a.asset_key ? await presignGet(a.asset_key) : null, downloadUrl: g.state === "done" && a.asset_key ? await presignDownload(a.asset_key, downloadName(a)) : null };
}

exports.downloadName = downloadName;
exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: { ...headers, "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" }, body: "" };
  const auth = await requireUser(event);
  if (auth.error) return reply(auth.error.status, auth.error.body);
  const userId = auth.user.id;
  if (!am.isEnabledFor(userId)) return reply(404, { error: "Not found" });

  try {
    if (event.httpMethod === "GET") {
      const p = await loadProject((event.queryStringParameters || {}).projectId, userId);
      if (p.error) return p.error;
      const assets = await loadAssets(p.row.id, userId);
      await reapStale(assets, userId);
      const st = img.settings();
      const slots = [];
      for (const { index, scene } of img.allScenes(p.row.narrative)) {
        for (const format of img.formatsOf(p.row)) {
          const mine = assets.filter((a) => a.scene_index === index && img.fmtOf(a) === format);
          const latest = mine[mine.length - 1];
          const approved = mine.filter((a) => a.status === "approved").pop();
          const q = img.quote(assets, index, format, undefined, img.formatsOf(p.row).length);
          slots.push({ sceneIndex: index, kind: scene.visualSource, plannedKind: img.plannedKind(scene), format, latest: latest ? await viewOf(latest) : null, approved: approved ? await viewOf(approved) : null, used: q.used, included: q.included, nextCredits: q.credits, capReached: q.capReached });
        }
      }
      // Nov 28, 2026: the poses the subscriber approved, and the pose the planner suggested for each supporting shot of the agent (the subscriber can override it).
      const approvedPoses = (await poseLib.approvedPoses(userId, supabase)).map((x) => ({ id: x.id, label: x.label }));
      slots.forEach((sl) => { const sc = (img.allScenes(p.row.narrative).find((x) => x.index === sl.sceneIndex) || {}).scene || {}; sl.pose = sc.pose || null; });
      const rs = await repeatState(p.row, assets, userId);
      const repeatsOut = rs.status.map((x) => ({ a: x.a, b: x.b, formats: x.formats, kept: x.kept, open: x.open, message: rpt.messages([x])[0] }));
      return reply(200, { repeats: repeatsOut, approvedPoses, lipsyncTest: lipLib.live(process.env), slots, projectTotal: assets.filter(img.counts).length, projectCap: st.projectCap * img.formatsOf(p.row).length, creditsPerExtra: st.credits, charging: st.charging, formats: img.formatsOf(p.row) });
    }

    if (event.httpMethod !== "POST") return reply(405, { error: "Method not allowed" });
    let b; try { b = JSON.parse(event.body || "{}"); } catch { return reply(400, { error: "Invalid JSON" }); }
    const p = await loadProject(b.projectId, userId);
    if (p.error) return p.error;
    const project = p.row;
    const assets = await loadAssets(project.id, userId);
    await reapStale(assets, userId);

    // "Try lip sync on this image" (Nov 29, 2026, Sam): one short, paid HeyGen clip from this picture and a line of the Reel's narration. Needs the same switches as a real lip-sync Reel.
    if (b.action === "lipsync_test_start" || b.action === "lipsync_test_status") {
      if (!lipLib.live(process.env)) return reply(503, { error: "Lip sync is not switched on yet." });
      const a = assets.find((x) => x.id === b.assetId);
      if (!a) return reply(404, { error: "Image not found" });
      const deps = lipTestDeps(a, project, userId);
      const out = b.action === "lipsync_test_start"
        ? await lipTest.start({ asset: a, assets, scene: ((img.allScenes(project.narrative).find((x) => x.index === a.scene_index) || {}).scene) || {}, custom: b.line, deps })
        : await lipTest.status({ asset: a, testId: String(b.testId || ""), deps });
      return out.error ? reply(out.error.status, { error: out.error.message }) : reply(200, { test: out.test });
    }

    // "Keep this repeat" (Nov 29, 2026): the subscriber meant two neighbouring scenes to show the same image. Saved per pair and per format; it stops
    // counting as soon as either image changes. "unkeep" takes it back.
    if (b.action === "repeat_keep" || b.action === "repeat_unkeep") {
      const a = Number(b.a), bb = Number(b.b);
      if (!Number.isInteger(a) || bb !== a + 1) return reply(400, { error: "Choose two neighbouring scenes." });
      const rs = await repeatState(project, assets, userId);
      const working = project.narrative || {};
      let next;
      if (b.action === "repeat_keep") {
        next = rpt.keep(working.imageRepeatKeep, rs.ids, a, bb, Array.isArray(b.formats) ? b.formats : null);
        if (!next) return reply(409, { error: `Scenes ${a + 1} and ${bb + 1} no longer use the same image.` });
      } else {
        next = rpt.cleanAcks(working.imageRepeatKeep).filter((x) => !(x.a === a && x.b === bb));
      }
      const up = await supabase("PATCH", "agent_marketing_projects", { narrative: { ...working, imageRepeatKeep: next } }, `?id=eq.${project.id}&user_id=eq.${userId}`);
      if (up.status >= 300) return reply(500, { error: "Could not save that choice" });
      project.narrative = { ...working, imageRepeatKeep: next };
      const after = await repeatState(project, assets, userId);
      return reply(200, { ok: true, repeats: after.status.map((x) => ({ a: x.a, b: x.b, formats: x.formats, kept: x.kept, open: x.open, message: rpt.messages([x])[0] })) });
    }

    if (["accept", "reject", "keep", "crop"].includes(b.action)) {
      const a = assets.find((x) => x.id === b.assetId);
      if (!a) return reply(404, { error: "Image not found" });
      if (img.stateOf(a) !== "done") return reply(409, { error: "That image is not ready." });
      if (b.action === "crop") {
        if (typeof b.cropX !== "number" || !isFinite(b.cropX)) return reply(400, { error: "Missing crop position." });
        const cropX = img.clampCrop(b.cropX);
        await supabase("PATCH", "agent_marketing_assets", { generation: { ...(a.generation || {}), cropX } }, `?id=eq.${a.id}&user_id=eq.${userId}`);
        return reply(200, { ok: true, cropX });
      }
      if (b.action === "reject") { await supabase("PATCH", "agent_marketing_assets", { status: "rejected" }, `?id=eq.${a.id}&user_id=eq.${userId}`); return reply(200, { ok: true }); }
      if (b.action === "keep") {
        const ins = await supabase("POST", "agent_marketing_library", { user_id: userId, kind: "generated", asset_key: a.asset_key, content_type: "image/png", label: null, rights: { route: "generated", model: (a.generation || {}).model || null, aiGenerated: true, sourceProject: project.id }, project_id: project.id, generation: { prompt: (a.generation || {}).prompt || null, format: img.fmtOf(a) } });
        return ins && ins.status < 300 ? reply(200, { ok: true }) : reply(500, { error: "Could not save that image" });
      }
      // accept: one approved image per scene + format
      for (const o of assets) {
        if (o.id !== a.id && o.scene_index === a.scene_index && img.fmtOf(o) === img.fmtOf(a) && o.status === "approved") await supabase("PATCH", "agent_marketing_assets", { status: "rejected" }, `?id=eq.${o.id}&user_id=eq.${userId}`);
      }
      // A scene has ONE source: accepting a generated image retires an approved own photo (choosing an own photo in
      // agent-marketing-media likewise retires the generated approvals).
      await supabase("PATCH", "agent_marketing_assets", { status: "rejected" }, `?project_id=eq.${project.id}&user_id=eq.${userId}&scene_index=eq.${a.scene_index}&status=eq.approved&source=neq.gpt_image_2`);
      await supabase("PATCH", "agent_marketing_assets", { status: "approved" }, `?id=eq.${a.id}&user_id=eq.${userId}`);
      if (project.status === "narrative_approved") await supabase("PATCH", "agent_marketing_projects", { status: "images", updated_at: new Date().toISOString() }, `?id=eq.${project.id}&user_id=eq.${userId}`);
      return reply(200, { ok: true });
    }

    if (b.action === "elaborate") {
      if (!SELECTABLE.includes(project.status)) return reply(409, { error: "Approve your script before creating images." });
      if (!process.env.ANTHROPIC_API_KEY) return reply(500, { error: "Image descriptions are not configured." });
      const tgt = img.allScenes(project.narrative).find((x) => x.index === Number(b.sceneIndex));
      if (!tgt) return reply(400, { error: "Unknown scene." });
      try {
        if (b.reviseAssetId) {
          // Revision: the note is an edit of the image already on screen (Oct 28, Sam), so only that change is made and the rest stays.
          const base = reviseBase(assets, b.reviseAssetId, Number(b.sceneIndex), b.format ? String(b.format) : null);
          if (!base) return reply(400, { error: "That image is not available to change. Create a new one instead." });
          const kind = base.generation.kind || b.kind;
          const out = await elab.elaborateRevision({ project, kind, note: b.note, currentPrompt: base.generation.basePrompt || base.generation.scenePrompt, anthropicKey: process.env.ANTHROPIC_API_KEY });
          return reply(200, { description: out.description, removed: out.removed, warnings: out.warnings, kind, revise: base.id });
        }
        const out = await elab.elaborate({ project, scene: tgt.scene, kind: b.kind, note: b.note, fresh: b.fresh === true, format: b.format === img.TALL ? img.TALL : img.WIDE, anthropicKey: process.env.ANTHROPIC_API_KEY });
        return reply(200, { description: out.description, removed: out.removed, warnings: out.warnings, kind: b.kind });
      } catch (e) {
        if (e.code) return reply(e.code === "bad_kind" ? 400 : 422, { error: e.message, code: e.code });
        console.error("agent-marketing-images elaborate error:", e.message);
        return reply(502, { error: "Could not write the description. Please try again." });
      }
    }

    if (b.action !== "generate") return reply(400, { error: "Unknown action" });
    if (!SELECTABLE.includes(project.status)) return reply(409, { error: "Approve your script before creating images." });
    if (!process.env.OPENAI_API_KEY) return reply(500, { error: "Image generation is not configured." });
    // One image per scene per ordered format (Oct 28, 2026): the 9:16 and 16:9 versions are composed, inspected, revised and approved separately.
    const ordered = img.formatsOf(project);
    const format = b.format == null || b.format === "" ? (ordered.includes(img.WIDE) ? img.WIDE : ordered[0]) : String(b.format);
    if (!ordered.includes(format)) return reply(400, { error: "That format is not part of this Reel." });
    const sceneIndex = Number(b.sceneIndex);
    const target = img.allScenes(project.narrative).find((x) => x.index === sceneIndex);
    if (!target) return reply(400, { error: "Unknown scene." });
    if (b.kind != null && !elab.KINDS.includes(b.kind)) return reply(400, { error: "Choose a concept image or an image of you." });
    if ((assets.filter((a) => a.scene_index === sceneIndex && img.fmtOf(a) === format && img.stateOf(a) === "generating")).length) return reply(409, { error: "This image is already being created." });

    const q = img.quote(assets, sceneIndex, format, undefined, ordered.length);
    if (q.capReached) return reply(409, { error: `This project has reached its limit of ${q.projectCap} generated images.`, code: "cap_reached" });

    // Reference: the agent scene uses the agent's own profile photo.
    let referenceKey = null, referenceKeys = null, poseUsed = null, fromApproved = false, wide = null;
    const planned = img.plannedKind(target.scene);
    let kind = b.kind || planned || (target.scene.visualSource === "AGENT_SCENE" ? "agent_scene" : "concept");
    // Revision: edit the image already made for this scene; it is the reference, so no profile photo is looked up.
    const reviseBaseAsset = b.reviseAssetId ? reviseBase(assets, b.reviseAssetId, sceneIndex, format) : null;
    if (b.reviseAssetId && !reviseBaseAsset) return reply(400, { error: "That image is not available to change. Create a new one instead.", code: "revise_unavailable" });
    if (reviseBaseAsset) { kind = reviseBaseAsset.generation.kind || kind; referenceKey = reviseBaseAsset.asset_key; }
    // Vertical recomposition: with both formats ordered, a new 9:16 image is composed from the approved 16:9 image (see buildRecomposePrompt).
    // A revision of an existing 9:16 image edits that image and needs nothing here.
    if (b.recompose === true && format === img.TALL && ordered.includes(img.WIDE) && !reviseBaseAsset) {
      wide = assets.filter((a) => a.scene_index === sceneIndex && img.fmtOf(a) === img.WIDE && a.status === "approved" && img.stateOf(a) === "done" && a.asset_key).pop() || null;
      if (!wide) return reply(409, { error: "Approve the 16:9 image first. The vertical image is composed from it.", code: "wide_needed" });
      kind = wide.generation.kind || kind; fromApproved = true;
    }
    if (kind === "agent_scene" && !reviseBaseAsset) {
      const pr = rowsOf(await supabase("GET", "marketing_profiles", null, `?user_id=eq.${userId}&select=headshot_key,fullbody_key&limit=1`))[0];
      referenceKey = img.pickReferenceKey(pr);
      if (!referenceKey) return reply(409, { error: "Add a headshot or full-body photo to your Marketing Profile first.", code: "profile_photo_needed" });
      // Nov 28, 2026: a supporting shot of the agent in a series Reel uses the approved headshot for likeness and the approved pose for posture, hands and clothing.
      // The subscriber's choice (b.pose: a pose id, or "none") wins over the planner's suggestion. With no approved pose the profile photo is used exactly as before.
      if (poseLib.isEnabledFor(project)) {
        const approved = await poseLib.approvedPoses(userId, supabase);
        const r = poseLib.resolvePose({ suggested: target.scene.pose, override: typeof b.pose === "string" ? b.pose : undefined, approved });
        if (r.pose) { poseUsed = { id: r.pose.id, label: r.pose.label, source: r.source }; referenceKeys = [(pr && pr.headshot_key) || referenceKey, r.pose.key]; }
        else if (r.source === "fallback" || r.source === "subscriber_none") poseUsed = { id: null, source: r.source };
      }
    }
    // What the image should show. The planner's own prompt is used only when it was written for this kind of image;
    // otherwise (another kind, or a scene the planner gave no image prompt) the agent's elaborated description is needed.
    // Whatever text we use is checked again here, so a hand-built request cannot skip the scrub.
    let scenePrompt = wide ? (wide.generation.scenePrompt || null) : planned === kind ? (target.scene.aiGenerationPrompt || null) : null;
    let direction = null;
    const note = elab.cleanNote(b.note);
    if (typeof b.description === "string" && b.description.trim()) {
      const d = elab.cleanDescription(b.description);
      const g = elab.checkText(project, d, true); // a picture description is held to the sale-content rules only, like the Elaborate step (Sam, Oct 28)
      if (!g.ok) return reply(422, { error: gate.explain(g), code: "description_blocked" });
      if (wide) direction = d; else scenePrompt = d;
    }
    if (!scenePrompt && !fromApproved) return reply(400, { error: "Use Elaborate with AI first so we can describe this image.", code: "description_needed" });
    if (q.charged && b.confirmCharge !== true) return reply(402, { error: "This image costs extra.", code: "confirm_charge", credits: q.credits });
    const st = img.settings();
    if (reviseBaseAsset && !(typeof b.description === "string" && b.description.trim())) return reply(400, { error: "Use Elaborate with AI first so we can describe the change.", code: "description_needed" });
    let prompt = reviseBaseAsset ? img.buildRevisionPrompt({ instruction: scenePrompt }) : img.buildFormatPrompt({ kind, scenePrompt, format, framing: target.scene.framing && target.scene.framing[format], people: img.peopleAllowedFor(project), facing: require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template) && img.isEdgeScene(project.narrative, sceneIndex) });
    if (wide) {
      prompt = img.buildRecomposePrompt({ kind, scenePrompt, direction, framing: target.scene.framing && target.scene.framing[format], people: img.peopleAllowedFor(project), facing: require("./lib/agent-marketing-series-lib").isSeriesTemplate(project.template) && img.isEdgeScene(project.narrative, sceneIndex) });
      // Order matters to the image model: the approved wide scene first, then the person, then the pose.
      // Order matters to the image model: the approved wide scene first, then the person. Posture and clothing come from the wide image, so no pose sheet is sent.
      referenceKeys = kind === "agent_scene" ? [wide.asset_key, referenceKeys ? referenceKeys[0] : referenceKey] : null;
      referenceKey = wide.asset_key;
      poseUsed = null;
    }
    if (referenceKeys && poseUsed && poseUsed.id) prompt = poseLib.promptWithPose(prompt, poseUsed);

    // Charge first (only for extras); refunded by the worker or the stale check if the image never arrives.
    let charged = null;
    if (q.charged) {
      let d;
      try { d = await quota.callDebitCredit(userId, q.credits, "agent_marketing_image"); } catch (e) { d = { status: 500, data: {} }; }
      if (d.status === 402) return reply(402, { error: "You don't have enough Images for this.", code: "insufficient_credits", credits: q.credits });
      if (d.status !== 200) return reply(502, { error: "Could not process the charge. Please try again." });
      charged = { credits: q.credits };
    }
    const version = Math.max(0, ...assets.filter((a) => a.scene_index === sceneIndex).map((a) => a.version || 0)) + 1;
    // A new draft replaces any unaccepted earlier draft for this slot.
    for (const o of assets) if (o.scene_index === sceneIndex && img.fmtOf(o) === format && o.status === "proposed") await supabase("PATCH", "agent_marketing_assets", { status: "rejected" }, `?id=eq.${o.id}&user_id=eq.${userId}`);
    const generation = { state: "generating", format, kind, prompt, scenePrompt: scenePrompt || null, note: note || null, elaborated: !!(b.description && String(b.description).trim()), referenceKey, ...(referenceKeys ? { referenceKeys } : {}), ...(poseUsed ? { pose: poseUsed } : {}), revisionOf: reviseBaseAsset ? reviseBaseAsset.id : null, ...(wide ? { recomposedFrom: wide.id } : reviseBaseAsset && reviseBaseAsset.generation.recomposedFrom ? { recomposedFrom: reviseBaseAsset.generation.recomposedFrom } : {}), basePrompt: reviseBaseAsset ? (reviseBaseAsset.generation.basePrompt || reviseBaseAsset.generation.scenePrompt || null) : null, fromApproved, quality: st.quality, size: img.sizeFor(format), charged, startedAt: new Date().toISOString(), attempt: q.used + 1 };
    const ins = await supabase("POST", "agent_marketing_assets", { project_id: project.id, user_id: userId, scene_index: sceneIndex, version, source: "gpt_image_2", ai_generated: true, status: "proposed", asset_key: null, generation, rights: { route: "generated", aiGenerated: true } });
    const row = rowsOf(ins)[0];
    if (!ins || ins.status >= 300 || !row) {
      if (charged) { try { await quota.callDebitCredit(userId, charged.credits, "agent_marketing_image_refund_dispatch_failed", true); } catch (e) { console.error("refund failed:", e.message); } }
      return reply(500, { error: "Could not start the image." });
    }
    // Development deploys (behind team login) cannot call their own functions: the page starts the image job with its own login token.
    if (require("./lib/self-dispatch-lib").pageDispatch(event)) return reply(202, { assetId: row.id, charged: !!charged, credits: charged ? charged.credits : 0, dispatch: true });
    const siteUrl = selfBase(event, process.env.URL || `https://${event.headers && event.headers.host}`);
    try {
      await fetch(`${siteUrl}/.netlify/functions/agent-marketing-image-background`, { method: "POST", redirect: "error", headers: { "Content-Type": "application/json", "x-internal-key": require("./lib/internal-call-lib").internalKey(`${siteUrl}/.netlify/functions/agent-marketing-image-background`) }, body: JSON.stringify({ assetId: row.id, owner: userId }) });
    } catch (e) {
      console.error("agent-marketing image dispatch failed:", e.message);
      await supabase("PATCH", "agent_marketing_assets", { generation: { ...generation, state: "error", error: "Failed to start" }, status: "rejected" }, `?id=eq.${row.id}&user_id=eq.${userId}`);
      if (charged) { try { await quota.callDebitCredit(userId, charged.credits, "agent_marketing_image_refund_dispatch_failed", true); } catch (e2) { console.error("refund failed:", e2.message); } }
      return reply(502, { error: "The image could not be started. Please try again." });
    }
    return reply(202, { assetId: row.id, charged: !!charged, credits: charged ? charged.credits : 0 });
  } catch (e) {
    console.error("agent-marketing-images error:", e.message);
    return reply(500, { error: "Something went wrong. Please try again." });
  }
};

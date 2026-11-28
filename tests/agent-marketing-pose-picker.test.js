// Run with: npm test — the pose picker on the Visuals step reaches image generation (Nov 28, 2026).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const USER = "acc46528-dbf5-40f7-b1ef-781aa4493dd9", PID = "22222222-2222-4222-8222-222222222222";
const stub = (mod, exports) => { const p = require.resolve(mod); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const W = { inserted: null, poseRows: [] };
const room = [{ id: "a1", panel_index: 0, s3_key: "appearance/standing.png" }, { id: "a2", panel_index: 1, s3_key: "appearance/desk.png" }, { id: "a3", panel_index: 3, s3_key: "appearance/listening.png" }];
const project = () => ({ id: PID, status: "narrative_approved", formats: ["9x16"], template: W.template, intake: {}, selected_topic: null, article_evidence_id: null,
  narrative: { scenes: [{ role: "hook", visualSource: "AGENT_PROFILE" }, { role: "example", visualSource: "AGENT_SCENE", aiGenerationPrompt: "A consultation desk in soft daylight, eyes on a blank worksheet, calm mood.", pose: "seated_desk", framing: {} }, { role: "cta", visualSource: "AGENT_PROFILE" }] } });
function sb(method, table, body, qs = "") {
  if (table === "agent_marketing_projects") return Promise.resolve({ status: 200, data: [project()] });
  if (table === "agent_marketing_assets" && method === "GET") return Promise.resolve({ status: 200, data: [] });
  if (table === "agent_marketing_assets" && method === "POST") { W.inserted = body; return Promise.resolve({ status: 201, data: [{ id: "new-asset", ...body }] }); }
  if (table === "marketing_profiles") return Promise.resolve({ status: 200, data: [{ headshot_key: "profile/headshot.png", fullbody_key: null }] });
  if (table === "agent_appearance_assets") return Promise.resolve({ status: 200, data: room });
  return Promise.resolve({ status: 200, data: [] });
}
stub("../netlify/functions/lib/marketing-profile-lib", { supabase: sb, getProfileRow: async () => ({}) });
stub("../netlify/functions/lib/reel-auth-lib", { requireUser: async () => ({ user: { id: USER } }) });
stub("../netlify/functions/lib/reel-quota-lib", { callDebitCredit: async () => ({ status: 200, data: {} }) });
stub("../netlify/functions/lib/agent-marketing-b1-stageb-run-lib", { withPlanEvidence: async (r) => r });
Object.assign(process.env, { AGENT_MARKETING_ENABLED: "true", OPENAI_API_KEY: "x", INTERNAL_API_KEY: "k", URL: "https://example.test", S3_REGION: "us-west-2", S3_BUCKET_NAME: "b", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" });
delete process.env.AGENT_MARKETING_USER_IDS;
global.fetch = async () => ({ ok: true, status: 202 });   // the background image worker (a paid provider) is never reached
const { handler } = require("../netlify/functions/agent-marketing-images");

const gen = (extra, template) => { W.inserted = null; W.template = template || "meet_your_agent"; return handler({ httpMethod: "POST", headers: { host: "example.test" }, body: JSON.stringify({ action: "generate", projectId: PID, sceneIndex: 1, format: "9x16", kind: "agent_scene", confirmCharge: true, ...extra }) }); };

test("the page lists the approved poses on the images step and sends the chosen one (or 'none') with the generate request", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "agent-marketing.html"), "utf8");
  assert.match(html, /im\.poses = r\.json\.approvedPoses/);
  assert.match(html, /data-pose-scene="'/);
  assert.match(html, /<option value="none"/);
  assert.match(html, /if \(kind === "agent_scene" && im\.pose && im\.pose\[sceneIndex\]\) body\.pose = im\.pose\[sceneIndex\]/);
  assert.match(html, /getAttribute\("data-pose-scene"\) != null\) im\.pose\[Number/);
});

test("a pose picked on the page overrides the planner's suggestion and reaches image generation with the headshot", async () => {
  const r = await gen({ pose: "seated_listening" });
  assert.strictEqual(r.statusCode, 202, r.body);
  const g = W.inserted.generation;
  assert.deepStrictEqual(g.referenceKeys, ["profile/headshot.png", "appearance/listening.png"]);
  assert.deepStrictEqual({ id: g.pose.id, source: g.pose.source }, { id: "seated_listening", source: "subscriber" });
  assert.match(g.prompt, /Image 1 is the approved headshot/);
  assert.match(g.prompt, /Seated, listening/);
});

test("with no choice the planner's approved suggestion is used", async () => {
  const r = await gen({});
  assert.strictEqual(r.statusCode, 202, r.body);
  assert.deepStrictEqual(W.inserted.generation.referenceKeys, ["profile/headshot.png", "appearance/desk.png"]);
  assert.strictEqual(W.inserted.generation.pose.source, "planner");
});

test("'No pose' sends the profile photo alone", async () => {
  const r = await gen({ pose: "none" });
  assert.strictEqual(r.statusCode, 202, r.body);
  assert.strictEqual(W.inserted.generation.referenceKeys, undefined);
  assert.strictEqual(W.inserted.generation.referenceKey, "profile/headshot.png");
  assert.strictEqual(W.inserted.generation.pose.source, "subscriber_none");
});

test("a pose the subscriber has not approved falls back to the profile photo, and Local Market Insider ignores poses entirely", async () => {
  const r = await gen({ pose: "standing_folder" });
  assert.strictEqual(r.statusCode, 202, r.body);
  assert.strictEqual(W.inserted.generation.referenceKeys, undefined);
  assert.strictEqual(W.inserted.generation.pose.source, "fallback");
  const l = await gen({ pose: "seated_listening" }, "local_market_insider");
  assert.strictEqual(l.statusCode, 202, l.body);
  assert.strictEqual(W.inserted.generation.referenceKeys, undefined);
  assert.strictEqual(W.inserted.generation.pose, undefined);
});

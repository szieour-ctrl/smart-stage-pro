// validate-hero-shot.js — checks a finished Hero Shot draft against the exact crop it was
// made from. It only reports; it never generates, retries or touches credits.
const https = require("https");
const { verifyJWT } = require("./lib/marketing-profile-lib");

const CHECKS = ["subject_present", "subject_prominent", "architecture_preserved", "no_obvious_defects", "composition_sound"];

function buildRequest(sourceBase64, resultBase64, subject) {
  const image = data => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
  return JSON.stringify({
    model: "claude-sonnet-4-6",
    max_tokens: 400,
    messages: [{ role: "user", content: [
      { type: "text", text: "IMAGE 1 — the exact crop of the source photograph:" }, image(sourceBase64),
      { type: "text", text: "IMAGE 2 — the rendered detail photograph made from that crop:" }, image(resultBase64),
      { type: "text", text:
        `Intended subject: ${subject}\n` +
        "Judge IMAGE 2 against IMAGE 1. Changes to exposure, sharpness and depth of field are expected and fine. Answer each:\n" +
        "subject_present: the intended subject is in IMAGE 2 and not cut off.\n" +
        "subject_prominent: the subject reads clearly as the point of the photo.\n" +
        "architecture_preserved: walls, openings, windows, fixtures, built-ins and furniture match IMAGE 1 — nothing added, removed or moved.\n" +
        "no_obvious_defects: no warped geometry, melted or duplicated objects, or garbled areas.\n" +
        "composition_sound: a professional real estate photographer would accept the framing — the subject is well placed, with sensible surrounding context and no awkward cuts at the edges.\n" +
        'Return ONLY JSON: {"subject_present":bool,"subject_prominent":bool,"architecture_preserved":bool,"no_obvious_defects":bool,"composition_sound":bool,"issues":["short plain sentence for each false check"]}' },
    ] }],
  });
}

// Anything that is not a clear set of four booleans counts as "not checked".
function parseVerdict(text) {
  let v;
  try { v = JSON.parse(String(text).trim().replace(/^```json\s*/i, "").replace(/```\s*$/, "")); }
  catch { return null; }
  if (!v || !CHECKS.every(k => typeof v[k] === "boolean")) return null;
  const failed = CHECKS.filter(k => !v[k]);
  const issues = (Array.isArray(v.issues) ? v.issues : []).filter(i => typeof i === "string").map(i => i.slice(0, 160)).slice(0, 4);
  return { passed: failed.length === 0, failed, issues };
}

// One searchable log line per draft, so weak results can be traced back to detection,
// framing or generation. `adjusted:false` rows are the fully automatic ones.
function qaRecord(verdict, context) {
  const c = context || {};
  const text = v => (typeof v === "string" ? v.slice(0, 60) : null);
  const num = v => (typeof v === "number" && isFinite(v) ? v : null);
  return { rule: text(c.rule), subjectKey: text(c.subjectKey), adjusted: c.adjusted === true,
    frameShare: num(c.frameShare), cropWidth: num(c.cropWidth), inputDim: num(c.inputDim),
    composition: text(c.composition), category: text(c.category), subjectAreaShare: num(c.subjectAreaShare), sourceUsedPct: num(c.sourceUsedPct),
    passed: verdict.passed, failed: verdict.failed, issues: verdict.issues };
}

function callVision(body, apiKey) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "api.anthropic.com", path: "/v1/messages", method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200) reject(new Error(`vision ${res.statusCode}`));
          else resolve(parsed);
        } catch { reject(new Error("vision parse error")); }
      });
    });
    req.setTimeout(25000, () => req.destroy(new Error("vision timeout")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
  const headers = { "Content-Type": "application/json" };
  const reply = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
  try {
    if (!await verifyJWT(event.headers?.authorization || event.headers?.Authorization)) return reply(401, { error: "Please sign in again." });
    const { sourceBase64, resultBase64, subject, context } = JSON.parse(event.body);
    if (!sourceBase64 || !resultBase64) return reply(400, { error: "Missing image" });
    if (!process.env.ANTHROPIC_API_KEY) return reply(500, { error: "Validation is not configured" });
    const result = await callVision(buildRequest(sourceBase64, resultBase64, String(subject || "the main feature").slice(0, 300)), process.env.ANTHROPIC_API_KEY);
    const verdict = parseVerdict(result?.content?.find(b => b.type === "text")?.text);
    if (!verdict) return reply(502, { error: "Validation returned no verdict" });
    const u = result.usage || {};
    console.log(`HERO_QA ${JSON.stringify(qaRecord(verdict, context))} tokens=${u.input_tokens}/${u.output_tokens}`);
    return reply(200, verdict);
  } catch (err) {
    console.error("validate-hero-shot error:", err.message);
    return reply(500, { error: "Validation unavailable" });
  }
};

exports.parseVerdict = parseVerdict;
exports.buildRequest = buildRequest;
exports.qaRecord = qaRecord;

// Phase 0a (Dec 22, 2026): sign-in and ownership are checked before the handler runs. See lib/guard.js.
exports.handler = require("./lib/guard").protect(exports.handler);

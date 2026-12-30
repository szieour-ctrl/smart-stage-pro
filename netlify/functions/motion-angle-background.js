// The GPT Image 2.6 Flare second frame for a two-image AI Motion (demo build, Dec 30, 2026).
// Called only by the Railway renderer (shared secret). The result is written to the public
// smart-stage-finals/motion-angles/ prefix under an unguessable id; the renderer waits for that URL.
const crypto = require("crypto");
const https = require("https");
const sharp = require("sharp");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");

// Sam's prompts. Pan + Zoom is proposed and not yet run by him.
const PROMPTS = {
  orbit_arc:
    "Produce this same image from a camera position 1 foot to the right, turned slightly left toward the center of the room. Keep the room, furniture, finishes and every fixture and object the same as in the reference photo.",
  pan_zoom_reveal:
    "Produce this same image from a camera position 1 foot to the right and 1 foot forward, facing the same direction. Keep the room, furniture, finishes and every fixture and object the same as in the reference photo.",
  rack_focus:
    "Produce this same image from the same camera position with a shallow depth of field: the foreground sharp and the room behind it softly out of focus. Keep the room, furniture, finishes and every fixture and object the same as in the reference photo.",
};
const MODEL = "gpt-image-2.6-flare";
const ID_RE = /^[0-9a-f]{32}$/;

const sameSecret = (a, b) => {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};

const angleKey = (id) => `smart-stage-finals/motion-angles/${id}.png`;

function sizeFor(width, height) {
  if (Math.abs(width - height) < 100) return "1024x1024";
  return width > height ? "1536x1024" : "1024x1536";
}

function editImage(png, prompt, size, apiKey) {
  const boundary = "----SSPAngle" + crypto.randomBytes(8).toString("hex");
  const fields = { model: MODEL, complexity: "high", prompt, n: "1", size, quality: "high" };
  const head = Object.entries(fields)
    .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    .join("");
  const body = Buffer.concat([
    Buffer.from(`${head}--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="room.png"\r\nContent-Type: image/png\r\n\r\n`),
    png,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "api.openai.com",
      path: "/v1/images/edits",
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": `multipart/form-data; boundary=${boundary}`, "Content-Length": body.length },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200 || !parsed.data?.[0]?.b64_json) return reject(new Error(`OpenAI error ${res.statusCode}: ${JSON.stringify(parsed).slice(0, 300)}`));
          resolve(Buffer.from(parsed.data[0].b64_json, "base64"));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.setTimeout(10 * 60 * 1000, () => req.destroy(new Error("image edit timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

exports.handler = async (event) => {
  if (!sameSecret(event.headers?.["x-railway-secret"], process.env.RAILWAY_SECRET)) return { statusCode: 401 };
  try {
    const { id, preset, imageUrl } = JSON.parse(event.body || "{}");
    if (!ID_RE.test(String(id)) || !PROMPTS[preset] || !/^https:\/\//.test(String(imageUrl))) return { statusCode: 400 };
    const source = await fetch(imageUrl);
    if (!source.ok) throw new Error(`source image ${source.status}`);
    const png = await sharp(Buffer.from(await source.arrayBuffer())).rotate().png().toBuffer();
    const { width, height } = await sharp(png).metadata();
    const result = await editImage(png, PROMPTS[preset], sizeFor(width, height), process.env.OPENAI_API_KEY);
    const s3 = new S3Client({
      region: process.env.S3_REGION,
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
    });
    await s3.send(new PutObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: angleKey(id), Body: result, ContentType: "image/png" }));
    console.log(`[motion-angle] ${preset} ${id} stored`);
  } catch (err) {
    console.error(`[motion-angle] failed: ${err.message}`);
  }
  return { statusCode: 200 };
};

exports.PROMPTS = PROMPTS;
exports.sizeFor = sizeFor;
exports.angleKey = angleKey;

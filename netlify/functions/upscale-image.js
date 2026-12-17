// upscale-image.js — Netlify Function
// Upscales approved staged draft using Sharp (no external API)
// Input:  imageBase64, mimeType, scaleFactor (2|4)
// Output: upscaledBase64

const sharp = require("sharp");
const { authUser } = require("./lib/hero-auth");
const { rpc } = require("./lib/hero-orders-db");
const heroStore = require("./lib/hero-store");

// Dec 17, 2026 — Hero Shot finals. When the request names a purchased final ({ heroFinal: { draftId } }) the SERVER decides everything:
// the signed-in user must own a purchase that stands, the source bytes are the draft the server saved (never what the page sends), and the
// result (success or failure) is recorded in the order before the browser is answered. A success that arrives after the purchase was
// already refunded is not accepted and the image is withheld, so a restored credit and a completed final never coexist.
async function reportFinal(userId, draftId, ok, cleanKey) {
  for (let i = 0; i < 3; i++) {
    const r = await rpc("hero_final_report", { p_user: userId, p_draft: draftId, p_ok: ok, p_clean_key: cleanKey || null });
    if (r.ok) return r.data;
    await new Promise(res => setTimeout(res, 300 * (i + 1)));
  }
  return null;
}

// SECONDARY MITIGATION (Sam's 502/OOM report — see the memory=3008
// override in netlify.toml for the primary fix): Sharp/libvips keeps an
// internal operation cache by default (50MB, up to 100 items) meant to
// speed up repeated operations on the SAME image data. In a warm Lambda
// container reused across many DIFFERENT one-off images, that cache adds
// memory overhead with no benefit — real-world reports on how much this
// actually helps are mixed (some teams see it resolve their memory
// creep, others report it alone isn't sufficient), so treat this as a
// safeguard alongside the memory increase, not a substitute for it.
sharp.cache(false);
sharp.concurrency(1);

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Content-Type": "application/json",
  };

  let hero = null; // { userId, draftId } for a Hero Shot final
  try {
    const parsed = JSON.parse(event.body);
    const { scaleFactor } = parsed;
    let imageBase64 = parsed.imageBase64;
    if (parsed.heroFinal && parsed.heroFinal.draftId) {
      const user = await authUser(event);
      if (!user) return { statusCode: 401, headers, body: JSON.stringify({ error: "Unauthorized", code: "UNAUTHORIZED" }) };
      const draftId = String(parsed.heroFinal.draftId);
      const a = await rpc("hero_final_authorize", { p_user: user.id, p_draft: draftId });
      if (!a.ok) return { statusCode: 503, headers, body: JSON.stringify({ error: "Finals are paused for a moment. Please try again.", code: "HERO_AUTH_UNAVAILABLE" }) };
      if (!a.data || !a.data.ok) return { statusCode: 402, headers, body: JSON.stringify({ error: "Buy this final first.", code: "HERO_NOT_PAID" }) };
      if (!a.data.draftKey || !heroStore.ownedBy(user.id, a.data.draftKey)) return { statusCode: 410, headers, body: JSON.stringify({ error: "This draft is no longer stored. Your purchased final stays available.", code: "HERO_DRAFT_UNAVAILABLE" }) };
      hero = { userId: user.id, draftId, repeat: a.data.state === "delivered", cleanKey: a.data.finalCleanKey || heroStore.finalKey(user.id, draftId, true) };
      imageBase64 = (await heroStore.get(a.data.draftKey)).toString("base64");
    }
    if (!imageBase64) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing imageBase64" }) };

    // FIX (this session — real render evidence: an ultra-wide-lens interior
    // photo, 6144x4096 native / ~25MP, at the requested 4x scale computed
    // a 24576x16384 target — over 400 megapixels. Every real failure in
    // Netlify's logs died silently after logging this target and before
    // "Upscale complete," reporting Memory Usage near the function's
    // ceiling each time. A normal (non-ultra-wide) photo at the same 4x
    // request — 2016x1512 → 8064x6048, ~49MP — completed in ~5s using
    // under 550MB. The scale factor alone isn't the problem; it's that
    // multiplying an unusually large SOURCE by that factor has no ceiling
    // at all. No real deliverable (MLS, marketing, even large-format
    // print) needs a >400MP image — this caps the long edge at a still-
    // generous 12,000px and scales the EFFECTIVE factor down to fit that
    // cap, rather than blindly honoring whatever the source size implies.
    const MAX_OUTPUT_LONG_EDGE = 12000;
    const scale = Math.min(Math.max(parseInt(scaleFactor) || 2, 1), 4);
    const imageBuffer = Buffer.from(imageBase64, "base64");

    console.log(`Upscale request: scale=${scale}x requestedFactor=${scaleFactor} inputSize=${Math.round(imageBuffer.length/1024)}KB`);

    // Get original dimensions then upscale
    const metadata = await sharp(imageBuffer).metadata();
    let newWidth  = Math.round(metadata.width  * scale);
    let newHeight = Math.round(metadata.height * scale);
    const longEdge = Math.max(newWidth, newHeight);
    if (longEdge > MAX_OUTPUT_LONG_EDGE) {
      const capRatio = MAX_OUTPUT_LONG_EDGE / longEdge;
      const cappedWidth  = Math.round(newWidth  * capRatio);
      const cappedHeight = Math.round(newHeight * capRatio);
      console.log(`Upscale target ${newWidth}x${newHeight} exceeds the ${MAX_OUTPUT_LONG_EDGE}px long-edge cap (source is unusually large — likely an ultra-wide-lens shot) — capping to ${cappedWidth}x${cappedHeight} instead.`);
      newWidth = cappedWidth;
      newHeight = cappedHeight;
    }
    console.log(`Upscale target: ${metadata.width}x${metadata.height} → ${newWidth}x${newHeight} (${scale}x requested)`);

    // FIX (this session — real render evidence: the dimension cap above
    // fixed the MEMORY problem, but exposed a SECOND, different Lambda
    // ceiling right behind it — the RESPONSE itself. A 12000x8000 JPEG
    // encoded to an 8.2MB base64 string, and Lambda's synchronous
    // function response is capped at the same 6MB regular-function limit
    // that caused Smart Correct's original bug, just on the outbound side
    // this time: "Exceeded maximum allowed payload size (6291556 bytes)."
    // A fixed pixel cap "usually" staying under 6MB isn't a real
    // guarantee — JPEG size depends on image content (a highly detailed
    // photo compresses far larger than a simple one at the same pixel
    // count), so this checks the ACTUAL encoded size and shrinks until it
    // genuinely fits, for any image, rather than hoping a static number
    // is conservative enough. Quality reduction is tried first (cheaper
    // to visual fidelity than losing pixels) before falling back to
    // shrinking dimensions further.
    const MAX_RESPONSE_BYTES = 5.5 * 1024 * 1024; // 5.5MB raw base64 — real margin under Lambda's 6MB ceiling for the JSON-wrapped response as a whole, not just the base64 field alone
    // Every real failure logged this session needed 2-3 quality step-downs
    // before fitting under the response ceiling — each step is a full
    // lanczos3 resize + JPEG encode on a many-megapixel image, genuinely
    // slow, and the cumulative time across 3 passes is what pushed total
    // request time past whatever platform ceiling was killing the client
    // connection (Lambda kept running and completed regardless — see
    // "Upscale complete" appearing in logs for requests the client never
    // saw succeed). Starting lower for large targets trims a wasted first
    // pass rather than always starting optimistic at 92 and stepping down.
    const outputMegapixels = (newWidth * newHeight) / 1_000_000;
    let quality = outputMegapixels > 70 ? 78 : 92;
    console.log(`Upscale starting quality: ${quality} (${Math.round(outputMegapixels)}MP target)`);
    let upscaledBuffer = await sharp(imageBuffer)
      .resize(newWidth, newHeight, { kernel: sharp.kernel.lanczos3 })
      .jpeg({ quality })
      .toBuffer();

    while (upscaledBuffer.length * 1.34 > MAX_RESPONSE_BYTES) { // *1.34 — base64 encoding overhead, applied before actually encoding so this loop works on the cheaper raw buffer size
      if (quality > 60) {
        quality -= 10;
        console.log(`Upscale response would exceed the ${Math.round(MAX_RESPONSE_BYTES/1024/1024)}MB response ceiling at quality ${quality + 10} — retrying at quality ${quality}.`);
        upscaledBuffer = await sharp(imageBuffer)
          .resize(newWidth, newHeight, { kernel: sharp.kernel.lanczos3 })
          .jpeg({ quality })
          .toBuffer();
      } else {
        // Quality floor reached with no relief — the image is too large
        // at these dimensions regardless of compression. Shrink the
        // canvas itself by 15% and reset quality, rather than degrading
        // quality indefinitely into visibly bad territory.
        newWidth = Math.round(newWidth * 0.85);
        newHeight = Math.round(newHeight * 0.85);
        quality = 92;
        console.log(`Upscale response still too large at the quality floor — shrinking target to ${newWidth}x${newHeight} and resetting quality to ${quality}.`);
        upscaledBuffer = await sharp(imageBuffer)
          .resize(newWidth, newHeight, { kernel: sharp.kernel.lanczos3 })
          .jpeg({ quality })
          .toBuffer();
      }
    }

    const upscaledBase64 = upscaledBuffer.toString("base64");
    console.log(`Upscale complete: ${newWidth}x${newHeight} quality=${quality} ${Math.round(upscaledBase64.length/1024)}KB`);

    if (hero) {
      // Delivery means SAVED: the upscaled photograph is written to private storage before success is reported, so a purchase can never be
      // charged and unreachable. If the write fails this throws and the catch below reports failure, which refunds.
      await heroStore.put(hero.cleanKey, upscaledBuffer);
      const rep = await reportFinal(hero.userId, hero.draftId, true, hero.cleanKey);
      if (!rep) { await new Promise(r => setTimeout(r, 0)); return { statusCode: 503, headers, body: JSON.stringify({ error: "We couldn't confirm your final. If you were charged, the credit is restored automatically.", code: "HERO_AUTH_UNAVAILABLE" }) }; }
      if (!rep.accepted) return { statusCode: 409, headers, body: JSON.stringify({ error: "This final was already restored to your credits. Buy it again to continue.", code: "HERO_FINAL_REFUNDED" }) };
    }
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ upscaledBase64, scaleFactor: scale, width: newWidth, height: newHeight }),
    };

  } catch (err) {
    console.error("upscale-image error:", err.message);
    if (hero) {
      const rep = await reportFinal(hero.userId, hero.draftId, false);
      return { statusCode: 500, headers, body: JSON.stringify({ error: err.message, refunded: !!(rep && rep.refunded) }) };
    }
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};

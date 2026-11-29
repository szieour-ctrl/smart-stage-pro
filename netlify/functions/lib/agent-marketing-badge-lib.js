// agent-marketing-badge-lib.js — the picture HeyGen (and the card badge) is given for the opening and closing cards (Nov 29, 2026, Sam).
// The profile headshot is usually a wide photo (3:2). HeyGen was asked for a square clip, so it fitted the whole wide photo inside the square and filled the
// rest: the face came out small inside the badge and the photo's edges showed as straight lines. Now the picture HeyGen receives already has the exact shape of the
// clip it is asked for (square, 4:5 or 16:9), cropped around the person, with no frame around it. It is made once per source picture and stored beside it.
"use strict";
const sharp = require("sharp");

const SIZES = { "1:1": [1024, 1024], "4:5": [1024, 1280], "16:9": [1280, 720] };
const VERSION = "v1";

function derivedKey(key, aspect) {
  const tag = String(aspect).replace(":", "x");
  return String(key).replace(/\.[a-z0-9]+$/i, "") + `_badge_${tag}_${VERSION}.jpg`;
}

/** A flat border or frame baked into a photo is cut off (only when it is a thin edge: a trim that would remove a third of a side is ignored). */
async function trimBorders(buf) {
  const keep = async (b) => {
    const m0 = await sharp(b).metadata();
    try {
      const out = await sharp(b).trim({ threshold: 22 }).toBuffer();
      const m1 = await sharp(out).metadata();
      return m1.width >= m0.width * 0.67 && m1.height >= m0.height * 0.67 ? out : b;
    } catch (e) { return b; }
  };
  let b = await sharp(buf).rotate().toBuffer();
  b = await keep(b);
  b = await sharp(b).rotate(180).toBuffer();
  b = await keep(b);
  return sharp(b).rotate(180).toBuffer();
}

/** buf -> JPEG of exactly the clip's shape, cropped around the person. Transparent areas become a neutral light fill. */
async function makeBadge(buf, aspect) {
  const dims = SIZES[aspect];
  if (!dims) throw new Error(`no badge size for ${aspect}`);
  let src = buf;
  try { src = await trimBorders(buf); } catch (e) { src = buf; }
  return sharp(src).rotate().flatten({ background: "#f1efeb" })
    .resize(dims[0], dims[1], { fit: "cover", position: sharp.strategy.attention })
    .jpeg({ quality: 92 }).toBuffer();
}

/**
 * ensureBadge({ key, aspect, exists(key), get(key), put(key, buf, type) }) -> the stored key of the badge picture.
 * Made once; the next Reel finds it and reuses it. Any failure hands back the original key, so a Reel is never stopped by this.
 */
async function ensureBadge({ key, aspect, exists, get, put }) {
  if (!key || !SIZES[aspect]) return key;
  const out = derivedKey(key, aspect);
  try {
    if (exists && (await exists(out))) return out;
    const buf = await makeBadge(await get(key), aspect);
    await put(out, buf, "image/jpeg");
    return out;
  } catch (e) {
    console.error("[agent-marketing-badge] kept the original picture:", String(e && e.message).slice(0, 160));
    return key;
  }
}

module.exports = { SIZES, derivedKey, trimBorders, makeBadge, ensureBadge };

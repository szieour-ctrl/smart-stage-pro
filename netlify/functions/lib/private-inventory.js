// lib/private-inventory.js — key rules for a subscriber's private photo inventory (GAP-001, rev11, Dec 21, 2026).
// Reuses hero-store's backend, so nothing new is configured and no env var is added.
// Registered objects live under private-inventory/<owner>/ (outside every public bucket-policy prefix) and are content-addressed.
// Browsers NEVER receive a URL for a registered key: uploads go to a one-off key under private-inventory/<owner>/_incoming/<uploadId>/,
// the server verifies size, checksum and file signature, then copies to the registered key. An outstanding upload URL therefore can only
// ever write to an unregistered scratch key.
"use strict";
const store = require("./hero-store");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{64}$/;
const MAX_NATIVE_BYTES = 60 * 1024 * 1024;   // native Camera Ready originals; larger is refused, nothing is stored
const MAX_COPY_BYTES = 12 * 1024 * 1024;     // processing copy / thumbnail
const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };   // the formats the upload picker already accepts (HEIC is converted to JPEG first)

const prefix = (user) => `private-inventory/${String(user).toLowerCase()}/`;
const incomingPrefix = (user, uploadId) => `${prefix(user)}_incoming/${uploadId}/`;
function keys(user, sha, mime) {
  if (!UUID.test(user) || !SHA.test(sha) || !TYPES[mime || "image/jpeg"]) throw new Error("bad key input");
  const p = prefix(user);
  return { native: `${p}${sha}.${TYPES[mime || "image/jpeg"]}`, processing: `${p}${sha}.proc.jpg`, thumb: `${p}${sha}.thumb.jpg` };
}
const ownedBy = (user, key) => typeof key === "string" && UUID.test(user) && key.startsWith(prefix(user)) && !key.includes("..") && !key.includes("/_incoming/");

// File signature check: the bytes must be what the declared type says.
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.slice(0, 4).toString("latin1") === "RIFF" && buf.slice(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

// part: { bytes, sha256 } ; returns { key, url } or null when the part is not being uploaded
async function signedUploads(user, uploadId, spec) {
  const inc = incomingPrefix(user, uploadId), out = {};
  for (const [name, part] of Object.entries(spec)) {
    if (!part) continue;
    const key = `${inc}${name}`;
    out[name] = { key, url: await store.signedPut(key, 900, { contentType: part.type, contentLength: part.bytes, sha256hex: part.sha256 }) };
  }
  return out;
}
async function signAsset(user, a, seconds) {
  const s = async (k) => (k && ownedBy(user, k)) ? store.signedGet(k, seconds || 3600) : null;   // a key is only ever signed for its owner
  const nativeUrl = await s(a.s3_key);
  // No separate working copy / thumbnail means the native file already met the specification: it is used as is.
  return { thumbUrl: (await s(a.thumbnail_key)) || nativeUrl, processingUrl: (await s(a.processing_key)) || nativeUrl, nativeUrl };
}
module.exports = { keys, ownedBy, prefix, incomingPrefix, sniff, signedUploads, signAsset, UUID, SHA, TYPES, MAX_NATIVE_BYTES, MAX_COPY_BYTES };

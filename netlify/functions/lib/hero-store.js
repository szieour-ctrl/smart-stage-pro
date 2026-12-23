// lib/hero-store.js — private storage for Hero Shot drafts, sources and purchased finals (Dec 17, 2026).
// Reuses the account's existing S3 bucket and AWS SDK (the same client settings as upload-staged.js). Objects live under prefixes that the
// bucket policy does NOT make public (public prefixes are smart-stage-finals/, listings/, staging-prospects/, smart-stage-thumbnails/), and
// are only ever handed out as short-lived signed links made for the signed-in owner. Keys always contain the owner's user id.
"use strict";

let backend = null;   // tests replace this with an in-memory store
function setBackend(b) { backend = b; }

function real() {
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectsCommand, HeadObjectCommand, CopyObjectCommand } = require("@aws-sdk/client-s3");
  const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
  const bucket = process.env.S3_BUCKET_NAME;
  if (!bucket || !process.env.S3_REGION) throw new Error("S3 is not configured");
  const conf = { region: process.env.S3_REGION, credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY } };
  const s3 = new S3Client(conf);
  // For upload links whose content is not known yet: by default the SDK would sign the checksum of an EMPTY body into the link.
  const s3Plain = new S3Client({ ...conf, requestChecksumCalculation: "WHEN_REQUIRED" });
  return {
    async put(key, buffer, type) { await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: buffer, ContentType: type || "image/jpeg", ServerSideEncryption: "AES256" })); },
    async exists(key) { try { await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })); return true; } catch { return false; } },
    async get(key) { const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key })); const chunks = []; for await (const c of r.Body) chunks.push(c); return Buffer.concat(chunks); },
    async signedGet(key, seconds, download) { return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key, ...(download ? { ResponseContentDisposition: `attachment; filename="${download}"` } : {}) }), { expiresIn: seconds || 3600 }); },
    // GAP-001 rev11: when a size and/or SHA-256 is given they are SIGNED into the URL, so S3 itself rejects an upload of any other length
    // or content. Without them (legacy callers) the URL is exactly what it was.
    async signedPut(key, seconds, opt) {
      const o = opt || {};
      const cmd = { Bucket: bucket, Key: key, ContentType: o.contentType || "image/jpeg" };
      if (o.contentLength) cmd.ContentLength = o.contentLength;
      if (o.sha256hex) cmd.ChecksumSHA256 = Buffer.from(o.sha256hex, "hex").toString("base64");
      return getSignedUrl(o.unknownContent ? s3Plain : s3, new PutObjectCommand(cmd), { expiresIn: seconds || 900, unhoistableHeaders: new Set(["x-amz-checksum-sha256"]) });
    },
    async head(key) {
      try {
        const r = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key, ChecksumMode: "ENABLED" }));
        return { size: r.ContentLength, sha256hex: r.ChecksumSHA256 ? Buffer.from(r.ChecksumSHA256, "base64").toString("hex") : null, contentType: r.ContentType || null };
      } catch { return null; }
    },
    async getRange(key, start, end) { const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=${start}-${end}` })); const c = []; for await (const x of r.Body) c.push(x); return Buffer.concat(c); },
    async copy(src, dst, contentType) { await s3.send(new CopyObjectCommand({ Bucket: bucket, Key: dst, CopySource: encodeURIComponent(`${bucket}/${src}`), ServerSideEncryption: "AES256", MetadataDirective: "REPLACE", ContentType: contentType || "image/jpeg", CacheControl: "private, max-age=0" })); },
    async del(keys) { if (!keys.length) return; await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.map(Key => ({ Key })), Quiet: true } })); },
  };
}
const be = () => backend || (backend = real());

const uid = (u) => String(u).replace(/[^A-Za-z0-9-]/g, "");
const draftKey = (user, crop, style) => `hero-drafts/${uid(user)}/${uid(crop)}/${style}.jpg`;
const sourceKey = (user, crop) => `hero-drafts/${uid(user)}/${uid(crop)}/source.jpg`;
const finalKey = (user, draft, clean) => `hero-finals/${uid(user)}/${String(draft).replace(/[^A-Za-z0-9:_-]/g, "").replace(":", "-")}${clean ? "-clean" : ""}.jpg`;
// A key may only be signed for its owner.
const ownedBy = (user, key) => typeof key === "string" && (key.startsWith(`hero-drafts/${uid(user)}/`) || key.startsWith(`hero-finals/${uid(user)}/`));

module.exports = { setBackend, exists: (...a) => be().exists(...a), get: (...a) => be().get(...a), put: (...a) => be().put(...a), signedGet: (...a) => be().signedGet(...a), signedPut: (...a) => be().signedPut(...a), head: (...a) => be().head(...a), getRange: (...a) => be().getRange(...a), copy: (...a) => be().copy(...a), del: (...a) => be().del(...a), draftKey, sourceKey, finalKey, ownedBy };

// lib/writer-store.js — writer jobs in Netlify Blobs (no database), and the only addresses the writer will read a photo from.
"use strict";
const https = require("https");
let backend = null;   // tests replace this
function setBackend(b) { backend = b; }

function blobs() {
  const { getStore } = require("@netlify/blobs");
  return getStore({ name: "writer-jobs", siteID: process.env.SZREG_SITE_ID || process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_ACCESS_TOKEN });
}
const get = async (key) => (backend ? backend.get(key) : blobs().get(key, { type: "json" }));
const set = async (key, value) => (backend ? backend.set(key, value) : blobs().setJSON(key, value));

function allowedImage(value) {
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
  const bucket = process.env.S3_BUCKET_NAME || "", host = u.hostname.toLowerCase();
  if (host === "res.cloudinary.com") return true;
  if (!bucket || !host.endsWith(".amazonaws.com")) return false;
  return host.startsWith(bucket.toLowerCase() + ".s3") || (/^s3[.-]/.test(host) && u.pathname.startsWith(`/${bucket}/`));
}

// Redirects are not followed: an allowed address must answer itself.
function download(url) {
  if (backend && backend.download) return backend.download(url);
  return new Promise((resolve, reject) => {
    if (!allowedImage(url)) return reject(new Error("A photo address is not one of this site's."));
    const req = https.get(url, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`A photo could not be read (HTTP ${res.statusCode}). Reload the page and try again.`)); }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });
    req.setTimeout(60000, () => req.destroy(new Error("A photo took too long to load.")));
    req.on("error", reject);
  });
}

module.exports = { setBackend, get, set, allowedImage, download };

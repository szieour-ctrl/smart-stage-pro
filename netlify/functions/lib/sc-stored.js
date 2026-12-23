// lib/sc-stored.js — UX-001 Phase 2: the signed server-to-server messages and storage rules for correcting a STORED photograph.
// Messages are signed with a key derived from RAILWAY_SECRET (no new environment variable). The derived key is never the one the
// older browser upload token is signed with, so a token a browser holds cannot be turned into a server message.
// Railway only ever receives write links to one-off "_incoming" keys; the stored result is copied there by the server after checking it.
"use strict";
const crypto = require("crypto");
const http = require("http"), https = require("https");

const WINDOW_MS = 5 * 60 * 1000;
const derived = (secret) => crypto.createHmac("sha256", String(secret)).update("ssp-sc-stored-v1").digest();
const sha256hex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const sign = (secret, purpose, ts, raw) => crypto.createHmac("sha256", derived(secret)).update(`${purpose}.${ts}.${sha256hex(raw)}`).digest("hex");

function verify(secret, purpose, headers, raw, now = Date.now()) {
  const ts = Number(headers["x-sc-timestamp"]), given = String(headers["x-sc-signature"] || "");
  if (!secret || !Number.isFinite(ts) || Math.abs(now - ts) > WINDOW_MS || !/^[0-9a-f]{64}$/.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(sign(secret, purpose, ts, raw)));
}

// the upload location Railway writes to, for a stored key under .../smart-correct/<runId>/
const incoming = (key) => key.replace(/\/([^/]+)$/, "/_incoming/$1");

function postSigned(url, purpose, body, secret, timeoutMs) {
  return new Promise((resolve) => {
    let u; try { u = new URL(url); } catch { return resolve({ status: 0 }); }
    const raw = JSON.stringify(body), ts = Date.now();
    const lib = u.protocol === "http:" ? http : https;
    const req = lib.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw), "x-sc-timestamp": String(ts), "x-sc-signature": sign(secret, purpose, ts, raw) } }, (res) => {
      res.resume(); res.on("end", () => resolve({ status: res.statusCode }));
    });
    req.on("error", () => resolve({ status: 0 }));
    req.setTimeout(timeoutMs || 10000, () => { req.destroy(); resolve({ status: 0 }); });
    req.write(raw); req.end();
  });
}
module.exports = { WINDOW_MS, sign, verify, incoming, postSigned };

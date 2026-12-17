// lib/hero-orders-db.js — calls the Postgres order functions (supabase/migrations/20261217_hero_orders.sql) through PostgREST rpc.
"use strict";
const https = require("https"), http = require("http");

function rpc(fn, args) {
  return new Promise((resolve) => {
    const base = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!base || !key) return resolve({ ok: false, unavailable: true });
    let url; try { url = new URL(base + "/rest/v1/rpc/" + fn); } catch { return resolve({ ok: false, unavailable: true }); }
    const payload = JSON.stringify(args);
    const lib = url.protocol === "http:" ? http : https;
    const req = lib.request({ hostname: url.hostname, port: url.port || undefined, path: url.pathname, method: "POST",
      headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } }, (res) => {
      let d = ""; res.on("data", c => d += c);
      res.on("end", () => { try { resolve({ ok: res.statusCode < 300, status: res.statusCode, data: JSON.parse(d) }); } catch { resolve({ ok: false, unavailable: true }); } });
    });
    req.on("error", () => resolve({ ok: false, unavailable: true }));
    req.setTimeout(8000, () => { req.destroy(); resolve({ ok: false, unavailable: true }); });
    req.write(payload); req.end();
  });
}
module.exports = { rpc };

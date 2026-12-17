// lib/hero-auth.js — resolves the signed-in user from the request's bearer token (never from the body).
"use strict";
const https = require("https");
function getJson(pathAndQuery, bearer) {
  return new Promise((resolve) => {
    const SUPABASE_URL = process.env.SUPABASE_URL, SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    let url; try { url = new URL(SUPABASE_URL + pathAndQuery); } catch { return resolve({ status: 0, body: null }); }
    const lib = url.protocol === "http:" ? require("http") : https;
    const req = lib.request({ hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, method: "GET",
      headers: { apikey: SERVICE_KEY, Authorization: "Bearer " + (bearer || SERVICE_KEY) } }, (res) => {
      let d = ""; res.on("data", c => d += c);
      res.on("end", () => { try { resolve({ status: res.statusCode, body: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, body: null }); } });
    });
    req.on("error", () => resolve({ status: 0, body: null })); req.end();
  });
}
async function authUser(event) {
  const h = event.headers && (event.headers.authorization || event.headers.Authorization);
  if (!h || !h.startsWith("Bearer ")) return null;
  const r = await getJson("/auth/v1/user", h.split(" ")[1]);
  return r.status === 200 && r.body && r.body.id ? r.body : null;
}
module.exports = { getJson, authUser };

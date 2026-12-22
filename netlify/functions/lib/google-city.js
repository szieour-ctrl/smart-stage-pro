"use strict";
// Confirms a city against Google Places' city list (the same source as the address search), so a
// project can only be created for a real "City, ST". Fails open (ok: null) when Google is
// unreachable or not configured, so an outage never blocks a subscriber.
const https = require("https");

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (e) { reject(e); } });
    }).on("error", reject);
  });
}

const api = {
  fetch: httpsGet,
  // -> { ok: true|false|null, canonical: "Sacramento, CA, USA" | null }
  async confirmCity(city, state) {
    const key = process.env.GOOGLE_MAPS_API_KEY;
    const c = String(city || "").trim();
    if (!key || c.length < 2) return { ok: null, canonical: null };
    try {
      const params = new URLSearchParams({ input: c, key, types: "(cities)", components: "country:us", language: "en" });
      const d = await api.fetch(`https://maps.googleapis.com/maps/api/place/autocomplete/json?${params}`);
      if (d.status !== "OK" && d.status !== "ZERO_RESULTS") return { ok: null, canonical: null };
      const st = /^california$/i.test(state || "") ? "CA" : String(state || "").toUpperCase();
      const hit = (d.predictions || []).find(p => {
        const m = String(p.description || "").match(/^(.+?),\s*([A-Z]{2}),\s*USA$/);
        return m && m[1].toLowerCase() === c.toLowerCase() && (!/^[A-Z]{2}$/.test(st) || m[2] === st);
      });
      return hit ? { ok: true, canonical: hit.description } : { ok: false, canonical: null };
    } catch (e) { return { ok: null, canonical: null }; }
  },
};
module.exports = api;

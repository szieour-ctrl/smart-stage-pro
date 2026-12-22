"use strict";
// Address matching for project lookup/create.
//
// Why this exists: the same property reached project-manage as
//   "2525 Demo St, Sacramento CA, CA"      (typed, state repeated)
//   "2525 Demo St, Sacramento, CA, USA"    (Google Places)
//   "2525 Demo St Sacramento, ca"          ("Use this address", no comma after the street)
// and each one created its own project. Pure functions only; no I/O.

const STREET_SUFFIX = {
  st: "st", street: "st", ave: "ave", av: "ave", avenue: "ave", dr: "dr", drive: "dr",
  ln: "ln", lane: "ln", ct: "ct", court: "ct", rd: "rd", road: "rd", blvd: "blvd", boulevard: "blvd",
  pl: "pl", place: "pl", cir: "cir", circle: "cir", ter: "ter", terr: "ter", terrace: "ter",
  pkwy: "pkwy", parkway: "pkwy", way: "way", loop: "loop", trl: "trl", trail: "trl", hwy: "hwy", highway: "hwy",
};
const UNIT_MARK = new Set(["apt", "apartment", "unit", "ste", "suite", "bldg", "building", "#"]);
const STATE_TAIL = new Set(["ca", "california", "usa", "us"]);

function words(s) {
  return String(s || "").toLowerCase().replace(/#/g, " # ").replace(/[^a-z0-9#\s-]/g, " ")
    .replace(/-/g, " ").split(/\s+/).filter(Boolean);
}

// City text -> comparable city. Drops a trailing state, country and ZIP, so
// "Sacramento CA", "Sacramento, CA" and "Sacramento" are the same city.
function normalizeCity(text) {
  const t = words(text);
  while (t.length) {
    const last = t[t.length - 1];
    if (STATE_TAIL.has(last) || /^\d{5}(\d{4})?$/.test(last)) { t.pop(); continue; }
    if (last === "states" && t[t.length - 2] === "united") { t.length -= 2; continue; }
    break;
  }
  return t.join(" ");
}

function normalizeStreetTokens(t) {
  const out = [];
  for (let i = 0; i < t.length; i++) {
    let w = t[i];
    if (UNIT_MARK.has(w)) { out.push("unit"); continue; }
    if (i >= 2 && STREET_SUFFIX[w]) w = STREET_SUFFIX[w];
    out.push(w);
  }
  // "123 N Main St" and "123 North Main St" are the same street
  if (/^\d+$/.test(out[0] || "") && /^(n|north|s|south|e|east|w|west)$/.test(out[1] || "") && out.length > 3) out.splice(1, 1);
  return out;
}

// -> { num, street, city, unit }   (all lowercase; city may be "")
function parseAddress(address) {
  const raw = String(address || "").replace(/,\s*USA\s*$/i, "").trim();
  const parts = raw.split(",");
  const head = words(parts[0]);
  let streetTok = head;
  let city = parts.length >= 2 ? normalizeCity(parts[1]) : "";
  if (parts.length === 1 || !city) {
    // No comma after the street ("2525 Demo St Sacramento"): split after the first street suffix.
    const idx = head.findIndex((w, i) => i >= 2 && STREET_SUFFIX[w]);
    if (idx >= 0) {
      let end = idx + 1;
      if (UNIT_MARK.has(head[end] || "") && head[end + 1]) end += 2;
      streetTok = head.slice(0, end);
      const rest = normalizeCity(head.slice(end).join(" "));
      if (!city) city = rest || (parts.length >= 3 ? normalizeCity(parts[1]) : "");
    }
  }
  const t = normalizeStreetTokens(streetTok);
  return { num: /^\d+$/.test(t[0] || "") ? t[0] : "", street: t.join(" "), city };
}

// Same street and unit, and cities that do not contradict each other.
// Two known cities that differ (Rocklin vs Roseville) are different properties.
function isSimilar(a, b) {
  const x = typeof a === "string" ? parseAddress(a) : a;
  const y = typeof b === "string" ? parseAddress(b) : b;
  if (!x.num || x.street !== y.street) return false;
  if (x.city && y.city) return x.city === y.city;
  return true;
}

module.exports = { parseAddress, normalizeCity, isSimilar };

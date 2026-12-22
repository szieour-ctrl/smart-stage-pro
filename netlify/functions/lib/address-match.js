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
  const u = t.indexOf("unit");
  const baseTok = u > 0 ? t.slice(0, u) : t;
  const unit = u > 0 ? t.slice(u + 1).join(" ") : "";
  const last = baseTok[baseTok.length - 1];
  const hasSuffix = baseTok.length > 2 && Object.values(STREET_SUFFIX).includes(last);
  return { num: /^\d+$/.test(t[0] || "") ? t[0] : "", street: t.join(" "), city, unit,
    name: (hasSuffix ? baseTok.slice(1, -1) : baseTok.slice(1)).join(" "), suffix: hasSuffix ? last : "" };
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

// Edit distance counting a swapped pair of neighbouring letters as one edit ("Dmeo" ~ "Demo").
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
const close = (a, b) => a.length >= 4 && b.length >= 4 && editDistance(a, b) <= (Math.max(a.length, b.length) < 8 ? 1 : 2);

// 'exact' | 'near' | null. 'near' = same house number, suffix and unit, and a city or street
// name that is a likely misspelling of the other. Callers ask the subscriber before using it.
function compare(a, b) {
  const x = typeof a === "string" ? parseAddress(a) : a;
  const y = typeof b === "string" ? parseAddress(b) : b;
  if (isSimilar(x, y)) return "exact";
  if (!x.num || x.num !== y.num || x.unit !== y.unit || x.suffix !== y.suffix) return null;
  const cityOk = !x.city || !y.city || x.city === y.city;
  // A city typed only in part ("Sacr", "Sac") is the start of the full name.
  const part = (a, b) => a.length >= 3 && b.startsWith(a);
  const cityNear = !!x.city && !!y.city && x.city !== y.city && (close(x.city, y.city) || part(x.city, y.city) || part(y.city, x.city));
  if (x.name === y.name) return cityNear ? "near" : null;
  if (close(x.name, y.name) && (cityOk || cityNear)) return "near";
  return null;
}

// A project needs street number, street, city and state, in Google's order:
// "2525 Demo St, Sacramento, CA" (", USA" optional).
const US_STATE = /^(a[klrz]|c[aot]|d[ce]|fl|ga|hi|i[adln]|k[sy]|la|m[adeinost]|n[cdehjmvy]|o[hkr]|pa|ri|s[cd]|t[nx]|ut|v[at]|w[aivy]|alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming)\b/i;
function isComplete(address) {
  const raw = String(address || "").replace(/,\s*USA\s*$/i, "").trim();
  const parts = raw.split(",").map(x => x.trim());
  if (parts.length < 3 || parts.some((x, i) => i < 3 && !x)) return false;
  const street = words(parts[0]);
  if (!/^\d+[a-z]?$/.test(street[0] || "") || street.length < 2) return false;
  if (!normalizeCity(parts[1]) || !/[a-z]{2}/i.test(parts[1])) return false;
  return US_STATE.test(parts[2]);
}

module.exports = { parseAddress, normalizeCity, isSimilar, compare, editDistance, isComplete };

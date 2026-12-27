// project-manage.js — Netlify Function
// Handles: project lookup, project creation, image attachment — LISTINGS ONLY.
// Routes via ?action= parameter
//
// action=lookup    — check if project exists for address
// action=create    — create new project for address
// action=add-image — attach a staged image to existing project
//
// Supabase integration: createProject writes to listings table,
// addImage writes to staged_images table and debits credits.
// userId is required in body for create and add-image actions.
//
// PIPELINE SEPARATION (Sep 16, 2026): this file used to also handle
// Prospecting via an `isProspecting` flag threaded through nearly every
// function here — lookup/create branching on it, a one-directional
// false->true sync rule, a separate date-prefixed slug format, etc. That
// flag-on-Listings design was the direct cause of a real, live incident:
// searching an address with the Prospecting checkbox unchecked still
// surfaced an existing Prospecting contact for that address, because both
// shared the exact same Blobs key and the exact same `listings` row —
// there was no way for the same address to independently be BOTH a
// permanent Marketing contact and a real Listing under the same account.
// Per Sam: Prospecting exists to convert an AGENT into a subscriber, not
// to convert a PROPERTY into a listing — the two were never the same kind
// of thing and should never have shared a table. Prospecting now lives
// entirely in marketing-manage.js, its own `prospects` table, and its own
// Netlify Blobs store — this file no longer knows Prospecting exists.
// Existing `listings` rows with is_prospecting=true from before this
// migration are left untouched (out of scope, historical data) — nothing
// here reads or writes that column anymore.

const { getStore } = require("@netlify/blobs");
const crypto = require("crypto");
const https  = require("https");
const { lookupPropertyDetails } = require("./lib/rentcast-lib");

// ── SUPABASE HELPER ──────────────────────────────────────────────────────────

function supabase(method, table, body, queryParams = "") {
  return new Promise((resolve, reject) => {
    const url     = new URL(`${process.env.SUPABASE_URL}/rest/v1/${table}${queryParams}`);
    const bodyStr = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: url.hostname,
      path:     url.pathname + url.search,
      method,
      headers: {
        "apikey":        process.env.SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type":  "application/json",
        "Prefer":        "return=representation",
        ...(bodyStr ? { "Content-Length": Buffer.byteLength(bodyStr) } : {})
      }
    }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data || "[]") }); }
        catch { resolve({ status: res.statusCode, data }); }
      });
    });
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// FIX (Sep 16, 2026 — real bug, confirmed live for 11625 Tortuguero Way):
// every place in this file that inserts a `listings` row used to be a
// single, unretried POST wrapped in try/catch that logged and moved on.
// One transient failure meant the row simply never existed — and since
// upload-original.js/upload-staged.js's lookupListingSlug() only ever
// receives a projectId (no address) with nothing to backfill from, that
// single miss cascaded into legacy S3 naming for the whole shot. A one-off
// insert failure is far more likely to be transient (a network blip, a
// brief Supabase hiccup) than a real, retry-proof error, so this retries a
// few times — same spirit as reserveAssetKey's retry loop elsewhere in
// this codebase — before giving up. Returns { listingId, status } on
// success, or { listingId: null, lastError } if every attempt failed;
// never throws, matching how callers already treat this as non-fatal (the
// Netlify Blobs write is the one that must not fail).
async function insertListingWithRetry(payload, label) {
  const MAX_ATTEMPTS = 3;
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await supabase("POST", "listings", payload);
      const listingId = res.data?.[0]?.id || null;
      console.log(
        `${label}: insert attempt ${attempt}/${MAX_ATTEMPTS} — status:`, res.status,
        "listingId:", listingId, "row returned:", JSON.stringify(res.data)
      );
      if (listingId) return { listingId, status: res.status };
      lastError = new Error(`insert returned no listingId (status ${res.status})`);
    } catch (err) {
      lastError = err;
      console.error(`${label}: insert attempt ${attempt}/${MAX_ATTEMPTS} failed:`, err.message);
    }
    if (attempt < MAX_ATTEMPTS) {
      await new Promise(resolve => setTimeout(resolve, attempt * 300));
    }
  }
  console.error(
    `${label}: FAILED after ${MAX_ATTEMPTS} attempts — no listings row exists for project_id ` +
    `${payload.project_id}. Downstream uploads will use legacy naming until this is backfilled. Last error:`,
    lastError.message
  );
  return { listingId: null, lastError };
}

async function getSupabaseUserContext(userId) {
  if (!userId || !process.env.SUPABASE_URL) return null;
  const r = await supabase("GET", "users", null,
    `?id=eq.${userId}&select=id,role,team_id,brokerage_id,subscription_status,created_at,data_expires_at`
  );
  return r.data?.[0] || null;
}

// ── PLAN RULES FOR LISTINGS (Sep 24, 2026) ──────────────────────────────────
// Trial listings: compliance page comes down with the trial's data window
//   (signup + 60 days = 30-day trial + 30 days to export). Stamped on the
//   listing row at insert.
// Listing Package ($59): each purchase is ONE listing slot. A package
//   account may only work on listings that a package has claimed; the first
//   listing it opens or creates while it holds an unclaimed slot claims it
//   (claim_listing_package() in Supabase — atomic, also stamps the 6-month
//   compliance expiry). No free slot → { packageRequired: true } and the app
//   offers another package for that address instead of a project.
// Subscribers: nothing changes (compliance_expires_at stays NULL).

const TRIAL_DATA_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;

function trialComplianceExpiry(userContext) {
  if (userContext?.subscription_status !== "trial") return undefined;
  if (userContext.data_expires_at) return userContext.data_expires_at;
  if (userContext.created_at) return new Date(new Date(userContext.created_at).getTime() + TRIAL_DATA_WINDOW_MS).toISOString();
  return undefined;
}

// Adds compliance_expires_at to a listings insert payload for trial accounts.
function withPlanFields(payload, userContext) {
  const exp = trialComplianceExpiry(userContext);
  return exp ? { ...payload, compliance_expires_at: exp } : payload;
}

async function packageSlotAvailable(userId) {
  const r = await supabase("GET", "listing_packages", null,
    `?user_id=eq.${userId}&listing_id=is.null&access_expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=id&limit=1`
  );
  if (r.status >= 300) throw new Error(`package slot check failed (${r.status})`);
  return Array.isArray(r.data) && r.data.length > 0;
}

// Returns null when the account may use this listing, or the response the
// handler should send instead.
async function enforcePackage(userContext, userId, listingId, extra = {}) {
  if (userContext?.subscription_status !== "package") return null;
  if (!listingId) return { packageRequired: true, reason: "no_listing_row", ...extra };
  const r = await supabase("POST", "rpc/claim_listing_package", { p_user_id: userId, p_listing_id: listingId });
  if (r.status >= 300) throw new Error(`package claim failed (${r.status})`);
  const out = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data : (Array.isArray(r.data) ? r.data[0] : null);
  if (out?.ok) return null;
  return { packageRequired: true, reason: out?.reason || "no_free_package", ...extra };
}

async function getCurrentCreditBalance(userId) {
  if (!userId || !process.env.SUPABASE_URL) return 999; // fallback if Supabase not set up yet
  const r = await supabase("GET", "credit_ledger", null,
    `?user_id=eq.${userId}&select=balance_after&order=created_at.desc&limit=1`
  );
  return r.data?.[0]?.balance_after ?? 0;
}

// ── NETLIFY BLOBS STORE ──────────────────────────────────────────────────────

const addressMatch = require("./lib/address-match");
const googleCity = require("./lib/google-city");

function getProjectStore(env) {
  return getStore({
    name: "smart-stage-projects",
    siteID: env.NETLIFY_SITE_ID,
    token: env.NETLIFY_ACCESS_TOKEN,
  });
}

// ── PROJECT ID HELPERS ───────────────────────────────────────────────────────

function cleanAddress(address) {
  // Strip ", USA" suffix appended by Google Places autocomplete
  return (address || "").replace(/,\s*USA\s*$/i, "").trim();
}

// Oct 21, 2026 — same street in a DIFFERENT city is a different property. addressHash() drops the
// city on purpose (Google formats city/state inconsistently), so "123 Demo St, Rocklin" used to hit
// the saved record for "123 Demo St, Roseville" and open THAT listing (wrong city, old photos, even
// when the old one was archived). City is only used to tell the two apart when a record already
// exists under the street-only key and its city differs; otherwise the key is unchanged, so every
// existing project keeps resolving exactly as before.
function cityOf(address) {
  // Dec 22, 2026: "Sacramento CA", "Sacramento, CA" and "Sacramento" are one city. The old
  // comma-split compared "sacramento ca" with "sacramento" and treated them as two properties,
  // so a repeat search of an address already staged opened an empty second project.
  return addressMatch.parseAddress(address).city;
}
async function addrKeyFor(store, userId, address) {
  const base = "addr_" + (userId || "anon") + "_" + addressHash(address);
  const city = cityOf(address);
  if (!city) return base;
  try {
    const raw = await store.get(base);
    if (!raw) return base;
    const other = cityOf(JSON.parse(raw).address);
    if (other && other !== city) return base + "_" + city.replace(/\s+/g, "-");
  } catch (e) { /* unreadable record: fall back to the street-only key */ }
  return base;
}

// Dec 22, 2026 — safeguard before a new project is made. When no project exists under this exact
// address key, look for the same agent's active project at a similar address (same street and
// unit, city not contradicting: "St" vs "Street", a repeated or missing state, ", USA", no comma
// after the street). Only a candidate whose project record can actually be opened is returned, so
// callers never get redirected to a listing they cannot load. Earliest project wins. When the
// typed address has no city and the agent has the street in more than one city, nothing is
// matched. Returns the candidate's stored address, or null.
async function findSimilarProject(store, userId, address, includeNear) {
  if (!userId || !process.env.SUPABASE_URL) return null;
  const want = addressMatch.parseAddress(address);
  if (!want.num) return null;
  let rows = [];
  try {
    const r = await supabase("GET", "listings", null,
      `?user_id=eq.${encodeURIComponent(userId)}&status=eq.active&address=ilike.${encodeURIComponent(want.num + " ")}*` +
      `&select=id,address,created_at&order=created_at.asc&limit=50`);
    rows = Array.isArray(r.data) ? r.data : [];
  } catch (e) {
    console.error("findSimilarProject: listing query failed (non-fatal):", e.message);
    return null;
  }
  const matches = rows.filter(x => includeNear ? !!addressMatch.compare(want, x.address) : addressMatch.isSimilar(want, x.address));
  if (!matches.length) return null;
  if (!want.city && new Set(matches.map(x => addressMatch.parseAddress(x.address).city).filter(Boolean)).size > 1) return null;
  for (const m of matches.slice(0, 5)) {
    try {
      const key = await addrKeyFor(store, userId, m.address);
      if (await store.get(key)) return m.address;
    } catch (e) { /* unreadable: try the next candidate */ }
  }
  return null;
}

// Dec 22, 2026 — "did you mean" candidates for the subscriber to confirm before a new project is
// created: the account's own projects at a near-miss address (misspelled city or street name) and
// projects of the same team or brokerage at the same or a near address. The search is limited to
// listings owned by this subscriber, their team and their brokerage. Own projects must be
// openable; team projects are listed by address only (each agent keeps their own project).
async function findSuggestions(store, userId, userContext, address) {
  if (!userId || !process.env.SUPABASE_URL) return [];
  const want = addressMatch.parseAddress(address);
  if (!want.num) return [];
  const scope = [`user_id.eq.${userId}`];
  if (userContext?.team_id) scope.push(`team_id.eq.${userContext.team_id}`);
  if (userContext?.brokerage_id) scope.push(`brokerage_id.eq.${userContext.brokerage_id}`);
  let rows = [];
  try {
    const r = await supabase("GET", "listings", null,
      `?or=(${scope.join(",")})&status=eq.active&address=ilike.${encodeURIComponent(want.num + " ")}*` +
      `&select=id,address,user_id,created_at&order=created_at.asc&limit=100`);
    rows = Array.isArray(r.data) ? r.data : [];
  } catch (e) {
    console.error("findSuggestions: listing query failed (non-fatal):", e.message);
    return [];
  }
  const out = [], seen = new Set();
  for (const row of rows) {
    const kind = addressMatch.compare(want, row.address);
    if (!kind) continue;
    const own = row.user_id === userId;
    const k = (own ? "o:" : "t:") + addressMatch.parseAddress(row.address).street + "|" + addressMatch.parseAddress(row.address).city;
    if (seen.has(k)) continue;
    if (own) {
      try { if (!(await store.get(await addrKeyFor(store, userId, row.address)))) continue; } catch (e) { continue; }
    }
    seen.add(k);
    out.push({ address: row.address, own, reason: kind === "exact" ? "same_address" : "similar_spelling" });
    if (out.length >= 5) break;
  }
  return out;
}

// Dec 22, 2026 — the listing row is the source of truth for a project's address and existence.
//  1. A project record with NO listing row (the listing was removed) is stale: if the same agent has
//     a similar active project, that project is the real one, so a lookup never backfills a deleted
//     duplicate back into existence.
//  2. When the listing row spells the same address differently, the record is healed to the listing's
//     spelling (display only; the lookup key is unchanged).
async function reconcileProjectRecord(store, userId, project, depth = 0) {
  if (!process.env.SUPABASE_URL || !project || !project.projectId) return project;
  let row;
  try {
    const r = await supabase("GET", "listings", null, `?project_id=eq.${project.projectId}&select=id,address&limit=1`);
    row = Array.isArray(r.data) ? r.data[0] : null;
  } catch (e) { return project; }
  if (!row) {
    if (depth >= 2) return project;
    const similar = await findSimilarProject(store, userId, project.address, true);
    if (!similar) return project;
    const raw = await store.get(await addrKeyFor(store, userId, similar));
    const other = raw ? JSON.parse(raw) : null;
    if (!other || other.projectId === project.projectId) return project;
    return reconcileProjectRecord(store, userId, other, depth + 1);
  }
  if (row.address && row.address !== project.address && addressMatch.isSimilar(project.address, row.address)) {
    const healed = { ...project, address: row.address };
    try {
      await store.set(await addrKeyFor(store, userId, row.address), JSON.stringify(healed));
      await store.set("pid_" + project.projectId, JSON.stringify(healed));
    } catch (e) { console.error("reconcileProjectRecord: address heal failed (non-fatal):", e.message); }
    return healed;
  }
  return project;
}

// Dec 22, 2026 — search-as-you-type over the subscriber's own projects (and their team's and
// brokerage's) next to Google's predictions. Matches listings whose house number begins with the
// typed number, or whose street name begins with the typed street text.
async function suggestProjects(userId, input) {
  if (!userId || !process.env.SUPABASE_URL) return [];
  const text = String(input || "").trim().toLowerCase();
  const m = text.match(/^(\d+[a-z]?)?\s*([^,]*)/);
  const num = (m && m[1]) || "";
  const frag = ((m && m[2]) || "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!num && frag.length < 2) return [];
  const ctx = await getSupabaseUserContext(userId);
  const scope = [`user_id.eq.${userId}`];
  if (ctx?.team_id) scope.push(`team_id.eq.${ctx.team_id}`);
  if (ctx?.brokerage_id) scope.push(`brokerage_id.eq.${ctx.brokerage_id}`);
  const base = `?or=(${scope.join(",")})&status=eq.active&select=id,address,user_id,created_at&order=created_at.asc&limit=50`;
  const queries = [];
  if (num) queries.push(`${base}&address=ilike.${encodeURIComponent(num)}*`);
  if (frag.length >= 2) queries.push(`${base}&address=ilike.*${encodeURIComponent(" " + frag)}*`);
  const rows = [];
  for (const q of queries) {
    try { const r = await supabase("GET", "listings", null, q); if (Array.isArray(r.data)) rows.push(...r.data); }
    catch (e) { console.error("suggestProjects: query failed (non-fatal):", e.message); }
  }
  const out = [], seen = new Set();
  for (const row of rows) {
    const a = addressMatch.parseAddress(row.address);
    const numHit = !!num && a.num.startsWith(num);
    const nameHit = frag.length >= 2 && (a.name.startsWith(frag.replace(/^\d+[a-z]?\s*/, "")) || (a.street.replace(/^\d+[a-z]?\s*/, "")).startsWith(frag.replace(/^\d+[a-z]?\s*/, "")));
    if (!numHit && !nameHit) continue;
    const own = row.user_id === userId;
    const k = (own ? "o:" : "t:") + a.street + "|" + a.city;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ address: row.address, own, rank: (numHit ? 1 : 0) + (nameHit ? 1 : 0) + (own ? 0.5 : 0) });
  }
  return out.sort((x, y) => y.rank - x.rank).slice(0, 8).map(({ address, own }) => ({ address, own }));
}

function addressHash(address) {
  // FIX (Sep 10, 2026 — real bug: same physical property got 3 separate
  // listing rows in one evening, none of them duplicates of each other by
  // any fault of the user — Google Places returned slightly different
  // formatted text across searches: "...Sacramento, California" vs
  // "...Sacramento, CA", and once dropped the "N" directional prefix
  // entirely ("1619 N Breezy Meadow Dr" vs "1619 Breezy Meadow Dr"). The
  // old normalization only lowercased/collapsed whitespace/stripped
  // punctuation — none of which touches a full-state-name-vs-abbreviation
  // difference or a missing directional token, so each variant hashed to
  // a completely different key, and lookupProject() found nothing every
  // time. See Notion decision doc for the full incident.
  //
  // Two changes, both matching conventions already established elsewhere
  // in this file:
  //   1. Drop city/state/zip entirely before hashing — same "street
  //      address only" convention slugifyAddress() and generateProjectId()
  //      above already use. City/state formatting is exactly what varied
  //      between Google's responses tonight and should never affect
  //      whether this is "the same project" for one agent.
  //   2. Normalize a leading directional token (N/North, S/South, E/East,
  //      W/West) so "1619 N Breezy Meadow Dr" and "1619 North Breezy
  //      Meadow Dr" — or the same address with the directional dropped by
  //      a different autocomplete pass — all hash identically.
  //
  // Does NOT fix every possible Google Places formatting variance (unit
  // numbers, "St" vs "Street", etc.) — this addresses the two specific
  // variations confirmed causing real duplicates. The more complete fix
  // would key off Google's stable place_id instead of formatted address
  // text at all, but that requires the frontend to capture and pass
  // place_id through, which it doesn't currently do — worth a follow-up
  // if this class of bug recurs with a different formatting variant.
  const normalized = (address || "")
    .toLowerCase()
    .replace(/,.*$/, "")
    .replace(/^(\d+)\s+(n|north|s|south|e|east|w|west)\b\.?\s*/, "$1 ")
    .replace(/\s+/g, " ")
    .replace(/[^a-z0-9\s]/g, "")
    .trim();
  return crypto.createHash("md5").update(normalized).digest("hex").slice(0, 16);
}

// NEW (Aug 28, 2026 — readable S3 naming migration): a human-readable slug
// for the listings row, e.g. "2089 Thornecroft Ln, Roseville, CA" ->
// "2089-thornecroft-ln". Distinct from generateProjectId()'s output below
// (that one's a compliance-URL slug with an agent tier + date baked in,
// e.g. szregsolo_2089thornecroftln_082826) — this one is just the address,
// meant to be read directly in the S3 console and in Supabase. Same
// function is duplicated (not imported) in upload-original.js and
// upload-staged.js, matching this codebase's existing per-file style —
// they only ever need to derive one as a fallback if a listing row
// predates this column; the real value is written once, here.
// FIX (Sep 24, 2026 — cross-account isolation): slugs used to be the bare
// street address, so two agents staging the same address got the SAME slug —
// and S3 keys (listings/<slug>/…) plus media_assets rows are keyed by slug
// alone. Their photos landed in one shared folder and both agents' Gallery
// showed both sets (confirmed: 635-equinox-loop, demo@ + johnpklein).
// A slug is now unique per owner: if another account already holds the base
// slug, this listing gets "-2", "-3", …. Same-owner repeats keep reusing
// their own slug, exactly as before.
async function uniqueSlugFor(address, userId) {
  const base = slugifyAddress(address);
  if (!base || !process.env.SUPABASE_URL) return base;
  const r = await supabase("GET", "listings", null,
    `?slug=like.${encodeURIComponent(base)}*&select=slug,user_id`);
  const rows = Array.isArray(r.data) ? r.data : [];
  const takenByOthers = new Set(rows.filter(x => x.user_id !== userId).map(x => x.slug));
  if (!takenByOthers.has(base)) return base;
  const mine = rows.find(x => x.user_id === userId && /-\d+$/.test(x.slug) && x.slug.replace(/-\d+$/, "") === base);
  if (mine) return mine.slug;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!takenByOthers.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

function slugifyAddress(address) {
  return (address || "")
    .toLowerCase()
    .replace(/,.*$/, "")          // drop city/state — street address only
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function getRoleTier(role) {
  // Maps Supabase role to project ID tier label
  if (role === "team_lead" || role === "team_member") return "team";
  if (role === "broker_admin") return "brokerage";
  return "solo";
}

function generateProjectId(address, tier = "solo") {
  // Format: szreg{tier}_{streetaddr}_{MMDDYY}_{rand4}
  // e.g. szregsolo_201benttreect_060126_a3f9
  // rand4 (Aug 28, 2026 fix): two different agents staging the same
  // address on the same day at the same tier used to generate the exact
  // same projectId string — every downstream lookup that resolves a
  // listing by project_id alone (upload-original.js, upload-staged.js,
  // addImage's staged_images write, etc.) would then risk matching the
  // WRONG agent's row via `limit=1`. Appending 4 random base36 chars makes
  // every projectId effectively unique per creation event, independent of
  // address/date/tier collisions, so those downstream project_id-only
  // lookups stay safe without needing to thread userId through all of them.
  //
  // FIX (Sep 16, 2026 — real bug, confirmed against live Supabase
  // timestamps): now.getMonth()/getDate()/getFullYear() read the SERVER's
  // clock, which for Netlify Functions is UTC — not Sam's Pacific
  // timezone. Any project created after 5pm Pacific has already crossed
  // into the next UTC day, so it got tomorrow's date baked into its
  // projectId. Fixed by formatting explicitly in America/Los_Angeles
  // rather than relying on the server's own local clock.
  const now = new Date();
  const pacificParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "2-digit", month: "2-digit", day: "2-digit",
  }).formatToParts(now).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  const mm = pacificParts.month;
  const dd = pacificParts.day;
  const yy = pacificParts.year;
  const addrSlug = (address || "")
    .toLowerCase()
    .replace(/,.*$/, "")
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 20);
  const rand4 = crypto.randomBytes(3).toString("hex").slice(0, 4);
  return `szreg${tier}_${addrSlug}_${mm}${dd}${yy}_${rand4}`;
}

function complianceUrl(projectId, siteUrl) {
  const base = siteUrl || "https://smartstagepro.com";
  return `${base}/compliance/${projectId}`;
}

// ── ACTION: LOOKUP ───────────────────────────────────────────────────────────

async function lookupProject(address, userId, env) {
  address = cleanAddress(address);
  const store = getProjectStore(env);
  // FIX (Aug 28, 2026 — real bug, per Sam's requirement: each agent login
  // owns their own listings, full stop): this key used to be address-only
  // ("addr_" + addressHash), so a second agent looking up an address you'd
  // already staged found YOUR Blobs record and got attached to your
  // projectId/listingId instead of starting their own. Scoping the key by
  // userId means two agents staging the same physical address each get
  // their own project, their own listing row, and — since compliance URLs
  // are derived 1:1 from projectId — their own separate compliance page.
  // "anon" fallback covers the (currently rare/legacy) case of a lookup
  // with no logged-in session; it deliberately does NOT collide with any
  // real userId's keyspace.
  const key = await addrKeyFor(store, userId, address);
  try {
    let raw = await store.get(key);
    if (!raw) {
      const similar = await findSimilarProject(store, userId, address);
      if (similar) raw = await store.get(await addrKeyFor(store, userId, similar));
    }
    if (!raw) return { exists: false };
    const project = await reconcileProjectRecord(store, userId, JSON.parse(raw));
    // NEW: resolve the real Supabase listings.id here too — the lookup path
    // is how a returning session finds an already-created project, and it
    // needs SESSION.listingId exactly as much as a fresh create does (see
    // the matching fix in createProject's existing-project branch above).
    let listingId = null;
    let slug = null;
    if (process.env.SUPABASE_URL) {
      try {
        const listingLookup = await supabase("GET", "listings", null,
          `?project_id=eq.${project.projectId}&select=id,slug&limit=1`
        );
        listingId = listingLookup.data?.[0]?.id || null;
        slug = listingLookup.data?.[0]?.slug || null;

        // Listing predates the slug column — derive one now and best-effort
        // patch it back so future uploads for this listing skip this branch.
        if (listingId && !slug) {
          slug = await uniqueSlugFor(project.address, userId);
          if (slug) {
            // AWAITED (Aug 28, 2026 — fixed a real bug, not a hypothesis):
            // confirmed via live testing that Netlify Functions can tear
            // down before an un-awaited background write completes.
            try {
              await supabase("PATCH", "listings", { slug }, `?project_id=eq.${project.projectId}`);
            } catch (e) {
              console.error("lookupProject: slug backfill patch failed (non-fatal):", e.message);
            }
          }
        }
        // FIX (Sep 8, 2026): if listingId came back null because no
        // Supabase row exists at all for this project_id, nothing above
        // ever creates one — and since this lookup path is what EVERY
        // repeat search after the first hits, a project stuck in this
        // state stays stuck on every single visit, forever, with
        // upload-original.js/upload-staged.js unable to resolve a slug
        // and silently falling back to legacy projectId-based S3 naming.
        if (!listingId) {
          let backfillTier = "solo";
          let backfillUserContext = null;
          if (userId) {
            try {
              backfillUserContext = await getSupabaseUserContext(userId);
              if (backfillUserContext) backfillTier = getRoleTier(backfillUserContext.role);
            } catch (e) {
              console.error("lookupProject: could not resolve user context for backfill (non-fatal):", e.message);
            }
          }
          const backfillSlug = await uniqueSlugFor(project.address, userId);
          const result = await insertListingWithRetry(withPlanFields({
            address: project.address,
            project_id: project.projectId,
            slug: backfillSlug,
            compliance_page_url: project.complianceUrl,
            mls_number: null,
            user_id: userId || null,
            team_id: backfillUserContext?.team_id || null,
            brokerage_id: backfillUserContext?.brokerage_id || null,
            status: "active",
          }, backfillUserContext), "lookupProject (missing-row backfill)");
          listingId = result.listingId;
          if (listingId) slug = backfillSlug;
        }
      } catch (err) {
        console.error("Listing id lookup error (non-fatal):", err.message);
      }
    }
    // Listing Package accounts: this listing must hold (or now claim) a slot.
    // Errors here propagate (fail closed) — see the handler.
    if (userId) {
      const pkgCtx = await getSupabaseUserContext(userId);
      const blocked = await enforcePackage(pkgCtx, userId, listingId, { exists: true, address: project.address });
      if (blocked) return blocked;
    }

    return {
      exists:        true,
      projectId:     project.projectId,
      address:       project.address,
      imageCount:    (project.images || []).length,
      complianceUrl: project.complianceUrl,
      qrCodeTarget:  project.complianceUrl,
      createdAt:     project.createdAt,
      status:        project.status,
      listingId,
      slug,
    };
  } catch (err) {
    if (/^package (claim|slot check) failed/.test(err.message)) throw err; // fail closed
    console.error("lookup error:", err.message);
    return { exists: false };
  }
}

// ── ACTION: CREATE ───────────────────────────────────────────────────────────

async function createProject(address, agentInfo, siteUrl, userId, env, confirmNew) {
  address = cleanAddress(address);
  const store   = getProjectStore(env);
  // Scoped by userId — see matching fix + comment in lookupProject above.
  const addrKey = await addrKeyFor(store, userId, address);

  let tier = "solo";
  let userContext = null;
  if (userId && process.env.SUPABASE_URL) {
    userContext = await getSupabaseUserContext(userId);
    if (userContext) tier = getRoleTier(userContext.role);
  }

  // Race condition guard
  let existing = await store.get(addrKey);
  // Safeguard (Dec 22, 2026): no project under this exact key — look for a similar address
  // before creating one, so "Use this address" with slightly different text reopens the
  // agent's project instead of starting an empty duplicate.
  let matchedSimilar = null;
  if (!existing) {
    const similar = await findSimilarProject(store, userId, address);
    if (similar) {
      existing = await store.get(await addrKeyFor(store, userId, similar));
      if (existing) matchedSimilar = similar;
    }
  }
  if (existing) {
    const proj = await reconcileProjectRecord(store, userId, JSON.parse(existing));
    // NEW: also resolve the real Supabase listings.id here, not just on the
    // fresh-creation path below — a returning session (very common, since
    // most listings get revisited across multiple staging sessions) needs
    // SESSION.listingId just as much as a brand-new one does. video-job.js
    // needs this literal Supabase primary key, NOT proj.projectId (that's a
    // separate text column — see the write below for why these differ).
    let listingId = null;
    let slug = null;
    if (process.env.SUPABASE_URL) {
      try {
        const listingLookup = await supabase("GET", "listings", null,
          `?project_id=eq.${proj.projectId}&select=id,slug&limit=1`
        );
        listingId = listingLookup.data?.[0]?.id || null;
        slug = listingLookup.data?.[0]?.slug || null;

        if (listingId && !slug) {
          slug = await uniqueSlugFor(proj.address, userId);
          if (slug) {
            try {
              await supabase("PATCH", "listings", { slug }, `?project_id=eq.${proj.projectId}`);
            } catch (e) {
              console.error("createProject: slug backfill patch failed (non-fatal):", e.message);
            }
          }
        }
        // FIX (Sep 8, 2026): if listingId came back null because no row
        // exists at all (not "a row with stale data", genuinely no row),
        // create one now rather than perpetuating the gap on every retry.
        if (!listingId) {
          const backfillSlug = await uniqueSlugFor(proj.address, userId);
          const result = await insertListingWithRetry(withPlanFields({
            address: proj.address,
            project_id: proj.projectId,
            slug: backfillSlug,
            compliance_page_url: proj.complianceUrl,
            mls_number: agentInfo?.mlsNumber || null,
            user_id: userId || null,
            team_id: userContext?.team_id || null,
            brokerage_id: userContext?.brokerage_id || null,
            status: "active",
          }, userContext), "createProject (race-guard branch backfill)");
          listingId = result.listingId;
          if (listingId) slug = backfillSlug;
        }
      } catch (err) {
        console.error("Listing id lookup error (non-fatal):", err.message);
      }
    }
    const blockedExisting = await enforcePackage(userContext, userId, listingId, { created: false, address: proj.address });
    if (blockedExisting) return blockedExisting;
    return { created: false, existing: true, projectId: proj.projectId, complianceUrl: proj.complianceUrl, listingId, slug,
      ...(matchedSimilar ? { matchedAddress: proj.address || matchedSimilar } : {}) };
  }

  // Near-miss or teammate address: ask the subscriber before a new project is created.
  if (!confirmNew) {
    const suggestions = await findSuggestions(store, userId, userContext, address);
    if (suggestions.length) return { created: false, similarFound: true, address, suggestions };
  }

  // A project needs a street number, street, city and state, as Google returns them.
  if (!addressMatch.isComplete(address)) {
    return { created: false, incompleteAddress: true, address,
      reason: "Enter a full address: street number and street, city and state." };
  }

  // The city must be a real city Google knows (so "Sacr" cannot become a project).
  {
    const parts = cleanAddress(address).split(",").map(x => x.trim());
    const g = await googleCity.confirmCity(parts[1], parts[2]);
    if (g.ok === false) return { created: false, incompleteAddress: true, address,
      reason: `"${parts[1]}" isn't a city Google recognizes. Choose an address from the list, or enter the full city name.` };
  }

  // Listing Package account with no unclaimed slot: never create a project.
  if (userContext?.subscription_status === "package" && !(await packageSlotAvailable(userId))) {
    return { created: false, packageRequired: true, reason: "no_free_package", address };
  }

  const projectId = generateProjectId(address, tier);
  const cUrl      = complianceUrl(projectId, siteUrl);

  const project = {
    projectId,
    address,
    complianceUrl: cUrl,
    tier,
    userId:         userId     || null,
    // Oct 16, 2026 — Marketing Profile: branding is resolved at render time from
    // the owner's profile (lib/marketing-profile-lib.js). These fields are no
    // longer filled from the global AGENT_* env vars, which put one identity on
    // every account's project record.
    agentName:      agentInfo.agentName      || "",
    agentBrokerage: agentInfo.agentBrokerage || "",
    agentDRE:       agentInfo.agentDRE       || "",
    agentLogoUrl:   agentInfo.agentLogoUrl   || "",
    createdAt: new Date().toISOString(),
    status: "active",
    images: [],
  };

  // Write to Netlify Blobs (existing system — do not change)
  await store.set(addrKey, JSON.stringify(project));
  await store.set("pid_" + projectId, JSON.stringify(project));
  console.log("Project created:", projectId, "tier:", tier, "address:", address);

  // ── Write to Supabase listings table ──────────────────────────────────
  let listingId = null;
  const slug = await uniqueSlugFor(address, userId);
  if (process.env.SUPABASE_URL) {
    // FIX (Sep 16, 2026 — real bug, confirmed live for 11625 Tortuguero
    // Way): this used to be a single, unretried POST — a catch swallowed
    // any failure as "non-fatal" on the theory that the Blobs write
    // already succeeded and this write is best-effort. In practice, a
    // single failed attempt here means NO listings row ever exists for
    // this project — lookupListingSlug() in upload-original.js/
    // upload-staged.js then has nothing to find, so it falls back to the
    // legacy smart-stage-originals/smart-stage-finals/ naming. See
    // insertListingWithRetry() above for why this now retries.
    const result = await insertListingWithRetry(withPlanFields({
      address,
      project_id:          projectId,
      slug,
      compliance_page_url: cUrl,
      mls_number:          agentInfo.mlsNumber || null,
      user_id:             userId,
      team_id:             userContext?.team_id      || null,
      brokerage_id:        userContext?.brokerage_id || null,
      status:              "active",
    }, userContext), "createProject (fresh insert)");
    // NEW: capture the real Supabase id — this is what video-job.js's
    // action=frames/action=create actually need as "listingId". Distinct
    // from projectId (the human-readable compliance slug above) — the two
    // are different columns on this same row.
    listingId = result.listingId;
  }

  // Claim the slot checked above. Losing a race to another tab leaves the
  // listing unclaimed — the app then offers a package for it, same as lookup.
  const blockedNew = await enforcePackage(userContext, userId, listingId, { created: false, address });
  if (blockedNew) return blockedNew;

  // Oct 17, 2026 — Listing Details: fill beds/baths/sqft/year built from
  // RentCast public records for a brand-new Listing only. Runs after the
  // package check so a blocked address costs no RentCast request, and never
  // for Prospecting (that pipeline lives in marketing-manage.js). Best
  // effort: any failure leaves the fields blank for the agent to edit.
  if (listingId) {
    try {
      const details = await lookupPropertyDetails(address);
      if (details) {
        const patch = {};
        for (const [k, v] of Object.entries(details)) if (v != null) patch[k] = v;
        await supabase("PATCH", "listings", patch, `?id=eq.${listingId}`);
      }
    } catch (e) {
      console.error("createProject: RentCast details fill failed (non-fatal):", e.message);
    }
  }

  return { created: true, projectId, complianceUrl: cUrl, listingId, slug };
}

// ── ACTION: ADD IMAGE ─────────────────────────────────────────────────────────

const HERO_DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(standard|editorial_dof|fixture_macro)$/;
// userId has already been matched to the signed-in caller by the guard; the database only updates that user's own final.
async function recordHeroAttached(userId, draftId) {
  if (!userId) return;
  try { await require("./lib/hero-orders-db").rpc("hero_final_compliance", { p_user: userId, p_draft: draftId, p_state: "attached", p_error: null }); }
  catch (e) { console.warn("hero compliance state not recorded:", e.message); }
}

async function addImage(projectId, imageData, userId, ab723Prompt, env) {
  const store  = getProjectStore(env);
  const pidKey = "pid_" + projectId;

  // One compliance entry per purchased Hero Shot final: the entry remembers which final it came from.
  const heroDraftId = imageData.isHeroShot && HERO_DRAFT_ID.test(String(imageData.heroDraftId || "")) ? imageData.heroDraftId : null;

  // Hero Shot lineage comes only from what was stored with the composition. Browser-supplied source values are never used; what is missing stays unresolved.
  let heroContext = null;
  if (imageData.isHeroShot) {
    const lineage = require("./lib/hero-lineage");
    const composition = heroDraftId || imageData.heroRenderJobId;   // a subscriber's purchased final, or an administrator's render job
    if (composition && process.env.SUPABASE_URL) heroContext = await lineage.compositionContext(userId, composition);
    const recorded = heroContext?.lineage ? heroContext : {};
    imageData = { ...imageData,
      originalUrl: await lineage.recordedOriginalUrl(userId, projectId, heroContext),
      sourceAssetId: recorded.originalAssetId || null,
      sourceSha256: recorded.originalSha || null,
      heroParentAssetId: heroContext?.parentAssetId || (recorded.parentIsOriginal && recorded.originalAssetId) || null };
  }

  const imageEntry = {
    imageId:     "img_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 5),
    roomName:    imageData.roomName    || "Room",
    tier:        imageData.tier        || "final",
    mode:        imageData.mode        || null,
    enhanced:    imageData.enhanced === true,
    originalUrl: imageData.originalUrl || null,
    stagedUrl:   imageData.stagedUrl   || null,
    sbsUrl:      imageData.sbsUrl      || null,
    stagedAt:    new Date().toISOString(),
    fileName:    imageData.fileName    || "",
    ...(imageData.heroFraming ? { heroFraming: imageData.heroFraming } : {}),
    ...(heroDraftId ? { heroDraftId } : {}),
    // Hero Shot room and asset type travel with the entry; style and lineage are read from its database row.
    ...(imageData.isHeroShot ? { isHeroShot: true, parentRoomLabel: imageData.parentRoomLabel || null } : {}),
  };

  // FIX (this session — confirmed real data-loss bug, not a hypothesis):
  // this was previously a plain read-modify-write on ONE shared Blobs key
  // with zero concurrency protection:
  //   const raw = await store.get(pidKey); ...push...; await store.set(pidKey, updated);
  // Firing several Generate Final calls in quick succession — exactly what
  // happens staging a batch of rooms — let a second call's GET land before
  // the first call's SET did, so the second call's in-memory array never
  // contained the first room's entry. When it wrote back, it silently
  // overwrote the first room's addition entirely — even though THAT call's
  // own "Image added to project" log line had already reported success.
  // Confirmed against real Netlify logs: multiple clean, sequential-looking
  // successes for Vacant Stage rooms that never actually appeared on the
  // compliance page, while Declutter and Exterior (run one at a time, no
  // batch) were unaffected.
  //
  // Fixed with optimistic concurrency using Blobs' native conditional
  // write support (@netlify/blobs v10.7+, confirmed against the installed
  // package's own type definitions): read the current entry AND its ETag,
  // write ONLY if that ETag still matches (onlyIfMatch) — i.e. nothing else
  // wrote in between. If it doesn't match, `modified` comes back false;
  // re-read the now-newer array and retry the whole append from scratch.
  // Small randomized backoff between attempts so multiple retrying calls
  // don't just re-collide in lockstep.
  const MAX_CAS_ATTEMPTS = 8;
  let project = null;
  let succeeded = false;

  for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt++) {
    const existing = await store.getWithMetadata(pidKey);
    if (!existing) throw new Error("Project not found: " + projectId);

    project = JSON.parse(existing.data);
    project.images = project.images || [];
    // Checked inside the compare-and-swap loop, so two requests arriving together cannot both add it. A hidden entry counts too.
    const registered = heroDraftId && project.images.find((img) => img.heroDraftId === heroDraftId);
    if (registered) {
      const linked = await completeHeroEntry(userId, registered, imageData, heroContext, store, pidKey);
      if (linked) await recordHeroAttached(userId, heroDraftId); else await recordHeroUnlinked(userId, heroDraftId);
      return { added: false, alreadyAttached: true, originalLinked: linked, imageId: registered.imageId, imageCount: project.images.length, complianceWarning: linked ? null : heroNotLinked };
    }
    project.images.push(imageEntry);
    project.updatedAt = new Date().toISOString();

    const updated = JSON.stringify(project);
    const writeResult = await store.set(pidKey, updated, { onlyIfMatch: existing.etag });

    if (writeResult.modified === false) {
      console.warn(`addImage: CAS conflict on ${pidKey} (attempt ${attempt}/${MAX_CAS_ATTEMPTS}) — another write landed first, retrying`);
      await new Promise(r => setTimeout(r, 60 * attempt + Math.floor(Math.random() * 50)));
      continue;
    }

    // Won the write. Mirror to the secondary address-keyed lookup —
    // best-effort, unconditional. compliance-page.js and every other
    // reader use pidKey as the source of truth (confirmed directly in
    // compliance-page.js), so a rare race on addrKey is secondary-index
    // staleness, not data loss, and doesn't need the same CAS treatment.
    // Scoped by userId — must match the key scheme in lookupProject/
    // createProject above, or this secondary index silently falls out of
    // sync with the primary pidKey record.
    const addrKey = await addrKeyFor(store, project.userId, project.address);
    await store.set(addrKey, updated);
    console.log(
      "Image added to project:", projectId, "room:", imageEntry.roomName,
      "total:", project.images.length,
      attempt > 1 ? `(succeeded after ${attempt} CAS attempts)` : ""
    );
    succeeded = true;
    break;
  }

  if (!succeeded) {
    throw new Error(
      `addImage: failed to write after ${MAX_CAS_ATTEMPTS} CAS attempts on ${pidKey} — ` +
      `project is under unusually heavy concurrent write load, or something is retrying without backoff elsewhere`
    );
  }

  // ── Write to Supabase staged_images (compliance record ONLY) ─────────────
  // CHANGE: removed the credit_ledger debit that used to live in this block
  // entirely. This was a real, serious bug: generateFinal() in index.html
  // already debits 1 Image at click time via debit-credit.js — that's the
  // correct, only billing event for a staged image. This second debit
  // (defaulting to 25 Images, completely independent of the first) existed
  // in the code from an earlier, since-abandoned architecture and had been
  // silently failing (blocked by the staged_images_mode_check constraint
  // violation, fixed separately) until that fix accidentally un-silenced
  // it — at which point every single Generate Final started being charged
  // TWICE: 1 Image via debit-credit.js, then 25 more Images moments later
  // via this block. Confirmed directly via credit_ledger query showing
  // paired -1/-25 entries for the same Generate Final action. addImage()
  // now ONLY writes the staged_images compliance record — it must never
  // touch credit_ledger again. If a future session wants to consolidate
  // billing logic, do it by removing the debit-credit.js call, not by
  // re-adding one here.
  // FIX (Sep 2026 — real bug: 11 of 12 rooms on a real listing never
  // reached staged_images, with zero error surfaced anywhere, because
  // this whole block used to just silently no-op whenever userId was
  // falsy — most likely a session-token read race on the frontend
  // finalizing many rooms back-to-back. Blobs still succeeded every
  // time, so attachFinalToProject() reported "✓ Added to compliance
  // project" regardless — a false success. This is now tracked into
  // `complianceWarning` on every failure branch (missing userId,
  // missing listing row, insert returning no row, thrown exception)
  // and returned to the frontend instead of only ever reaching a
  // server log nobody was watching.
  let complianceWarning = null;

  if (!userId) {
    complianceWarning = "No userId available — compliance record was not written to Supabase (image is still saved).";
    console.error("addImage: Supabase write skipped, no userId — projectId:", projectId);
  } else if (process.env.SUPABASE_URL) {
    try {
      // Find listing ID from Supabase — filtered by user_id too, defense in
      // depth against any project_id string collision (see rand4 note on
      // generateProjectId above; this makes collision effectively
      // impossible going forward, but old rows created before this fix
      // won't have the suffix, so keep the extra filter).
      const listingResult = await supabase("GET", "listings", null,
        `?project_id=eq.${projectId}&user_id=eq.${userId}&select=id`
      );
      const listingId = listingResult.data?.[0]?.id;

      if (listingId) {
        // Write staged_images compliance record — no credit_used value is
        // meaningful here anymore since this path never debits; kept at 0
        // rather than removed, since the column itself may still be read
        // elsewhere (e.g. compliance audit reports) and NULL could break
        // a report expecting a number.
        // room_type column added to staged_images July 15, 2026 (confirmed
        // via direct schema inspection) — imageEntry.roomName (set above)
        // already holds the real human-readable room label from Smart
        // Stage PRO's own staging flow; now actually carried into this
        // insert instead of only living in Netlify Blobs.
        const imgResult = await supabase("POST", "staged_images", {
          listing_id:             listingId,
          user_id:                userId,
          mode:                   imageData.mode || imageEntry.tier,
          room_type:              imageEntry.roomName || null,
          ab723_prompt:           ab723Prompt    || imageData.ab723Prompt || "",
          cloudinary_original_url: imageData.originalUrl || null,
          cloudinary_staged_url:   imageData.stagedUrl   || null,
          cloudinary_sbs_url:      imageData.sbsUrl       || null,
          credits_used:            0,
          ab723_disclosed:         false,
          hidden:                  false,
          // FIX (Sep 2026): explicitly false on insert. This row was never
          // setting `hidden` at all, so it fell through to whatever the
          // column default was (NULL) — and getFramesForListing()'s
          // `hidden=eq.false` filter silently excludes NULL, not just
          // true, so every normal final was invisible to PRO Plus Video
          // until manually toggled through hide-image.js once. See
          // hide-image.js's PATCH path for the only other place this
          // column is ever written.
          // NEW (Hero Shot B-Roll tagging) — ground truth captured at
          // Generate Final time in index.html, not reconstructed here.
          // is_hero_shot marks this row as a Cinematic Asset Generator
          // detail crop; parent_room_label is the literal source room name
          // (e.g. "Living Room") — PRO Plus's autoSelect.js uses this to
          // force-merge the hero shot into its parent room's narration
          // group when that parent frame is present in the same video
          // batch, deterministically rather than guessing from Vision.
          is_hero_shot:            !!imageData.isHeroShot,
          parent_room_label:       imageData.parentRoomLabel || null,
        });

        const stagedImageId = imgResult.data?.[0]?.id || null;
        // Finalized style, composition and immediate parent, each verified against this account's own records. Never blocks the save.
        const heroRenderJobId = typeof imageData.heroRenderJobId === "string" && /^[\w-]{8,80}$/.test(imageData.heroRenderJobId) ? imageData.heroRenderJobId : null;
        const heroParent = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(imageData.heroParentAssetId || "") ? imageData.heroParentAssetId : null;
        if (stagedImageId && imageData.isHeroShot && (heroDraftId || heroRenderJobId || heroParent)) {
          try {
            const m = await require("./lib/hero-orders-db").rpc("hero_meta_register", { p_user: userId, p_staged: stagedImageId, p_draft: heroDraftId, p_render_job: heroRenderJobId, p_parent: heroParent });
            if (!m.ok || (m.data && m.data.ok === false)) console.warn("Hero metadata not recorded:", m.status, JSON.stringify(m.data).slice(0, 200));
          } catch (e) { console.warn("Hero metadata not recorded:", e.message); }
        }
        // GAP-001: record which saved Camera Ready photo this Hero Shot came from. By id when the save has finished, otherwise by file hash
        // (kept as 'pending' and completed the moment that photo is registered). The database verifies owner, Hero row and listing. Never blocks the save.
        // UX-001 Phase 2: a staged or enhanced final made from a picked library photo records that photo (verified server-side; only ever fills an empty value).
        if (stagedImageId && !imageData.isHeroShot && imageData.sourceAssetId) {
          try { await supabase("POST", "rpc/staged_register_source", { p_user: userId, p_staged: stagedImageId, p_asset: imageData.sourceAssetId }); }
          catch (e) { console.warn("staged source not recorded:", e.message); }
        }
        if (stagedImageId && imageData.isHeroShot && (imageData.sourceAssetId || imageData.sourceSha256)) {
          try {
            let hr = imageData.sourceAssetId ? await supabase("POST", "rpc/hero_register_source", { p_user: userId, p_staged: stagedImageId, p_asset: imageData.sourceAssetId }) : null;
            if ((!hr || hr.status >= 300 || (hr.data && hr.data.ok === false)) && /^[0-9a-f]{64}$/.test(imageData.sourceSha256 || ""))
              hr = await supabase("POST", "rpc/hero_register_source_hash", { p_user: userId, p_staged: stagedImageId, p_sha: imageData.sourceSha256 });
            if (!hr || hr.status >= 300 || (hr.data && hr.data.ok === false)) console.warn("Hero source not recorded:", hr && hr.status, JSON.stringify(hr && hr.data).slice(0, 200));
            // Cropped straight from a photo that finished saving after the composition was made: the parent is the source the database just verified.
            else if (!heroParent && heroContext?.lineage && heroContext.parentIsOriginal) {
              const row = await supabase("GET", "staged_images", null, `?id=eq.${stagedImageId}&user_id=eq.${encodeURIComponent(userId)}&select=source_asset_id&limit=1`);
              if (row.data?.[0]?.source_asset_id) await require("./lib/hero-orders-db").rpc("hero_meta_register", { p_user: userId, p_staged: stagedImageId, p_draft: null, p_render_job: null, p_parent: row.data[0].source_asset_id });
            }
          } catch (e) { console.warn("Hero source registration failed (non-fatal):", e.message); }
          // GAP-001B: when the source is verified (exact) and no original was captured with the Hero Shot, publish the registry disclosure copy so the
          // Compliance Page shows the original beside it. Refused (no change) for pending/unknown lineage, inactive or frozen listings. Never blocks the save.
          if (!imageEntry.originalUrl) {
            try {
              const dr = await require("./lib/disclosure-original").publishDisclosureOriginal(userId, stagedImageId);
              if (!dr.ok && dr.pending) {   // Hero Shot kept, pending disclosure recorded: tell the subscriber, never silently
                complianceWarning = "Your Hero Shot is saved. Its original-photograph disclosure is pending (" + dr.error + ") and it will not be published on the Compliance Page until it is resolved. No credit was used; retry from your listing's disclosure list.";
                console.warn("Hero disclosure original pending:", dr.error, stagedImageId);
              } else if (!dr.ok && dr.error === "UNAVAILABLE") {
                complianceWarning = "Your Hero Shot is saved, but its original-photograph disclosure could not be recorded right now. Please retry; no credit was used.";
              }
            } catch (e) { complianceWarning = "Your Hero Shot is saved, but its original-photograph disclosure could not be recorded. Please retry; no credit was used."; console.warn("Hero disclosure original failed (non-fatal):", e.message); }
          }
        }
        if (!stagedImageId) {
          complianceWarning = "Compliance record insert returned no row — image is saved but may not appear in PRO Plus Video.";
          console.error(
            "staged_images insert returned no row — status:", imgResult.status,
            "| response:", JSON.stringify(imgResult.data),
            "| projectId:", projectId, "| mode sent:", imageData.mode || imageEntry.tier
          );
        }
      } else {
        complianceWarning = "No matching listing found in Supabase — compliance record was not written (image is still saved).";
        console.error("addImage: no listing found for projectId — Supabase write skipped:", projectId);
      }
    } catch (err) {
      // Blobs write already succeeded — this is real, just not fatal to
      // the image being saved. Still needs to reach the frontend now.
      complianceWarning = "Supabase compliance write failed: " + err.message;
      console.error("Supabase staged_images write error (non-fatal):", err.message);
    }
  }

  // Complete only when the compliance record itself carries the original.
  let originalLinked;
  if (imageData.isHeroShot) {
    originalLinked = await heroOriginalOnRecord(userId, imageEntry.stagedUrl);
    if (!originalLinked && !complianceWarning) complianceWarning = heroNotLinked;
  }
  // Recorded here, so a browser closed at this moment cannot leave the final looking unattached.
  if (heroDraftId) { if (originalLinked) await recordHeroAttached(userId, heroDraftId); else await recordHeroUnlinked(userId, heroDraftId); }

  return {
    added:      true,
    originalLinked,
    imageId:    imageEntry.imageId,
    imageCount: project.images.length,
    complianceWarning,
  };
}

// ── HERO SHOT ORIGINAL ASSOCIATION (forward-looking; Dec 26, 2026) ───────────
// A Hero Shot's compliance registration is complete only when its compliance record carries the original photograph.
const heroNotLinked = "Your Hero Shot is saved, but its original photograph is not linked yet, so its compliance registration is not complete.";

async function heroRow(userId, stagedUrl) {
  if (!process.env.SUPABASE_URL || !stagedUrl) return null;
  try {
    const r = await supabase("GET", "staged_images", null, `?user_id=eq.${encodeURIComponent(userId)}&cloudinary_staged_url=eq.${encodeURIComponent(stagedUrl)}&is_hero_shot=eq.true&select=id,cloudinary_original_url&limit=1`);
    return r.data?.[0] || null;
  } catch (e) { console.warn("hero compliance record not read:", e.message); return null; }
}
// The database row is the compliance record: complete only when that row itself carries the original.
async function heroOriginalOnRecord(userId, stagedUrl) {
  return !!(await heroRow(userId, stagedUrl))?.cloudinary_original_url;
}
async function recordHeroUnlinked(userId, draftId) {
  try { await require("./lib/hero-orders-db").rpc("hero_final_compliance", { p_user: userId, p_draft: draftId, p_state: "failed", p_error: "ORIGINAL_NOT_LINKED" }); }
  catch (e) { console.warn("hero compliance state not recorded:", e.message); }
}
// The same composition's final, reported again. Only a composition that recorded its original can be completed here; older records are not touched.
async function completeHeroEntry(userId, entry, imageData, context, store, pidKey) {
  const row = await heroRow(userId, entry.stagedUrl);
  if (row?.cloudinary_original_url) return true;
  if (!context?.lineage || !row) return false;
  const rpc = require("./lib/hero-orders-db").rpc;
  const asset = context.originalAssetId || null;
  if (asset) await rpc("hero_register_source", { p_user: userId, p_staged: row.id, p_asset: asset });
  else if (context.originalSha) await rpc("hero_register_source_hash", { p_user: userId, p_staged: row.id, p_sha: context.originalSha });
  if (imageData.originalUrl) {
    await supabase("PATCH", "staged_images", { cloudinary_original_url: imageData.originalUrl }, `?id=eq.${row.id}&cloudinary_original_url=is.null`);
    for (let i = 0; i < 6; i++) {
      const cur = await store.getWithMetadata(pidKey); const data = cur && JSON.parse(cur.data);
      const e = data && data.images.find((x) => x.imageId === entry.imageId);
      if (!e || e.originalUrl) break;
      e.originalUrl = imageData.originalUrl;
      if ((await store.set(pidKey, JSON.stringify(data), { onlyIfMatch: cur.etag })).modified !== false) break;
    }
  } else await require("./lib/disclosure-original").publishDisclosureOriginal(userId, row.id);
  return heroOriginalOnRecord(userId, entry.stagedUrl);
}

// ── HANDLER ──────────────────────────────────────────────────────────────────

exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers, body: "" };

  const action = event.queryStringParameters?.action;

  try {
    const body = JSON.parse(event.body || "{}");

    if (action === "lookup") {
      const { address, userId } = body;
      if (!address) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing address" }) };
      const result = await lookupProject(address, userId || null, process.env);
      return { statusCode: 200, headers, body: JSON.stringify(result) };
    }

    if (action === "suggest") {
      const projects = await suggestProjects(body.userId || null, body.input);
      return { statusCode: 200, headers, body: JSON.stringify({ projects }) };
    }

    if (action === "create") {
      const { address, agentInfo, siteUrl, userId } = body;
      if (!address) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing address" }) };
      const result = await createProject(address, agentInfo || {}, siteUrl, userId || null, process.env, !!body.confirmNew);
      return { statusCode: 200, headers, body: JSON.stringify(result) };
    }

    if (action === "add-image") {
      const { projectId, imageData, userId, ab723Prompt } = body;
      if (!projectId) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing projectId" }) };
      const result = await addImage(projectId, imageData || {}, userId || null, ab723Prompt || null, process.env);
      return { statusCode: 200, headers, body: JSON.stringify(result) };
    }

    return { statusCode: 400, headers, body: JSON.stringify({ error: "Unknown action: " + action }) };

  } catch (err) {
    console.error("project-manage error:", err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};

// Phase 0a (Dec 22, 2026): sign-in and ownership are checked before the handler runs. See lib/guard.js.
exports.handler = require("./lib/guard").protect(exports.handler, {
  check: async ({ userId, body, query }) => {
    const g = require("./lib/guard");
    if (["lookup", "suggest", "create"].includes(query.action) && body.userId !== userId) throw g.notYours();
    if (query.action === "add-image" && body.projectId) await g.assertProjectId(userId, body.projectId);
  },
});

// lib/session-drafts-lib.js — UX-001 Phase 3: key rules and database calls for unfinished drafts.
"use strict";
const store = require("./hero-store");
const { supabase } = require("./marketing-profile-lib");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{64}$/;
let db = null; // tests replace this
const setRpc = (f) => { db = f; };
async function rpc(name, args) {
  if (db) return db(name, args);
  const r = await supabase("POST", `rpc/${name}`, args);
  if (r.status >= 300) { const e = new Error(`${name} failed (${r.status})`); e.missing = r.status === 404; throw e; }
  return r.data;
}
async function row(user, listing) {
  if (db) return db("ux_draft_row", { p_user: user, p_listing: listing });
  const r = await supabase("GET", "ux_session_drafts", null, `?user_id=eq.${encodeURIComponent(user)}&listing_id=eq.${encodeURIComponent(listing)}&select=state,files,version,updated_at,expires_at&limit=1`);
  if (r.status >= 300) { const e = new Error(`draft read failed (${r.status})`); e.missing = r.status === 404; throw e; }
  return (Array.isArray(r.data) && r.data[0]) || null;
}
// Drafts sit inside the owner's private inventory area, in their own folder, so expiry can never reach a photo or a final.
function key(user, listing, sha) {
  if (!UUID.test(user) || !UUID.test(listing) || !SHA.test(sha)) throw new Error("bad key input");
  return `private-inventory/${user.toLowerCase()}/_session/${listing.toLowerCase()}/${sha}`;
}
const removeFiles = async (user, listing, shas) => {
  const keys = (shas || []).filter((s) => SHA.test(s)).map((s) => key(user, listing, s));
  for (let i = 0; i < keys.length; i += 500) await store.del(keys.slice(i, i + 500));
};
module.exports = { UUID, SHA, rpc, row, key, removeFiles, setRpc, store };

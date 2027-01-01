// lib/demo-account.js — the one place that answers "is this the demo account?". Read from Supabase Auth, never from the request.
"use strict";
const { getJson } = require("./hero-auth");

const DEMO_EMAIL = "demo@smartstagepro.com";
// Anything unreadable is not the demo account.
async function isDemoAccount(userId) {
  try {
    const r = await getJson(`/auth/v1/admin/users/${encodeURIComponent(userId)}`);
    const u = r.status === 200 && r.body;
    return !!(u && u.email === DEMO_EMAIL && u.app_metadata && u.app_metadata.ux001 === true);
  } catch (err) { console.error("demo account check failed:", err.message); }
  return false;
}

module.exports = { DEMO_EMAIL, isDemoAccount };

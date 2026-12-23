// lib/internal-call-lib.js — the one place that hands out the internal server key (Phase 0a v3, Dec 22, 2026).
// The key is returned only for a destination the server itself approves: the production hosts, the hosts Netlify and this site's
// own settings name (URL, SITE_URL, DEPLOY_URL, DEPLOY_PRIME_URL), this site's own preview and branch deploys, and localhost
// under netlify dev. Anywhere else gets no key, so the receiving function refuses the call.
"use strict";
const { PRODUCTION_HOSTS } = require("./public-config-lib");

const OWN_DEPLOY = /^[a-z0-9][a-z0-9-]*--smart-stage-pro\.netlify\.app$/;
const hostOf = (value) => { try { return new URL(value).hostname.toLowerCase(); } catch { return null; } };

function isApprovedDestination(target, env = process.env) {
  let u;
  try { u = new URL(target); } catch { return false; }
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") return String(env.NETLIFY_DEV) === "true";
  if (u.protocol !== "https:" || u.port) return false;
  if (PRODUCTION_HOSTS.includes(host) || OWN_DEPLOY.test(host)) return true;
  return [env.URL, env.SITE_URL, env.DEPLOY_URL, env.DEPLOY_PRIME_URL].some((v) => v && hostOf(v) === host);
}

function internalKey(target, env = process.env) {
  if (isApprovedDestination(target, env)) return env.INTERNAL_API_KEY || "";
  console.error("internal key withheld: destination not approved:", hostOf(target) || "unreadable");
  return "";
}

module.exports = { internalKey, isApprovedDestination };

// admin-check.js — who is calling, and are they a platform admin?
// Same login check and PLATFORM_ADMIN_USER_IDS list that stage-openai.js uses. Added Dec 15, 2026 so
// admin-only comparison switches (detector pixel boxes) can be gated without a new environment variable.
const https = require("https");

function verifyJWT(authHeader) {
  return new Promise((resolve) => {
    const SUPABASE_URL = process.env.SUPABASE_URL, SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!SUPABASE_URL || !SERVICE_KEY) { resolve(null); return; }
    if (!authHeader || !authHeader.startsWith("Bearer ")) { resolve(null); return; }
    const jwt = authHeader.split(" ")[1];
    const url = new URL(`${SUPABASE_URL}/auth/v1/user`);
    const req = https.request({ hostname: url.hostname, path: url.pathname, method: "GET",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${jwt}` } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => { try { const p = JSON.parse(data); resolve(res.statusCode === 200 && p.id ? p : null); } catch { resolve(null); } });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(5000, () => { req.destroy(); resolve(null); });
    req.end();
  });
}

const isPlatformAdmin = (userId) => !!userId && (process.env.PLATFORM_ADMIN_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean).includes(userId);

async function callerIsAdmin(event) {
  const user = await verifyJWT(event.headers?.authorization || event.headers?.Authorization);
  return !!user && isPlatformAdmin(user.id);
}

module.exports = { verifyJWT, isPlatformAdmin, callerIsAdmin };

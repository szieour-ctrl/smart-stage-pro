// Release switches (Dec 30, 2026, Sam): each new engine is built for the demo account first and released to every subscriber by
// setting its row in public.release_switches to 'live'. No deploy and no environment variable is needed to flip one.
// Anything unreadable (no table, no row, a failed request) means "not released", so subscribers keep what they have.
const { getJson } = require("./hero-auth");

const FEATURES = ["ai_motion_3s", "script_writer"];

async function isReleased(feature) {
  if (!FEATURES.includes(feature)) return false;
  try {
    const r = await getJson(`/rest/v1/release_switches?feature=eq.${encodeURIComponent(feature)}&select=state`);
    return r.status === 200 && Array.isArray(r.body) && !!r.body[0] && r.body[0].state === "live";
  } catch (err) { console.error("release switch read failed:", err.message); return false; }
}

module.exports = { FEATURES, isReleased };

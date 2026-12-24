// session-draft-cleanup.js — scheduled: deletes drafts past their seven days, and only their own files.
"use strict";
const d = require("./lib/session-drafts-lib");

async function cleanup() {
  let removed = 0;
  for (let round = 0; round < 5; round++) {
    const gone = await d.rpc("ux_draft_claim_expired", { p_limit: 20 });
    if (!gone.length) break;
    for (const g of gone) { await d.removeFiles(g.user_id, g.listing_id, g.files).catch((e) => console.warn("draft cleanup: files not removed:", e.message)); removed++; }
  }
  return removed;
}
exports.cleanup = cleanup;
exports.handler = async () => {
  try { return { statusCode: 200, body: JSON.stringify({ removed: await cleanup() }) }; }
  catch (e) { console.warn("draft cleanup:", e.message); return { statusCode: 200, body: JSON.stringify({ removed: 0 }) }; }
};

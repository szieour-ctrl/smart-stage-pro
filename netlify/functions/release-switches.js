// Which releasable features are on for everyone, so the page can match what the server will do. Signed-in users only.
const { requireUser } = require("./lib/reel-auth-lib");
const { FEATURES, isReleased } = require("./lib/release-switch");

const reply = (statusCode, body) => ({ statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") return reply(405, { error: "Method not allowed" });
  const auth = await requireUser(event);
  if (auth.error) return reply(auth.error.status, auth.error.body);
  const released = {};
  for (const f of FEATURES) released[f] = await isReleased(f);
  return reply(200, { released });
};

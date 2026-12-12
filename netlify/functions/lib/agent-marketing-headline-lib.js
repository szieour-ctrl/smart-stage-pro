// The Reel's opening headline, written when the script is written (Sam, Dec 12, 2026): from the whole article and the chosen angle.
// The subscriber sees it with the script and can change it. The source line keeps the article's own title.
"use strict";

const MAX = 70;
const SYSTEM = `Write the opening headline for a short real estate video, from the article, the angle and the script you are given.
1. Say only what the article supports. Be exact about who qualifies and what is required; never add a requirement or a promise the article does not state.
2. Lead with what the reader stands to gain or lose.
3. Use everyday words ("low property tax", not "property-tax base").
4. At most ${MAX} characters.
An example of the style: 55 or Older? Your Low Property Tax Can Move With You
Reply with the headline only.`;

const clean = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().replace(/^["“]+|["”]+$/g, "");

/** → the headline, or "" when it cannot be written (the card then takes its words from the script, as before). */
async function writeHeadline({ article, angle, script, anthropicKey, callFn }) {
  try {
    const call = callFn || require("./agent-marketing-plan-lib").callClaudeText;
    const user = JSON.stringify({ article: String(article || ""), angle: String(angle || ""), script: String(script || "") });
    const out = clean(await call(SYSTEM, user, anthropicKey, null, { maxTokens: 100, timeoutMs: 20000 }));
    return out.length <= MAX ? out : "";
  } catch (e) { console.error("headline writer failed:", e.message); return ""; }
}

module.exports = { MAX, SYSTEM, clean, writeHeadline };

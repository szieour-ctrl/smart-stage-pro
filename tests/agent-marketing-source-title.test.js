const test = require("node:test");
const assert = require("node:assert");
const s = require("../netlify/functions/lib/agent-marketing-sources-lib");
const h = require("../netlify/functions/lib/agent-marketing-headline-lib");

const LONG = "Will Proposition 19 Help You Transfer Your Property-Tax Base When You Move From Roseville to an Active-Adult Community?";

test("the source line keeps the article's own title, shortened to the on-screen limit", () => {
  const line = s.sourceLine([{ title: LONG, url: "https://szrealestategroup.com/journal/prop-19", published: "2026-12-07" }], "");
  assert.ok(line.startsWith("Source: Will Proposition 19") && line.length <= s.MAX_LINE, line);
});

test("the headline is written from the article and script; a long or failed reply leaves it empty", async () => {
  const good = "55 or Older? Your Low Property Tax Can Move With You";
  let seen;
  assert.strictEqual(await h.writeHeadline({ article: "ARTICLE", angle: "ANGLE", script: "SCRIPT", anthropicKey: "k", callFn: async (sys, user) => { seen = user; return `"${good}"`; } }), good);
  assert.ok(/ARTICLE/.test(seen) && /ANGLE/.test(seen) && /SCRIPT/.test(seen));
  assert.strictEqual(await h.writeHeadline({ callFn: async () => LONG }), "");
  assert.strictEqual(await h.writeHeadline({ callFn: async () => { throw new Error("down"); } }), "");
});

test("the ZIP is required for every Market Update type", () => {
  const rl = require("../netlify/functions/lib/agent-marketing-research-lib");
  const zipError = (marketUpdateMode) => rl.validateResearchRequest({ mode: "market_update", audience: "sellers", geography: { type: "city", name: "Roseville" }, marketUpdateMode }).errors.some((e) => e.field === "geography.zip");
  assert.ok(zipError("article_report") && zipError("trend_report") && zipError("article_editorial"));
});

const test = require("node:test");
const assert = require("node:assert");
const s = require("../netlify/functions/lib/agent-marketing-sources-lib");

const LONG = "Will Proposition 19 Help You Transfer Your Property-Tax Base When You Move From Roseville to an Active-Adult Community?";

test("a long article title is shortened for the screen, a short one is kept", () => {
  assert.ok(s.shortTitle(LONG).length <= s.TITLE_MAX);
  assert.strictEqual(s.shortTitle("Roseville's Prop 19 Catch"), "Roseville's Prop 19 Catch");
  assert.strictEqual(s.shortTitle("What the Parkwood Deal Means for Lincoln Sellers: What Is Still Unknown About 122 Homes"), "What the Parkwood Deal Means for Lincoln Sellers");
});

test("the source line of a long title fits the on-screen limit", () => {
  const line = s.sourceLine([{ title: LONG, url: "https://szrealestategroup.com/journal/prop-19", published: "2026-12-07" }], "");
  assert.ok(line && line.length <= s.MAX_LINE, line);
});

test("a long title is rewritten as a complete short one, and cut only if the writer fails or runs long", async () => {
  const good = "Prop 19: Moving From Roseville to a 55+ Community";
  assert.strictEqual(await s.writeShortTitle(LONG, { callFn: async () => `"${good}"`, anthropicKey: "k" }), good);
  assert.strictEqual(await s.writeShortTitle(LONG, { callFn: async () => LONG, anthropicKey: "k" }), s.shortTitle(LONG));
  assert.strictEqual(await s.writeShortTitle(LONG, { callFn: async () => { throw new Error("down"); }, anthropicKey: "k" }), s.shortTitle(LONG));
  assert.strictEqual(await s.writeShortTitle("Short title", { callFn: async () => { throw new Error("not called"); } }), "Short title");
});

test("the ZIP is required for the report types, not for the Editorial Perspective type", () => {
  const rl = require("../netlify/functions/lib/agent-marketing-research-lib");
  const zipError = (marketUpdateMode) => rl.validateResearchRequest({ mode: "market_update", audience: "sellers", geography: { type: "city", name: "Roseville" }, marketUpdateMode }).errors.some((e) => e.field === "geography.zip");
  assert.ok(zipError("article_report") && zipError("trend_report"));
  assert.ok(!zipError("article_editorial"));
});

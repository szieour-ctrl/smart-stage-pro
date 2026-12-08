"use strict";
const test = require("node:test"), assert = require("node:assert");
const d = require("../netlify/functions/lib/agent-marketing-director-lib");
const topic = { candidate: {}, question: "Will your household meet the age and occupancy rules?" };
const narrative = { scenes: [{ role: "hook", narrationExcerpt: "Check the rules first." }, { role: "cta", narrationExcerpt: "Call me." }] };
test("article reels about something other than market activity open as a brief; the subscriber's words win", () => {
  const brief = d.articleOpeningKind(topic, { audience: "buyers" });
  assert.strictEqual(brief.kind, "Buyer Brief");
  assert.strictEqual(d.articleOpeningKind({ candidate: {}, question: "What do falling home prices mean?" }, {}), null);
  assert.strictEqual(d.articleOpeningKind({ ...topic, reportFirst: true }, {}), null);
  const o = d.plan(narrative, { market: "Roseville, CA" }, [], { articleOpening: brief, opening: { place: "Sun City Roseville", headline: "Will your household qualify?" } }).scenes[0].data;
  assert.deepStrictEqual([o.market, o.kind, o.headline], ["Sun City Roseville", "Buyer Brief", "Will your household qualify?"]);
});

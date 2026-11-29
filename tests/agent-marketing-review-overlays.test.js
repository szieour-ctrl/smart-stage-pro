// Run with: npm test — Agent Review Highlights text overlays (Sam, Nov 28, 2026): written once from the client's review when the script is approved,
// shown on the storyboard, and rendered exactly as saved.
const test = require("node:test");
const assert = require("node:assert");
const ov = require("../netlify/functions/lib/agent-marketing-review-overlays-lib");
const runLib = require("../netlify/functions/lib/agent-marketing-plan-run-lib");
const planLib = require("../netlify/functions/lib/agent-marketing-plan-lib");
const am = require("../netlify/functions/lib/agent-marketing-lib");

const REVIEW = "Sam helped me immensely when buying my first home. He has a great deal of experience, and did everything he could to make sure I could find a great house in my price range. He also had awesome advice and made sure the paperwork process was straightforward. He negotiated to get me an awesome deal, and went above and beyond to be super responsive throughout the process.";
const GOOD = { value_provided: ["Home within budget", "Clear advice", "Simple paperwork", "Negotiation", "Fast replies"], unspoken_need: { primary: "Not being alone", secondary: "Control" }, really_saying: "I was afraid to get this wrong.",
  hook: "Buying your first home? Don't do it alone.", value_overlays: ["A great home, inside your budget", "Every step explained. No surprises.", "Negotiated hard. Answered fast.", "extra one"], emotional: "From \"what if I get this wrong?\" to total confidence", takeaway: "Expert guidance, a better deal, someone in your corner." };

test("validate: the hook, the value overlays (8 words), the closing overlays; quotation marks are removed; extras are dropped", () => {
  const v = ov.validate(GOOD, 3);
  assert.strictEqual(v.value.length, 3);
  assert.ok(!/["“]/.test(v.emotional));
  assert.throws(() => ov.validate({ ...GOOD, value_overlays: ["one two three four five six seven eight nine"] }, 1), /eight words/);
  assert.throws(() => ov.validate({ ...GOOD, value_overlays: ["only one"] }, 3), /value overlays/);
  assert.throws(() => ov.validate({ ...GOOD, takeaway: "one two three four five six seven eight nine ten eleven" }, 3), /closing/);
  assert.throws(() => ov.validate({ ...GOOD, hook: "Hi" }, 3), /opening/);
});

test("the system prompt carries Sam's analysis and the overlay rules", () => {
  for (const t of ["VALUE PROVIDED", "UNSPOKEN NEED MET", "What the buyer is really saying", "HOOK (5-10 words)", "Maximum 8 words", "Do not simply repeat the testimonial"]) assert.ok(ov.SYSTEM.includes(t), t);
});

// a minimal store for runStoryboard
const ID = "11111111-1111-4111-8111-111111111111", U = "22222222-2222-4222-8222-222222222222";
const SENTS = ["First-time buying is overwhelming — until someone really has your back.", "One buyer put it this way: \"Sam helped me immensely when buying my first home.", "He has a great deal of experience, and did everything he could to make sure I could find a great house in my price range.\"", "That's steady guidance.", "Let's talk."];
const TAGGED = SENTS.map((x) => "[warm] " + x).join(" ");
let row, calls;
const fakeSupabase = async (method, table, body) => { if (method === "GET") return { status: 200, data: [row] }; Object.assign(row, body); return { status: 200, data: [row] }; };
const reset = () => { calls = { board: 0, overlay: 0 }; row = { id: ID, user_id: U, template: "agent_review_highlights", intake: { source: "Zillow", rating: "Source rating", ratingValue: 5, reviewText: REVIEW }, narrative: { source: "edited", narrationTagged: TAGGED, captionText: SENTS.join(" "), scenes: [] }, narrative_approved: { source: "edited", narrationTagged: TAGGED, captionText: SENTS.join(" "), scenes: [] } }; };
const stubBoard = () => { const o = planLib.rebuildApprovedStoryboard; planLib.rebuildApprovedStoryboard = async (a) => { calls.board++; return { ...a.narrative, scenes: SENTS.map((x, i) => ({ index: i, role: "r" + i, narrationExcerpt: x })), scenesFor: am.narrationKey(a.narrative.narrationTagged), storyboard: { calls: 1 } }; }; return () => { planLib.rebuildApprovedStoryboard = o; }; };
const callFn = async () => { calls.overlay++; return JSON.stringify(GOOD); };

test("runStoryboard: one overlay call at approval; the storyboard shows each scene's overlay; the first review scene carries the source and rating", async () => {
  reset(); const undo = stubBoard();
  try {
    const r = await runLib.runStoryboard({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn } });
    assert.strictEqual(r.state, "ready");
    assert.strictEqual(calls.overlay, 1);
    const sc = row.narrative.scenes;
    assert.strictEqual(sc[0].cardText, GOOD.hook);
    assert.strictEqual(sc[1].cardText, "A great home, inside your budget — Zillow · five-star review");
    assert.strictEqual(sc[2].cardText, "Every step explained. No surprises.");
    assert.ok(sc[sc.length - 1].cardText.startsWith(GOOD.takeaway));
    assert.deepStrictEqual(row.narrative.scenes, row.narrative_approved.scenes, "the storyboard shown and the approved one are the same");
    assert.ok(row.narrative_approved.reviewOverlays && row.narrative.reviewOverlays);
    // current: nothing is called again
    const again = await runLib.runStoryboard({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn } });
    assert.deepStrictEqual([again.state, again.code], ["skipped", "current"]); assert.strictEqual(calls.overlay, 1);
    // a changed review writes new overlays; the scenes stay
    row.intake = { ...row.intake, reviewText: REVIEW + " Truly great." };
    assert.strictEqual(ov.needed(row.template, row.narrative_approved, row.intake), true);
  } finally { undo(); }
});

test("runStoryboard: overlays that cannot be written stop with a message and leave the script unchanged", async () => {
  reset(); const undo = stubBoard();
  try {
    const r = await runLib.runStoryboard({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn: async () => "not json" } });
    assert.strictEqual(r.state, "error");
    assert.match(row.narrative.storyboardError, /text overlays/);
    assert.strictEqual(row.narrative_approved.narrationTagged, TAGGED);
  } finally { undo(); }
});

test("other templates make no overlay call", async () => {
  reset(); row.template = "meet_your_agent"; const undo = stubBoard();
  try { await runLib.runStoryboard({ id: ID, userId: U, deps: { supabase: fakeSupabase, env: {}, anthropicKey: "k", callFn } }); assert.strictEqual(calls.overlay, 0); } finally { undo(); }
});

test("the prompt ties every value overlay to what the review says; the storyboard page shows overlay text on picture scenes", () => {
  assert.ok(ov.SYSTEM.includes("supported by something the testimonial actually says"));
  const html = require("fs").readFileSync(require("path").join(__dirname, "..", "agent-marketing.html"), "utf8");
  assert.ok(html.includes('if (s.cardText && vs !== "BRAND_CARD" && !real)'));
});

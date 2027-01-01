// Listing video writer, stage 1. No network and no model call: the model is a stand-in.
const test = require("node:test");
const assert = require("node:assert");
const https = require("https");
const { EventEmitter } = require("events");

Object.assign(process.env, { SITE_URL: "https://smartstagepro.com", SUPABASE_URL: "https://sb.test", SUPABASE_SERVICE_ROLE_KEY: "svc", INTERNAL_API_KEY: "int-key", ANTHROPIC_API_KEY: "k",
  S3_BUCKET_NAME: "bkt", S3_REGION: "us-west-1", URL: "https://smartstagepro.com" });
const LISTING = "11111111-2222-3333-4444-555555555555";
const ledger = [];
let ledgerStatus = 200;
https.request = (opts, cb) => {
  const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {}; req.destroy = () => {};
  req.end = (sent) => {
    if (String(opts.path).includes("/debit-credit")) {
      const body = JSON.parse(sent); ledger.push(body);
      const res = new EventEmitter(); res.statusCode = body.isRefund ? 200 : ledgerStatus; res.setEncoding = () => {};
      return process.nextTick(() => { cb(res); res.emit("data", JSON.stringify(res.statusCode === 402 ? { code: "NO_CREDITS", balance: 1 } : {})); res.emit("end"); });
    }
    const p = decodeURIComponent(opts.path), who = String(opts.headers.Authorization).slice(7);
    let status = 200, data = [];
    if (p === "/auth/v1/user") { status = ["demo", "john"].includes(who) ? 200 : 401; data = { id: who }; }
    else if (p.startsWith("/auth/v1/admin/users/")) data = p.endsWith("demo") ? { email: "demo@smartstagepro.com", app_metadata: { ux001: true } } : { email: "john@x.com", app_metadata: {} };
    else if (p.includes("/listings")) data = [{ user_id: "demo" }];
    const res = new EventEmitter(); res.statusCode = status; res.setEncoding = () => {};
    process.nextTick(() => { cb(res); res.emit("data", Buffer.from(JSON.stringify(data))); res.emit("end"); });
  };
  return req;
};

const sharp = require("sharp");
const w = require("../netlify/functions/lib/script-writer");
const store = require("../netlify/functions/lib/writer-store");
const blobs = new Map();
let jpeg;
store.setBackend({ get: async (k) => blobs.get(k) || null, set: async (k, v) => { blobs.set(k, v); }, download: async () => jpeg });
const { handler } = require("../netlify/functions/writer");
const background = require("../netlify/functions/writer-background");

const img = (k) => `https://bkt.s3.us-west-1.amazonaws.com/listings/${k}.jpg?sig=1`;
const scene = (k, room, extra) => ({ url: img(k), seconds: 7, cut: false, room, group: "", ...extra });
const SCENES = [scene("a", "Front Exterior", { exterior: true }), scene("b", "Kitchen", { group: "open_plan" }), scene("c", "Kitchen", { group: "", hero: true, parent: "Kitchen", seconds: 5 }),
  scene("d", "Living Room", { group: "open_plan" }), scene("e", "Primary Bedroom"), scene("f", "Primary Bathroom"), scene("g", "Backyard", { exterior: true })];
const post = (token, body) => handler({ httpMethod: "POST", headers: { authorization: "Bearer " + token, host: "smartstagepro.com" }, body: JSON.stringify(body) });

test("word limits and start words match the tested Crete Island numbers", () => {
  // The limits Sam's test supplied: seconds available -> maximum words.
  for (const [s, max, closing] of [[12.7, 27], [32.7, 70], [25.4, 55], [4.7, 10], [6.8, 14], [6.7, 14], [22.3, 42, true]]) {
    assert.strictEqual(Math.floor(s * (closing ? 115 : 130) / 60 + 1e-9), max);
  }
  const g = w.plan(w.cleanScenes([scene("a", "Kitchen", { seconds: 6.8 }), scene("b", "Kitchen", { seconds: 5 }), scene("c", "Yard", { seconds: 7, exterior: true })]));
  assert.deepStrictEqual(g[0].images.map((i) => i.startWord), [1, 29]);   // opening: 6.8 + 0.8 + 6 - 0.6 = 13 s -> floor(13 x 130 / 60) + 1
  assert.strictEqual(g[0].maxWords, Math.floor(g[0].seconds * 130 / 60));
  assert.strictEqual(g[1].seconds, 22.8);   // closing: 7 + 0.8 + 17, less the 2 s music-only ending
  assert.strictEqual(g[1].maxWords, Math.floor(22.8 * 115 / 60));
});

test("open plan and the primary suite group together, a Hero Shot joins its parent, the closing photo stands alone", () => {
  const g = w.plan(w.cleanScenes(SCENES));
  assert.deepStrictEqual(g.map((x) => x.images.map((i) => i.n)), [[1], [2, 3, 4], [5, 6], [7]]);
  assert.strictEqual(g[3].closing, true);
});

test("the request is one message: each image numbered, Sam's prompt, then the inputs, with no room names", () => {
  const groups = w.plan(w.cleanScenes(SCENES));
  const req = w.buildRequest(SCENES.map(() => ({ mediaType: "image/jpeg", base64: "x" })), groups, w.cleanIntake({ mls: "MLS TEXT", notes: "NOTE", beds: "3", baths: "2", sqft: "2,101", address: "1 Crete Island Ln" }));
  assert.strictEqual(req.model, "claude-sonnet-4-6");
  assert.deepStrictEqual(req.thinking, { type: "enabled", budget_tokens: 10000 });
  assert.strictEqual(req.max_tokens, 16000);
  assert.strictEqual(req.system, undefined);
  assert.strictEqual(req.messages.length, 1);
  const c = req.messages[0].content;
  assert.strictEqual(c[0].text, "Image 1:");
  assert.strictEqual(c.length, SCENES.length * 2 + 1);
  const block = c[c.length - 1].text, at = block.indexOf("# SUPPLIED INPUTS");
  assert.match(block, /^SSPP: Listing Video Narrative Producer\n\nMaster Prompt V5\.1/);
  assert.strictEqual(block.slice(0, at), `${require("../netlify/functions/lib/writer-prompt").trim()}\n\n`);
  const inputs = block.slice(at);
  assert.match(inputs, /3 bedrooms, 2 bathrooms, 2,101 sq ft\./);
  assert.match(inputs, /Group 4 \(closing\): /);
  assert.match(inputs, /Image 3: \d+ seconds on screen \(Hero Shot\), begins at word \d+/);
  assert.doesNotMatch(inputs, /Kitchen|Primary|open plan/i);
});

test("the storyboard is cut into the words over each image", () => {
  const p = w.readStoryboard("## A. Strategy\n[Image 9] no\n\n## B. Storyboard\n**Group 1**\n[Image 1] Welcome to Crete Island,\n\n**Group 2**\n[Image 2] where the kitchen\n[Image 3] keeps going.\nActual spoken word count: 5\n\n## C. Clean\nWelcome", 3);
  assert.deepStrictEqual(p, { 1: "Welcome to Crete Island,", 2: "where the kitchen", 3: "keeps going." });
});

test("a bolded photo label keeps its words, and a script saved blank is read again from the answer", () => {
  const answer = "## B. Storyboard\n**Group 1**\n**[Image 1]** Welcome home.\n**[Image 2]**\nThe kitchen\n**Actual spoken word count:** 4\n## C. Clean";
  assert.deepStrictEqual(w.readStoryboard(answer, 2), { 1: "Welcome home.", 2: "The kitchen" });
  const saved = { answer, photos: ["a", "b"], passages: { 1: "", 2: "" } };
  assert.strictEqual(w.hasWords(saved.passages), false);
  assert.deepStrictEqual(w.recover(saved).passages, { 1: "Welcome home.", 2: "The kitchen" });
});

test("a storyboard laid out as a table keeps its words", () => {
  const answer = "## B. Storyboard\n| Marker | Narration |\n|---|---|\n| [Image 1] | Welcome home. |\n| **[Image 2]** | The kitchen |\n| [Image 3] | 5 s | keeps going. |\n\n**Spoken word count:** 6\n## C. Clean";
  assert.deepStrictEqual(w.readStoryboard(answer, 3), { 1: "Welcome home.", 2: "The kitchen", 3: "keeps going." });
});

test("only the demo account can plan or write, and only for its own listing", async () => {
  assert.strictEqual((await post("nobody", { action: "plan" })).statusCode, 401);
  assert.strictEqual((await post("john", { action: "plan", listingId: LISTING, scenes: SCENES })).statusCode, 403);
  const plan = await post("demo", { action: "plan", listingId: LISTING, scenes: SCENES });
  assert.strictEqual(plan.statusCode, 200, plan.body);
  assert.strictEqual(JSON.parse(plan.body).groups.length, 4);
});

test("write runs once, is saved for a reload, and refuses outside photo addresses", async () => {
  jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#888" } }).jpeg().toBuffer();
  const bad = await post("demo", { action: "write", listingId: LISTING, scenes: [{ ...SCENES[0], url: "https://evil.example/a.jpg" }], intake: { mls: "x" } });
  assert.strictEqual(bad.statusCode, 400);
  let dispatched = 0;
  global.fetch = async (url, o) => { dispatched++; assert.match(url, /writer-background$/); assert.strictEqual(o.headers["x-internal-key"], "int-key"); return { ok: true }; };
  const first = JSON.parse((await post("demo", { action: "write", listingId: LISTING, scenes: SCENES, intake: { mls: "Gated." } })).body);
  const again = JSON.parse((await post("demo", { action: "write", listingId: LISTING, scenes: SCENES, intake: { mls: "Gated." } })).body);
  assert.strictEqual(again.jobId, first.jobId);
  assert.strictEqual(dispatched, 1);
  assert.strictEqual((await background.handler({ headers: {}, body: "{}" })).statusCode, 403);
  let calls = 0;
  const model = async (payload) => { calls++; assert.strictEqual(payload.messages[0].content.filter((b) => b.type === "image").length, 7);
    return { content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "B. Storyboard\n[Image 1] Hello there.\n" }], stop_reason: "end_turn" }; };
  await background.run(first.jobId, model);
  await background.run(first.jobId, model);
  assert.strictEqual(calls, 1);
  const done = JSON.parse((await post("demo", { action: "status", jobId: first.jobId })).body);
  assert.strictEqual(done.status, "done");
  assert.strictEqual(done.passages[1], "Hello there.");
  assert.strictEqual(done.photos[0], img("a").split("?")[0]);
  assert.strictEqual(JSON.parse((await post("demo", { action: "latest", listingId: LISTING })).body).status, "done");
});

test("the first script carries no charge; a rewrite costs 3 Images, only when shown, and is returned if it fails", async () => {
  assert.deepStrictEqual(ledger, []);   // the first script above was not debited
  global.fetch = async () => ({ ok: true });
  const ask = { action: "write", listingId: LISTING, scenes: SCENES, intake: { mls: "Gated." } };
  assert.strictEqual((await post("demo", ask)).statusCode, 409);
  assert.deepStrictEqual(ledger, []);
  ledgerStatus = 402;
  const poor = await post("demo", { ...ask, acceptCharge: 3 });
  assert.strictEqual(poor.statusCode, 402);
  assert.match(JSON.parse(poor.body).error, /balance is 1\. Nothing was run/);
  ledgerStatus = 200; ledger.length = 0;
  const started = JSON.parse((await post("demo", { ...ask, acceptCharge: 3 })).body);
  await post("demo", { ...ask, acceptCharge: 3 });   // a second press joins the run
  assert.deepStrictEqual(ledger.map((l) => [l.cost, l.reason, l.isRefund]), [[3, "script_rewrite", false]]);
  await background.run(started.jobId, async () => { throw new Error("model down"); });
  assert.deepStrictEqual(ledger.map((l) => [l.cost, l.isRefund]), [[3, false], [3, true]]);
  assert.strictEqual(JSON.parse((await post("demo", { action: "status", jobId: started.jobId })).body).refunded, true);
  assert.strictEqual(JSON.parse((await post("demo", { action: "latest", listingId: LISTING })).body).passages[1], "Hello there.");   // the earlier script stays
});

test("a sentence edits as one across two photos: held to its group limit, not its own length, free, restorable", async () => {
  const s = require("../netlify/functions/lib/script-sentences");
  const script = { groups: [{ number: 1, images: [{ n: 1 }, { n: 2 }] }], passages: { 1: "Welcome to Crete Island Ct. where the great room", 2: "opens to a tall gas fireplace. Come see it." } };
  const v = s.view(script);
  assert.deepStrictEqual(Object.keys(v.sentences), ["1.1", "1.2"]);
  assert.deepStrictEqual(v.parts[2].map((p) => p.id), ["1.1", "1.2"]);
  const original = v.sentences["1.1"].original;
  // A sentence may grow or shrink: the limit is the group's, shown on the storyboard and held at the cost screen.
  assert.strictEqual(s.problem(original + " indeed"), "");
  assert.strictEqual(s.problem("Welcome to Crete Island"), "");
  assert.strictEqual(s.problem("  "), "Type at least one word, or press Cancel.");
  const saved = s.edit(script, "1.1", original.replace("tall gas ", "warm ")).script;
  const after = s.view(saved);
  assert.strictEqual(after.passages[1], script.passages[1]);   // the first photo's words are untouched
  assert.strictEqual(after.passages[2], "opens to a warm fireplace. Come see it.");
  assert.strictEqual(s.view(s.edit(saved, "1.1", null).script).passages[2], script.passages[2]);
  assert.strictEqual(ledger.length, 2);
  const ok = await post("demo", { action: "edit", listingId: LISTING, id: "1.1", text: "Hello here." });
  assert.strictEqual(ok.statusCode, 200, ok.body);
  assert.strictEqual(JSON.parse((await post("demo", { action: "latest", listingId: LISTING })).body).passages[1], "Hello here.");
  assert.strictEqual((await post("demo", { action: "edit", listingId: LISTING, id: "1.1", text: "   " })).statusCode, 400);
  assert.strictEqual((await post("john", { action: "edit", listingId: LISTING, id: "1.1", text: "Hi." })).statusCode, 403);
  assert.strictEqual(ledger.length, 2);   // editing never debits
});

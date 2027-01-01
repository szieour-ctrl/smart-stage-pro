// The video speaks the script the subscriber approved: checked before anything is charged. No network, no model call.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const w = require("../netlify/functions/lib/script-writer");
const sentences = require("../netlify/functions/lib/script-sentences");
const { approve } = require("../netlify/functions/lib/approved-narration");

const url = (k) => `https://bkt.s3.us-west-1.amazonaws.com/listings/${k}.jpg`;
const scenes = (seconds = [7, 7, 5, 7]) => seconds.map((s, i) => ({ url: url("abcd"[i]) + "?sig=1", seconds: s, room: ["Front", "Open Plan", "Open Plan", "Back"][i], exterior: i === 0 || i === 3 }));
const frames = (keys = "abcd") => [...keys].map((k) => ({ imageUrl: url(k) + "?sig=2" }));
const saved = (extra) => ({ photos: [..."abcd"].map(url), groups: w.plan(w.cleanScenes(scenes())),
  passages: { 1: "Welcome home.", 2: "The kitchen opens to", 3: "the dining room.", 4: "Call today." }, ...extra });
const texts = (script) => { const v = sentences.view(script); return script.groups.map((g) => g.images.map((i) => v.passages[i.n] || "").filter(Boolean).join(" ")); };
const ask = (script, over) => approve({ userId: "u", listingId: "l", frames: frames(), approved: { groups: texts(script), scenes: scenes() }, get: async () => script, ...over });

test("an approved script goes to the render service word for word, by group", async () => {
  const script = saved({ edits: { "2.1": "The kitchen opens onto the dining room." } });
  const out = await ask(script);
  assert.strictEqual(out.error, undefined);
  const spoken = out.payload.groups.map((g) => g.images.map((i) => i.text).filter(Boolean).join(" "));
  assert.deepStrictEqual(spoken, ["Welcome home.", "The kitchen opens onto the dining room.", "Call today."]);
  assert.deepStrictEqual(out.payload.groups.map((g) => [g.name, g.images.length]), [["Opening", 1], ["Open plan", 2], ["Closing", 1]]);
});

test("a listing with no written script is narrated as before", async () => {
  assert.strictEqual(await approve({ userId: "u", listingId: "l", frames: frames(), get: async () => null }), null);
});

test("the render is stopped, with the reason, before anything is charged", async () => {
  const script = saved();
  const cases = [
    [{ approved: undefined }, /press Review cost again/],
    [{ frames: frames("abdc") }, /photos or their order changed/],
    [{ frames: frames("abc") }, /photos or their order changed/],
    [{ approved: { groups: ["Welcome home.", "Something else.", "Call today."], scenes: scenes() } }, /script changed after you reviewed it/],
    [{ get: async () => null }, /could not be found/],
  ];
  for (const [over, why] of cases) {
    const out = await ask(script, over);
    assert.strictEqual(out.error, "script_review");
    assert.match(out.message, why);
    assert.match(out.message, /Nothing was charged\.$/);
  }
});

test("over budget as the video is timed today: the exact excess is named", async () => {
  const script = saved({ passages: { 1: "Hi.", 2: Array(16).fill("word").join(" "), 3: Array(10).fill("word").join(" "), 4: "Bye." } });
  assert.strictEqual((await ask(script)).error, undefined);   // 26 words fit 12.4 s, and only while the scenes are that long
  const short = await ask(script, { approved: { groups: texts(script), scenes: scenes([7, 5, 5, 7]) } });
  const max = w.retime(w.cleanScenes(scenes([7, 5, 5, 7])), script.groups)[1].maxWords;
  assert.match(short.message, new RegExp(`Open plan is over its word budget by ${26 - max} words?`));
});

test("narrated screen time: 0.8 s a photo, 6 s and 17 s bookends, 0.6 s to each transition", () => {
  const list = w.cleanScenes(scenes());
  assert.deepStrictEqual(w.screenSeconds(list, true), [13.2, 7.2, 5.2, 24.8]);
  assert.deepStrictEqual(w.screenSeconds(list, false), [6.4, 6.4, 4.4, 7]);
  const cut = w.cleanScenes(scenes().map((s) => ({ ...s, cut: true })));
  assert.deepStrictEqual(w.screenSeconds(cut, true), w.screenSeconds(list, true));
});

test("create and regenerate check the script before the first charge, and send it on", () => {
  const src = fs.readFileSync(path.join(__dirname, "../netlify/functions/video-job.js"), "utf8");
  for (const name of ["createVideoJob", "regenerateVideoJob"]) {
    const body = src.slice(src.indexOf(`async function ${name}(`));
    assert.ok(body.indexOf("await approvedScript(") > 0 && body.indexOf("await approvedScript(") < body.indexOf("callDebitCredit("), name);
    assert.ok(body.indexOf("approvedNarration: script.payload") > 0, name);
  }
  const page = fs.readFileSync(path.join(__dirname, "../build-video-demo.html"), "utf8");
  assert.strictEqual((page.match(/wantsNarration: !!window\._voiceKey, voiceKey: window\._voiceKey \|\| undefined, approvedScript \}/g) || []).length, 2);
});

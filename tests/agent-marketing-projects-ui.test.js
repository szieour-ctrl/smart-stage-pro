// My Projects page behaviour (Nov 29, 2026), run in headless Chrome against the real page code with the network stubbed. Skipped when no browser is installed.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const H = require("./support/projects-ui-harness");
const S = require("./support/projects-ui-scenario");

let chromium = null;
try { chromium = require("playwright").chromium; } catch (e) { /* no playwright here */ }
const exe = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => fs.existsSync(p));
const skip = !chromium || !exe ? "no headless browser available" : false;

async function withPage(list, width, fn) {
  const b = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
  try {
    const p = await b.newPage({ viewport: { width, height: 1400 } });
    const errs = []; p.on("pageerror", (e) => errs.push(e.message));
    await p.setContent(H.build(list)); await p.waitForSelector(".pj-card");
    await fn(p); assert.deepStrictEqual(errs, []);
  } finally { await b.close(); }
}
const text = (p, sel) => p.$$eval(sel, (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
const calls = (p) => p.evaluate(() => window.__calls);

test("tabs: the two project types are separated by saved template, each with its own create button", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    assert.strictEqual(await p.innerText(".app-title"), "Agent Marketing · My Projects");
    const branding = await text(p, "#pjBranding .pj-name");
    assert.ok(branding.includes("Buyer Pitfalls: Inspections") && !branding.some((x) => /market update|local event/i.test(x)));
    await p.click("#pjTabResearch");
    const research = await text(p, "#pjResearch .pj-name");
    assert.deepStrictEqual(research.sort(), ["Crocker Ranch market update", "Roseville, CA local event", "Roseville, CA market update"]);
    assert.strictEqual(await p.innerText("#pjResearch .pj-bar button"), "New market or event reel");
    // creation buttons open the existing setup: research setup directly, or the seven-template picker
    await p.click("#pjResearch [data-pj-new]");
    assert.strictEqual(await p.isVisible("#tplWrap"), false);
    assert.strictEqual(await p.$eval('input[name="tpl"]:checked', (e) => e.value), "local_market_insider");
    assert.deepStrictEqual((await calls(p)).filter((c) => c.go).map((c) => c.go), [1]);
  });
  await withPage(S.list(), 1100, async (p) => {
    await p.click("#pjBranding [data-pj-new]");
    const visible = await p.$$eval("#tplChoices label", (ls) => ls.filter((l) => !l.classList.contains("hidden")).map((l) => l.querySelector("input").value));
    assert.strictEqual(visible.length, 7);
    assert.ok(!visible.includes("local_market_insider"));
    assert.strictEqual(await p.isVisible("#tplWrap"), true);
  });
});

test("sections: In progress first, Finished next, Empty drafts collapsed; each card has one primary action", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    assert.deepStrictEqual(await text(p, "#pjBranding .pj-h2"), ["In progress", "Finished reels"]);
    assert.strictEqual(await p.$eval("#pjBranding .pj-drafts", (d) => d.open), false);
    assert.strictEqual((await text(p, "#pjBranding .pj-drafts > summary"))[0], "Empty drafts · 2");
    const prog = await p.$$eval("#pjBranding .pj-h2:first-of-type ~ .pj-card", (cs) => cs.map((c) => c.querySelector(".pj-name").innerText + "|" + c.querySelector("[data-pj-open]").innerText));
    assert.deepStrictEqual(prog.slice(0, 3), ["What Construction Taught Me|Continue setup", "Why List With Me|Retry render", "Your Buyer Advantage|Review storyboard"]);
    for (const c of await p.$$("#pjBranding .pj-card:not(.pj-sdraft)")) assert.strictEqual((await c.$$(":scope > .pj-actions > [data-pj-open]")).length, 1);
    await p.click("#pjTabResearch");
    assert.strictEqual(await p.innerText('#pjResearch [data-pj-open] >> nth=0'), "Choose a topic");
  });
});

test("titles: saved title first; untitled draft is template name plus Draft; template beneath when it adds context", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    await p.click("#pjBranding .pj-drafts > summary");
    assert.deepStrictEqual((await text(p, "#pjBranding .pj-drafts .pj-name")).sort(), ["Agent Review Highlights Draft", "New Construction Specialist Draft"]);
    const inspections = await p.$eval("#pj-card-bp", (c) => [...c.querySelectorAll(".pj-meta")].map((m) => m.innerText.trim()));
    assert.strictEqual(inspections[0], "Your Buyer Advantage");
    const why = await p.$eval("#pj-card-bad", (c) => [...c.querySelectorAll(".pj-meta")].map((m) => m.innerText.trim()));
    assert.ok(!why.includes("Why List With Me"), "no template line when the title already is the template name");
  });
});

test("failed render stays in In progress with a clear status; a standalone finished reel is one card", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    assert.ok(await p.$("#pjBranding #pj-card-bad .pj-state.bad"));
    assert.strictEqual(await p.$eval("#pj-card-bad .pj-state", (e) => e.innerText), "Render failed");
    assert.strictEqual(await p.$eval("#pj-card-bad", (c) => c.previousElementSibling.tagName === "H3" || c.parentElement.id), "pjBranding");
    assert.strictEqual(await p.$eval("#pj-card-bp", (c) => c.closest("details.pj-series") === null), true);
    await p.click("#pj-card-bad [data-pj-open]");
    assert.ok((await calls(p)).some((c) => c.qs === "?id=bad"), "Retry render opens the project, where the existing retry lives");
  });
});

test("series: counts, episode positions and the chosen source come from the saved lineage", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    assert.strictEqual((await text(p, ".pj-series > summary"))[0], "Meet Your Agent 3 finished reels · 1 draft");
    const card = (await text(p, "#pj-card-e4 > div:first-child"))[0];
    assert.match(card, /Meet Your Agent · Episode 4 · Follow-up to How I Work/, "episode 4 was made from episode 2");
    const rowDraft = (await text(p, ".pj-sdraft"))[0];
    assert.match(rowDraft, /Episode 4 · Draft · Follow-up to How I Work/);
    assert.deepStrictEqual(await p.$$eval("#pj-series-r .pj-card:not(.pj-sdraft) .pj-meta", (m) => m.map((x) => x.innerText.trim().replace(/ · Follow-up.*/, ""))), ["Episode 1 · 45 sec", "Episode 2 · 45 sec", "Episode 3 · 45 sec"]);
    // both entries are the same project: Go to draft lands on the in-progress card
    await p.click("[data-pj-goto=e4]");
    assert.strictEqual(await p.evaluate(() => document.activeElement.id), "pj-card-e4");
    await p.click("[data-pj-series=r]");
    assert.strictEqual(await p.evaluate(() => document.activeElement.tagName), "SUMMARY");
  });
});

test("an older episode outside the visible list, or a hidden one, does not change counts or positions", { skip }, async () => {
  const rows = S.rows.map((r) => (r.id === "r" || r.id === "e2" ? { ...r, outside: true } : r));
  await withPage(H.serverList(rows), 1100, async (p) => {
    assert.strictEqual((await text(p, ".pj-series > summary"))[0], "Meet Your Agent 3 finished reels · 1 draft");
    assert.match((await text(p, "#pj-card-e4"))[0], /Episode 4 · Follow-up to How I Work/);
  });
  const hiddenE3 = S.rows.map((r) => (r.id === "e3" ? { ...r, hidden: true } : r));
  await withPage(H.serverList(hiddenE3), 1100, async (p) => {
    assert.strictEqual((await text(p, ".pj-series > summary"))[0], "Meet Your Agent 2 finished reels · 1 draft");
    assert.match((await text(p, "#pj-card-e4"))[0], /Episode 4 · Follow-up to How I Work/, "position unchanged when episode 3 is hidden");
  });
});

test("follow-up from episode 2 uses the existing endpoint with that episode as the source", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    const row = p.locator("#pj-series-r .pj-card", { hasText: "How I Work" });
    await row.locator(".pj-menu > summary").click();
    await row.locator("[data-pj-follow]").click();
    assert.deepStrictEqual((await calls(p)).filter((c) => c.followup).map((c) => c.followup), ["e2"]);
    assert.strictEqual(await p.locator("#pj-series-r .pj-card", { hasText: "Episode 4" }).locator("[data-pj-follow]").count(), 0, "an unfinished draft offers no follow-up");
    assert.strictEqual(await p.locator("#pj-card-e4 [data-pj-follow]").count(), 0);
  });
});

test("hide and Show hidden", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    await p.click("#toggleHidden");
    assert.deepStrictEqual(await text(p, "#pjBranding .pj-card .pj-name"), ["My Proven Process"]);
    await p.click("[data-pj-hide=hid][data-to=unhide]");
    const c = await calls(p);
    assert.deepStrictEqual(c.find((x) => x.body && x.body.action === "unhide").body, { action: "unhide", id: "hid" });
  });
});

test("keyboard: tabs use arrow keys, series and menus open from the keyboard, Escape closes a menu", { skip }, async () => {
  await withPage(S.list(), 1100, async (p) => {
    await p.focus("#pjTabBranding");
    await p.keyboard.press("ArrowLeft");
    assert.strictEqual(await p.getAttribute("#pjTabResearch", "aria-selected"), "true");
    assert.strictEqual(await p.evaluate(() => document.activeElement.id), "pjTabResearch");
    await p.keyboard.press("End");
    assert.strictEqual(await p.getAttribute("#pjTabBranding", "aria-selected"), "true");
    assert.strictEqual(await p.getAttribute("#pjTabResearch", "tabindex"), "-1");
    // series summary toggles with Enter
    await p.focus("#pj-series-r > summary");
    await p.keyboard.press("Enter");
    assert.strictEqual(await p.$eval("#pj-series-r", (d) => d.open), false);
    await p.keyboard.press("Enter");
    assert.strictEqual(await p.$eval("#pj-series-r", (d) => d.open), true);
    // action menu: open with the keyboard, Escape closes it and returns focus to the button
    await p.focus("#pj-card-bp .pj-menu > summary");
    await p.keyboard.press("Enter");
    assert.strictEqual(await p.$eval("#pj-card-bp .pj-menu", (d) => d.open), true);
    await p.keyboard.press("Escape");
    assert.strictEqual(await p.$eval("#pj-card-bp .pj-menu", (d) => d.open), false);
    assert.strictEqual(await p.evaluate(() => document.activeElement.tagName), "SUMMARY");
  });
});

test("narrow screens: nothing overflows sideways at 360 and 390 px", { skip }, async () => {
  for (const w of [360, 390]) await withPage(S.list(), w, async (p) => {
    for (const tab of ["#pjTabBranding", "#pjTabResearch"]) {
      await p.click(tab);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal scroll at ${w}px`);
    }
  });
});

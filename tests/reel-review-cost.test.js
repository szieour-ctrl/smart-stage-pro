// The Reel builder shows the cost and needs an accept before it renders (Dec 22, 2026).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const src = fs.readFileSync(require.resolve("../build-video-demo.html"), "utf8");
const block = src.slice(src.indexOf("let reelCostShown"), src.indexOf("let reelQuota = null;"));

function page(quota, balance, checked = true) {
  const el = () => ({ textContent: "", innerHTML: "", disabled: false, checked, hidden: true, scrollIntoView() {},
    classList: { add() { this.o.hidden = true; }, remove() { this.o.hidden = false; } } });
  const els = {};
  const document = { getElementById: (id) => { if (!els[id]) { els[id] = el(); els[id].classList.o = els[id]; } return els[id]; } };
  const state = { renders: 0 };
  const run = new Function("document", "state", "quota", "bal", `
    let reelRendering = false, reelQuota = null, balance = bal;
    async function loadReelQuota() { reelQuota = quota; }
    async function refreshBalanceDisplay() {}
    async function startReelRender() { state.renders++; }
    ${block}
    return { click: reviewOrRenderReel, reset: resetReelCost };`)(document, state, quota, balance);
  return { ...run, state, el: (id) => document.getElementById(id) };
}
const q = (x) => ({ plan: "subscription", limit: 4, remaining: 4, undownloaded: 0, owed: 0, threshold: 5, includedPrice: 1, extraPrice: 2, ...x });

test("first click shows the cost and renders nothing; accepting renders once", async () => {
  const p = page(q(), 694);
  await p.click();
  assert.strictEqual(p.state.renders, 0);
  assert.strictEqual(p.el("reelRenderBtn").textContent, "Accept and Render");
  assert.match(p.el("reelCostBox").innerHTML, /1 Image \(4 of 4 left this month\)/);
  assert.match(p.el("reelCostBox").innerHTML, /Charged now<\/span><span class="val">0</);
  await p.click();
  assert.strictEqual(p.state.renders, 1);
});

test("allotment used up, fifth undownloaded render and an unpaid fee are all shown", async () => {
  const p = page(q({ remaining: 0, undownloaded: 4, owed: 1 }), 10);
  await p.click();
  const html = p.el("reelCostBox").innerHTML;
  assert.match(html, /when you download it<\/span><span class="after">2 Images/);
  assert.match(html, /5th render without a download/);
  assert.match(html, /Unpaid fee/);
  assert.match(html, /Charged now<\/span><span class="val">2</);
  assert.match(html, /After: 8 Images/);
});

test("no cost available means no render", async () => {
  const p = page(null, 10);
  await p.click(); await p.click();
  assert.strictEqual(p.state.renders, 0);
  assert.match(p.el("reelRenderErr").textContent, /Could not load the cost/);
});

test("an unticked confirmation shows nothing and renders nothing", async () => {
  const p = page(q(), 10, false);
  await p.click();
  assert.strictEqual(p.state.renders, 0);
  assert.notStrictEqual(p.el("reelRenderBtn").textContent, "Accept and Render");
});

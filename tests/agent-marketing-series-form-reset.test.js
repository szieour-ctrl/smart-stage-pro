// Run with: npm test — switching projects in one page session never leaks the previous project's form into the next (Nov 28, 2026).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const series = require("../netlify/functions/lib/agent-marketing-series-lib");
const html = fs.readFileSync(path.join(__dirname, "..", "agent-marketing.html"), "utf8");
const src = html.match(/<script[^>]*>[\s\S]*?<\/script>/g).map((x) => x.replace(/<\/?script[^>]*>/g, "")).filter((x) => x.length > 2000).join("\n");

test("renderSeries clears the form left by the previous project before it paints the next one", () => {
  const i = src.indexOf("function renderSeries()"), j = src.indexOf("serPaint();", i);
  assert.ok(i > 0 && j > i);
  assert.match(src.slice(i, j), /\$\("serForm"\)\.innerHTML = ""; serVals = Object\.assign\(\{\}, p\.intake \|\| \{\}\);/);
});

let JSDOM = null;
try { JSDOM = require("jsdom").JSDOM; } catch (e) { /* jsdom is optional: the behavioural checks below run when it is installed */ }
const behaviour = JSDOM ? test : test.skip;

behaviour("New Reel starts clean; Create a follow-up reel keeps only the intended defaults and the recap (same page session)", () => {
  const code = src.slice(src.indexOf("  var serVals = {};"), src.indexOf("  async function saveSeries"));
  const w = new JSDOM('<div id="serForm"></div><div id="serTitle"></div><div id="serSub"></div><div id="serRecap" class="hidden"></div><div id="serMsg"></div>', { runScripts: "outside-only" }).window;
  w.eval(`var $ = function (id) { return document.getElementById(id); }; var state = { project: null, schema: null };
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function say(id, t) { $(id).textContent = t || ""; }
function tplSchema(key) { var t = state.schema.templates; for (var i = 0; i < t.length; i++) if (t[i].key === key) return t[i]; return null; }
` + code);
  w.state.schema = { templates: Object.keys(series.TEMPLATES).map((k) => series.clientSchema(k)) };
  const q = (s) => w.document.querySelector(s);
  const fire = (el, v) => { if (v !== undefined) el.value = v; el.dispatchEvent(new w.Event("change", { bubbles: true })); };
  w.state.project = { id: "p1", template: "your_buyer_advantage", intake: {} };
  w.renderSeries();
  const a = q("input[name=serAngle][value=pitfall]"); a.checked = true; fire(a);
  fire(q("#ser_topic"), "Inspections"); fire(q("#ser_firsthand"), "OLD EXAMPLE"); fire(q("#ser_publicTitle"), "OLD TITLE");
  assert.strictEqual(q("#ser_publicTitle").value, "OLD TITLE");
  // New Reel
  w.state.project = { id: "p2", template: "why_list_with_me", intake: {} };
  w.renderSeries();
  assert.strictEqual(q("#ser_publicTitle").value, "Why List With Me");
  assert.ok(!q("#ser_firsthand") || q("#ser_firsthand").value === "");
  // Follow-up from project 1: server-carried defaults + recap only
  const carried = series.carriedIntake("your_buyer_advantage", { angle: "pitfall", audience: "Move-up buyers", topic: "Inspections", firsthand: "OLD EXAMPLE", publicTitle: "OLD TITLE", feel: "Prepared" }, { title: "OLD TITLE", takeaway: "A takeaway." });
  w.state.project = { id: "p3", template: "your_buyer_advantage", intake: carried };
  w.renderSeries();
  assert.strictEqual(q("#ser_audience").value, "Move-up buyers");
  assert.notStrictEqual(q("#ser_publicTitle").value, "OLD TITLE");
  assert.ok(!q("#ser_firsthand") || q("#ser_firsthand").value === "", "the earlier firsthand example is not copied");
  assert.ok(!w.document.getElementById("serRecap").classList.contains("hidden"));
  assert.match(w.document.getElementById("serRecap").textContent, /Building on: OLD TITLE/);
});

"use strict";
// Does a review reel's overlay fit its card? (Nov 28, 2026, Sam)
// The renderer measures the wrapped words at the approved font size in every export format (POST /agent-marketing-measure) with the same layout the render
// uses. Nothing is drawn and no AI call is made. A slot that does not fit is flagged by scene ("Scene 2 headline is too long for 9:16") and stays out of the render.
const https = require("https");
const am = require("./agent-marketing-lib");

const FORMATS = am.FORMATS || ["9x16", "16x9"];
const FORMAT_NAME = { "9x16": "9:16", "16x9": "16:9" };

/** The overlay slots of a review reel, in scene order: the opening hook, one value overlay per review scene, the closing takeaway + emotional line. */
function slots(scenes, reviewText) {
  const d = require("./agent-marketing-director-lib");
  const list = scenes || [], out = []; let k = 0;
  list.forEach((sc, i) => {
    if (i === 0) out.push({ id: "hook", scene: i + 1, field: "hook", noun: "headline" });
    else if (i === list.length - 1) out.push({ id: "closing", scene: i + 1, field: "closing", noun: "closing text" });
    else if (d.isReviewScene(sc.narrationExcerpt, reviewText)) { out.push({ id: "value" + k, scene: i + 1, field: "value", index: k, noun: "headline" }); k++; }
  });
  return out;
}

/** The card data of each slot, built exactly as the director builds it for the render (so what is measured is what is drawn). */
function cardItems(ov, labels, reviewText, scenes) {
  const d = require("./agent-marketing-director-lib");
  const rv = (labels && labels.review) || {};
  const items = [];
  items.push({ id: "hook", kind: "opening", data: { market: labels.title, kind: labels.kind, headline: ov.hook, eyebrow: labels.eyebrow } });
  const sl = slots(scenes, reviewText).filter((s) => s.field === "value");
  sl.forEach((s) => items.push({ id: s.id, kind: "expert", data: { headline: d.headlineLines(ov.value[Math.min(s.index, ov.value.length - 1)]), support: s.index === 0 ? rv.line || "" : "", stars: s.index === 0 && rv.stars ? rv.stars : 0 } }));
  const w = String(ov.takeaway || "").split(" ").filter(Boolean), cut = Math.ceil(w.length / 2);
  items.push({ id: "closing", kind: "closing", data: { headline: [w.slice(0, cut).join(" "), w.slice(cut).join(" ")], support: ov.emotional, tagline: labels.tagline || "" } });
  return items;
}

function railwayMeasure(body) {
  return new Promise((resolve, reject) => {
    let url; try { url = new URL(`${process.env.RAILWAY_RENDER_URL}/agent-marketing-measure`); } catch (e) { return reject(Object.assign(new Error("The fit check isn't configured"), { code: "fit_unavailable" })); }
    const payload = JSON.stringify(body);
    const req = https.request({ hostname: url.hostname, path: url.pathname, method: "POST", headers: { "x-railway-secret": process.env.RAILWAY_SECRET, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => { if (res.statusCode !== 200) return reject(Object.assign(new Error(`The fit check returned ${res.statusCode}`), { code: "fit_unavailable" })); try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (e) { reject(Object.assign(new Error("The fit check could not be read"), { code: "fit_unavailable" })); } });
    });
    req.setTimeout(45000, () => req.destroy(Object.assign(new Error("The fit check timed out"), { code: "fit_unavailable" })));
    req.on("error", (e) => reject(Object.assign(new Error(e.message), { code: "fit_unavailable" }))); req.write(payload); req.end();
  });
}

/**
 * check({ ov, labels, reviewText, scenes, measureFn }) → { ok, formats, slots: { [slotId]: { ok, scene, problems: ["Scene 2 headline is too long for 9:16"] } }, problems: [...] }
 * Each slot is one card: the opening headline, each value overlay, and the closing text (its headline and line together).
 * Every format is checked (a reel may be made in both): the check is never skipped for a format. Throws code "fit_unavailable" when the renderer cannot be asked.
 */
async function check({ ov, labels, reviewText, scenes, measureFn, formats, presenter }) {
  const fm = (formats && formats.length ? formats : FORMATS).filter((f) => FORMATS.includes(f));
  // Nov 29, 2026: with an approved seated-at-desk pose the opening and closing cards use the presenter frame, so they are measured in that geometry.
  const items = cardItems(ov, labels, reviewText, scenes).map((x) => (presenter && (x.kind === "opening" || x.kind === "closing") ? { ...x, presenter: true } : x));
  const res = await (measureFn || railwayMeasure)({ formats: fm, items });
  const rows = Array.isArray(res) ? res : (res && res.results) || [];
  const sl = slots(scenes, reviewText), out = {}, problems = [];
  for (const s of sl) {
    const mine = rows.filter((r) => r.id === s.id), bad = [];
    for (const f of fm) {
      const r = mine.find((x) => x.format === f);
      if (!r) throw Object.assign(new Error("The fit check did not answer for every format."), { code: "fit_unavailable" });
      if (!r.ok) bad.push({ f, reason: r.reason });
    }
    // The closing card holds the headline and the line: a card that fails names the part that is too long (the headline when its words wrap past the zone, otherwise the line).
    const msgs = bad.map((b) => `Scene ${s.scene} ${s.noun} is too long for ${FORMAT_NAME[b.f]}`);
    out[s.id] = { ok: !bad.length, scene: s.scene, noun: s.noun, problems: msgs, reasons: bad.map((b) => b.reason) };
    problems.push(...msgs);
  }
  return { ok: !problems.length, formats: fm, at: new Date().toISOString(), slots: out, problems };
}

module.exports = { slots, cardItems, check, railwayMeasure, FORMAT_NAME };

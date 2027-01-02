// The script says "barbecue" wherever listing notes said BBQ, so the voice does not spell it out.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const sentences = require("../netlify/functions/lib/script-sentences");

const script = (text) => ({ groups: [{ number: 1, maxWords: 99, images: [{ n: 1 }] }], passages: { 1: text } });
const shown = (text) => sentences.view(script(text)).passages[1];

test("every common spelling is shown as barbecue", () => {
  assert.strictEqual(shown("A built-in outdoor kitchen, BBQ, and waterfall."), "A built-in outdoor kitchen, barbecue, and waterfall.");
  assert.strictEqual(shown("BBQ nights await. Two bbqs, a Bar-B-Q and a B.B.Q. island."), "Barbecue nights await. Two barbecues, a barbecue and a barbecue island.");
  assert.strictEqual(shown("Enjoy the B.B.Q. Relax by the water."), "Enjoy the barbecue. Relax by the water.");
  assert.strictEqual(shown("Bar seating and a barbecue."), "Bar seating and a barbecue.");
});

test("a pasted sentence edit is shown the same way, and restore still works", () => {
  const edited = sentences.edit(script("The patio is ready."), "1.1", "The patio and BBQ are ready.").script;
  assert.strictEqual(sentences.view(edited).passages[1], "The patio and barbecue are ready.");
  assert.strictEqual(sentences.view(sentences.edit(edited, "1.1", null).script).passages[1], "The patio is ready.");
});

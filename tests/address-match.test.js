"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { parseAddress, isSimilar } = require("../netlify/functions/lib/address-match");

const DEMO = [
  "2525 Demo St, Sacramento CA, CA",
  "2525 Demo St, Sacramento, CA",
  "2525 Demo St, Sacramento, CA, USA",
  "2525 Demo St Sacramento, ca",
  "2525 Demo St Sacramento, Ca, USA",
  "2525 demo street, sacramento, california",
  "2525 Demo St, Sacramento",
];

test("every variant seen for 2525 Demo St is one property", () => {
  for (const a of DEMO) for (const b of DEMO) assert.ok(isSimilar(a, b), `${a} ~ ${b}`);
  for (const a of DEMO) assert.deepStrictEqual(
    [parseAddress(a).street, parseAddress(a).city], ["2525 demo st", "sacramento"], a);
});

test("same street in a different city stays a different property", () => {
  assert.ok(!isSimilar("123 Demo St, Rocklin, CA", "123 Demo St, Roseville, CA"));
  assert.ok(!isSimilar("123 Demo St Rocklin, CA", "123 Demo St, Roseville, CA"));
  assert.ok(!isSimilar("1515 Demo St, Rocklin, CA", "1515 Demo St, Rockli, CA"));
});

test("different house number, street or unit is not similar", () => {
  assert.ok(!isSimilar("2525 Demo St, Sacramento, CA", "2526 Demo St, Sacramento, CA"));
  assert.ok(!isSimilar("2525 Demo St, Sacramento, CA", "2525 Demo Ave, Sacramento, CA"));
  assert.ok(!isSimilar("2525 Demo St Apt 4, Sacramento, CA", "2525 Demo St Apt 5, Sacramento, CA"));
  assert.ok(isSimilar("2525 Demo St #4, Sacramento, CA", "2525 Demo St Unit 4, Sacramento, CA"));
  assert.ok(!isSimilar("2525 Demo St, Sacramento, CA", "2525 Demo St Apt 4, Sacramento, CA"));
});

test("suffix words, directionals and ZIPs do not split a property", () => {
  assert.ok(isSimilar("1619 N Breezy Meadow Dr, Roseville, CA 95747", "1619 North Breezy Meadow Drive, Roseville, CA"));
  assert.ok(isSimilar("635 Equinox Loop, Lincoln, CA", "635 Equinox Loop Lincoln CA 95648"));
  assert.ok(isSimilar("234 Bent Tree Ct, Roseville, California", "234 Bent Tree Court, Roseville, CA"));
});

test("a street with no city matches, a street in another number does not", () => {
  assert.ok(isSimilar("2525 Demo St", "2525 Demo St, Sacramento, CA"));
  assert.ok(!isSimilar("", "2525 Demo St, Sacramento, CA"));
  assert.ok(!isSimilar("Demo St, Sacramento, CA", "2525 Demo St, Sacramento, CA"));
});

const { compare } = require("../netlify/functions/lib/address-match");
test("misspelled city or street name is near, never exact", () => {
  assert.strictEqual(compare("1515 Demo St, Rockli, CA", "1515 Demo St, Rocklin, CA"), "near");
  assert.strictEqual(compare("2525 Demo St, Sacremento, CA", "2525 Demo St, Sacramento, CA"), "near");
  assert.strictEqual(compare("2525 Dmeo St, Sacramento, CA", "2525 Demo St, Sacramento, CA"), "near");
  assert.strictEqual(compare("2525 Demo Street, Sacramento CA", "2525 Demo St, Sacramento, CA"), "exact");
});
test("near never fires across real differences", () => {
  assert.strictEqual(compare("123 Demo St, Rocklin, CA", "123 Demo St, Roseville, CA"), null);
  assert.strictEqual(compare("12 Elm St, Lincoln, CA", "12 Elm St, Loomis, CA"), null);
  assert.strictEqual(compare("2525 Demo Ave, Sacramento, CA", "2525 Demo St, Sacramento, CA"), null);
  assert.strictEqual(compare("2525 Demo St Apt 4, Sacramento", "2525 Demo St Apt 5, Sacramento"), null);
  assert.strictEqual(compare("2526 Dmeo St, Sacramento, CA", "2525 Demo St, Sacramento, CA"), null);
});

test("a city typed only in part is near the full city", () => {
  assert.strictEqual(compare("2525 Demo St, Sacr, CA, USA", "2525 Demo St, Sacramento, CA"), "near");
  assert.strictEqual(compare("2525 Demo St, Sac, CA", "2525 Demo St, Sacramento, CA"), "near");
  assert.strictEqual(compare("2525 Demo St, Sa, CA", "2525 Demo St, Sacramento, CA"), null);
  assert.strictEqual(compare("123 Demo St, Rock, CA", "123 Demo St, Roseville, CA"), null);
});

const { isComplete } = require("../netlify/functions/lib/address-match");
test("a project address needs street number, street, city and state", () => {
  for (const ok of ["2525 Demo St, Sacramento, CA", "2525 Demo St, Sacramento, CA, USA", "123A Main St, Folsom, California"]) assert.ok(isComplete(ok), ok);
  for (const bad of ["2525 Demo St", "2525 Demo St, Sacramento", "2525 Demo St, Sacramento, ", "Demo St, Sacramento, CA", "2525, Sacramento, CA", "2525 Demo St Sacramento, ca", ""]) assert.ok(!isComplete(bad), bad);
});

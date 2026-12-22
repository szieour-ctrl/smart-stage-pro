"use strict";
const test = require("node:test");
const assert = require("node:assert");
const gc = require("../netlify/functions/lib/google-city");

const reply = descs => async () => ({ status: "OK", predictions: descs.map(description => ({ description })) });
test.beforeEach(() => { process.env.GOOGLE_MAPS_API_KEY = "k"; });

test("a city Google lists is confirmed; a partial or unknown one is not", async () => {
  gc.fetch = reply(["Sacramento, CA, USA", "Sacramento, KY, USA"]);
  assert.deepStrictEqual(await gc.confirmCity("Sacramento", "CA"), { ok: true, canonical: "Sacramento, CA, USA" });
  assert.deepStrictEqual(await gc.confirmCity("sacramento", "California"), { ok: true, canonical: "Sacramento, CA, USA" });
  assert.strictEqual((await gc.confirmCity("Sacr", "CA")).ok, false);
  gc.fetch = reply([]);
  assert.strictEqual((await gc.confirmCity("Zzzq", "CA")).ok, false);
});

test("the state must match", async () => {
  gc.fetch = reply(["Lincoln, NE, USA"]);
  assert.strictEqual((await gc.confirmCity("Lincoln", "CA")).ok, false);
});

test("Google down or not configured never blocks", async () => {
  gc.fetch = async () => { throw new Error("down"); };
  assert.strictEqual((await gc.confirmCity("Sacramento", "CA")).ok, null);
  gc.fetch = async () => ({ status: "OVER_QUERY_LIMIT" });
  assert.strictEqual((await gc.confirmCity("Sacramento", "CA")).ok, null);
  delete process.env.GOOGLE_MAPS_API_KEY;
  assert.strictEqual((await gc.confirmCity("Sacramento", "CA")).ok, null);
});

// Phase 0a: the page wrapper sends whichever account is signed in now, and only to this site's own functions.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const vm = require("vm");

test("the wrapper follows an account switch and never sends the token elsewhere", async () => {
  const store = {}; const sent = [];
  const localStorage = { getItem: (k) => store[k] ?? null, key: (i) => Object.keys(store)[i] ?? null, get length() { return Object.keys(store).length; } };
  const window = { location: { href: "https://smartstagepro.com/x.html", origin: "https://smartstagepro.com" },
    fetch: async (u, i) => { sent.push({ u, auth: new Headers(i && i.headers).get("Authorization") }); return {}; } };
  vm.runInNewContext(fs.readFileSync(__dirname + "/../ssp-api-auth.js", "utf8"), { window, localStorage, Headers, URL, Date, JSON, Promise, setTimeout, Object });
  const signIn = (t) => { store["sb-abc-auth-token"] = JSON.stringify({ access_token: t, expires_at: Date.now() / 1000 + 600 }); };
  signIn("main"); await window.fetch("/.netlify/functions/a");
  signIn("demo"); await window.fetch("/.netlify/functions/a");
  await window.fetch("https://bkt.s3.amazonaws.com/x");
  delete store["sb-abc-auth-token"]; await window.fetch("/.netlify/functions/a");
  assert.deepStrictEqual(sent.map((s) => s.auth), ["Bearer main", "Bearer demo", null, null]);
});

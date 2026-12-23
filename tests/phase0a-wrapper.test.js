// Phase 0a: the page wrapper sends whichever account is signed in now, and only to this site's own functions.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const vm = require("vm");

test("the wrapper never sends another account's token, or any token elsewhere", async () => {
  const store = {}; const sent = []; let reloads = 0;
  const localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, key: (i) => Object.keys(store)[i] ?? null, get length() { return Object.keys(store).length; } };
  const window = { location: { href: "https://smartstagepro.com/x.html", origin: "https://smartstagepro.com", reload: () => { reloads++; } },
    fetch: async (u, i) => { sent.push({ u, auth: new Headers(i && i.headers).get("Authorization") }); return {}; } };
  vm.runInNewContext(fs.readFileSync(__dirname + "/../ssp-api-auth.js", "utf8"), { window, localStorage, Headers, URL, Date, JSON, Promise, setTimeout, Object, Set, Math, String, Number, Error, AbortController, atob, console });
  const signIn = (t, id) => { store["sb-abc-auth-token"] = JSON.stringify({ access_token: t, expires_at: Date.now() / 1000 + 600, user: { id } }); };
  signIn("main", "u-main"); await window.fetch("/.netlify/functions/a");
  await window.fetch("https://bkt.s3.amazonaws.com/x");
  signIn("demo", "u-demo");
  await assert.rejects(window.fetch("/.netlify/functions/a"), (e) => e.name === "AbortError");
  await new Promise((ok) => setTimeout(ok, 5));
  assert.strictEqual(reloads, 1);
  assert.deepStrictEqual(sent.map((s) => s.auth), ["Bearer main", null]);
});


"use strict";
// Lookup and create against a fake Blobs store and a fake Supabase REST API.
const test = require("node:test");
const assert = require("node:assert");
const https = require("node:https");
const { EventEmitter } = require("node:events");
const Module = require("node:module");

const USER = "acc46528-dbf5-40f7-b1ef-781aa4493dd9";
const blobs = new Map();
const listings = [];
let inserts = 0;

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === "@netlify/blobs") return { getStore: () => ({
    get: async k => blobs.get(k) ?? null,
    set: async (k, v) => { blobs.set(k, v); },
    setJSON: async (k, v) => { blobs.set(k, JSON.stringify(v)); },
  }) };
  return origLoad.call(this, req, ...rest);
};
https.request = (opts, cb) => {
  const req = new EventEmitter();
  let body = "";
  req.write = c => { body += c; };
  req.setTimeout = () => req;
  req.destroy = () => {};
  req.end = () => {
    const url = new URL("https://x" + opts.path);
    let out = [];
    if (opts.path.startsWith("/rest/v1/listings")) {
      if (opts.method === "GET") {
        const q = url.searchParams;
        out = listings.filter(l => (!q.get("user_id") || q.get("user_id") === "eq." + USER)
          && (!q.get("project_id") || q.get("project_id") === "eq." + l.project_id)
          && (!q.get("status") || q.get("status") === "eq." + l.status)
          && (!q.get("address") || new RegExp("^" + q.get("address").replace(/^ilike\./, "").replace(/\*/g, ".*"), "i").test(l.address)));
      } else if (opts.method === "POST") {
        inserts++;
        const row = { id: "L" + inserts, created_at: new Date(2026, 11, 22, 0, inserts).toISOString(), ...JSON.parse(body) };
        listings.push(row); out = [row];
      }
    }
    const res = new EventEmitter();
    res.statusCode = 200; res.headers = {};
    cb(res);
    res.emit("data", JSON.stringify(out));
    res.emit("end");
  };
  return req;
};
process.env.SUPABASE_URL = "https://x";
process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
process.env.NETLIFY_SITE_ID = "s"; process.env.NETLIFY_ACCESS_TOKEN = "t";

const { handler } = require("../netlify/functions/project-manage.js");
const call = async (action, address) => JSON.parse((await handler({
  httpMethod: "POST", queryStringParameters: { action },
  body: JSON.stringify({ address, userId: USER, siteUrl: "https://smartstagepro.com", agentInfo: {} }),
})).body);

test("a repeat of an address in any variant reopens the first project and creates nothing", async () => {
  const first = await call("create", "2525 Demo St, Sacramento CA, CA");
  assert.strictEqual(first.created, true);
  const before = listings.length;
  for (const v of ["2525 Demo St, Sacramento, CA, USA", "2525 Demo St Sacramento, ca",
                   "2525 demo street, Sacramento, California", "2525 Demo St, Sacramento, CA"]) {
    const found = await call("lookup", v);
    assert.strictEqual(found.exists, true, v);
    assert.strictEqual(found.projectId, first.projectId, v);
    const again = await call("create", v);
    assert.strictEqual(again.created, false, v);
    assert.strictEqual(again.projectId, first.projectId, v);
  }
  assert.strictEqual(listings.length, before, "no new listing rows");
});

test("same street in another city is still a new project", async () => {
  await call("create", "123 Demo St, Rocklin, CA");
  const other = await call("create", "123 Demo St, Roseville, CA");
  assert.strictEqual(other.created, true);
  assert.strictEqual((await call("lookup", "123 Demo St Roseville, ca")).projectId, other.projectId);
  assert.strictEqual((await call("lookup", "123 Demo St, Rocklin, CA, USA")).exists, true);
});

test("a street typed with no city reopens the street-only project, as before, and creates nothing", async () => {
  const before = listings.length;
  const r = await call("create", "123 Demo St");
  assert.strictEqual(r.created, false);
  assert.strictEqual(listings.length, before);
});

test("a different agent never matches another agent's project", async () => {
  const r = await handler({ httpMethod: "POST", queryStringParameters: { action: "lookup" },
    body: JSON.stringify({ address: "2525 Demo St Sacramento, ca", userId: "someone-else" }) });
  assert.strictEqual(JSON.parse(r.body).exists, false);
});

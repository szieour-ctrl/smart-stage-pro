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
    if (opts.path.startsWith("/rest/v1/users")) out = [{ id: USER, role: "agent", team_id: "T1", brokerage_id: "B1", subscription_status: "active" }];
    if (opts.path.startsWith("/rest/v1/listings")) {
      if (opts.method === "GET") {
        const q = url.searchParams;
        const scope = q.get("or") || "";
        out = listings.filter(l => (!scope || scope.includes("user_id.eq." + l.user_id) || (l.team_id && scope.includes("team_id.eq." + l.team_id)) || (l.brokerage_id && scope.includes("brokerage_id.eq." + l.brokerage_id)))
          && (!q.get("user_id") || q.get("user_id") === "eq." + USER)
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

// Phase 0a: project-manage now requires a signed-in caller. These tests are about address matching, so they call as our own server;
// sign-in and ownership are covered in phase0a-guard.test.js.
process.env.INTERNAL_API_KEY = "test-internal-key";
const INTERNAL = { "x-internal-key": "test-internal-key" };
const { handler } = require("../netlify/functions/project-manage.js");
const call = async (action, address, extra = {}) => JSON.parse((await handler({
  httpMethod: "POST", headers: INTERNAL, queryStringParameters: { action },
  body: JSON.stringify({ address, userId: USER, siteUrl: "https://smartstagepro.com", agentInfo: {}, ...extra }),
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
  const r = await handler({ httpMethod: "POST", headers: INTERNAL, queryStringParameters: { action: "lookup" },
    body: JSON.stringify({ address: "2525 Demo St Sacramento, ca", userId: "someone-else" }) });
  assert.strictEqual(JSON.parse(r.body).exists, false);
});

test("a misspelled city asks first, creates nothing, and creates only after confirmation", async () => {
  const first = await call("create", "1515 Demo St, Rocklin, CA");
  const before = listings.length;
  const ask = await call("create", "1515 Demo St, Rockli, CA");
  assert.strictEqual(ask.similarFound, true);
  assert.strictEqual(ask.created, false);
  assert.deepStrictEqual(ask.suggestions.map(x => [x.address, x.own, x.reason]), [["1515 Demo St, Rocklin, CA", true, "similar_spelling"]]);
  assert.strictEqual(listings.length, before);
  const open = await call("lookup", ask.suggestions[0].address);
  assert.strictEqual(open.projectId, first.projectId);
  const made = await call("create", "1515 Demo St, Rockli, CA", { confirmNew: true });
  assert.strictEqual(made.created, true);
  assert.strictEqual(listings.length, before + 1);
});

test("a teammate's project is listed by address only and never opened", async () => {
  listings.push({ id: "T-L", created_at: "2026-12-01T00:00:00Z", address: "900 Team Way, Folsom, CA", project_id: "p-team",
    user_id: "teammate", team_id: "T1", status: "active" });
  const ask = await call("create", "900 Team Way, Folsom, CA");
  assert.strictEqual(ask.similarFound, true);
  assert.deepStrictEqual(ask.suggestions, [{ address: "900 Team Way, Folsom, CA", own: false, reason: "same_address" }]);
  assert.strictEqual((await call("create", "900 Team Way, Folsom, CA", { confirmNew: true })).created, true);
});

test("another team's or brokerage's project is never searched", async () => {
  listings.push({ id: "O-L", created_at: "2026-12-01T00:00:00Z", address: "700 Other Ct, Lodi, CA", project_id: "p-other",
    user_id: "stranger", team_id: "T9", brokerage_id: "B9", status: "active" });
  assert.strictEqual((await call("create", "700 Other Ct, Lodi, CA")).created, true);
});

test("Drive/Dr, Avenue/Ave, Street/St all resolve to the one project", async () => {
  await call("create", "88 Maple Dr, Folsom, CA");
  await call("create", "99 Oak Ave, Folsom, CA");
  const n = listings.length;
  for (const v of ["88 Maple Drive, Folsom, CA, USA", "88 Maple Drive Folsom, ca"]) assert.strictEqual((await call("create", v)).created, false, v);
  for (const v of ["99 Oak Avenue, Folsom, CA", "99 oak avenue folsom ca"]) assert.strictEqual((await call("create", v)).created, false, v);
  assert.strictEqual(listings.length, n);
});

test("a stale duplicate record never brings a deleted listing back; the real project opens", async () => {
  const real = await call("create", "2600 Demo St, Sacramento, CA");
  // a duplicate made the old way: its own record and listing row, then the listing row is removed
  const key = "addr_" + USER + "_" + require("node:crypto").createHash("md5").update("2600 demo st sacramento").digest("hex").slice(0, 16);
  const dupId = "szregsolo_2600demostsac_stale";
  blobs.set(key, JSON.stringify({ projectId: dupId, address: "2600 Demo St Sacramento, ca", userId: USER, images: [], complianceUrl: "x" }));
  const n = listings.length;
  const r = await handler({ httpMethod: "POST", headers: INTERNAL, queryStringParameters: { action: "lookup" },
    body: JSON.stringify({ address: "2600 Demo St Sacramento, ca", userId: USER }) });
  const found = JSON.parse(r.body);
  assert.strictEqual(found.projectId, real.projectId);
  assert.strictEqual(listings.length, n);
});

test("when the listing row spells the address differently the record is healed to it", async () => {
  const p = await call("create", "2700 Demo St, Sacramento CA, CA");
  listings.find(l => l.project_id === p.projectId).address = "2700 Demo St, Sacramento, CA";
  const found = await call("lookup", "2700 Demo St, Sacramento, CA");
  assert.strictEqual(found.address, "2700 Demo St, Sacramento, CA");
  assert.strictEqual(JSON.parse(blobs.get("pid_" + p.projectId)).address, "2700 Demo St, Sacramento, CA");
});

test("an incomplete city asks first and creates nothing; a stale record of it opens the real project", async () => {
  const real = await call("create", "3100 Demo St, Sacramento, CA");
  const n = listings.length;
  const ask = await call("create", "3100 Demo St, Sacr, CA, USA");
  assert.strictEqual(ask.similarFound, true);
  assert.strictEqual(listings.length, n);
  const made = await call("create", "3100 Demo St, Sacr, CA, USA", { confirmNew: true });
  assert.strictEqual(made.created, true);
  listings.splice(listings.findIndex(l => l.project_id === made.projectId), 1);   // listing removed
  const found = await call("lookup", "3100 Demo St, Sacr, CA, USA");
  assert.strictEqual(found.projectId, real.projectId);
  assert.strictEqual(listings.filter(l => /3100 Demo/.test(l.address)).length, 1, "nothing recreated");
});

const googleCity = require("../netlify/functions/lib/google-city");
const suggest = async (input, userId = USER) => JSON.parse((await handler({
  httpMethod: "POST", headers: INTERNAL, queryStringParameters: { action: "suggest" }, body: JSON.stringify({ input, userId }),
})).body).projects;

test("incomplete addresses never create a project, with or without confirmation", async () => {
  const n = listings.length;
  for (const bad of ["4400 Fresh St", "4400 Fresh St, Sacramento", "Fresh St, Sacramento, CA"]) {
    for (const extra of [{}, { confirmNew: true }]) {
      const r = await call("create", bad, extra);
      assert.strictEqual(r.created, false, bad);
      assert.strictEqual(r.incompleteAddress, true, bad);
    }
  }
  assert.strictEqual(listings.length, n);
});

test("a city Google does not recognize never creates a project", async () => {
  const keep = googleCity.confirmCity;
  googleCity.confirmCity = async () => ({ ok: false, canonical: null });
  try {
    const n = listings.length;
    const r = await call("create", "4500 Fresh St, Sacr, CA, USA", { confirmNew: true });
    assert.strictEqual(r.incompleteAddress, true);
    assert.strictEqual(listings.length, n);
  } finally { googleCity.confirmCity = keep; }
});

test("search as you type lists own and team projects by number or street start, nobody else's", async () => {
  await call("create", "5100 Demo Ave, Folsom, CA");
  listings.push({ id: "T2", created_at: "2026-12-01T00:00:00Z", address: "5100 Teamview Dr, Folsom, CA", project_id: "p-t2", user_id: "teammate", team_id: "T1", status: "active" });
  listings.push({ id: "S2", created_at: "2026-12-01T00:00:00Z", address: "5100 Secret Ct, Folsom, CA", project_id: "p-s2", user_id: "stranger", team_id: "T9", status: "active" });
  const byNumber = (await suggest("5100")).map(x => [x.address, x.own]);
  assert.deepStrictEqual(byNumber.sort(), [["5100 Demo Ave, Folsom, CA", true], ["5100 Teamview Dr, Folsom, CA", false]]);
  const byStreet = (await suggest("Demo A")).map(x => x.address);
  assert.ok(byStreet.includes("5100 Demo Ave, Folsom, CA"));
  assert.ok(!byStreet.some(a => /Secret/.test(a)));
  const both = await suggest("5100 Demo");
  assert.strictEqual(both[0].address, "5100 Demo Ave, Folsom, CA");
  assert.ok((await suggest("5100", "someone-else")).every(x => !x.own), "another agent never sees these as their own");
  assert.deepStrictEqual(await suggest("x"), []);
});

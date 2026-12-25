// Run with: npm test
// Agent Marketing Reel charges (Sam, Dec 24, 2026): Reel 3, second format 1, narration 3 (SSP voice) or 1 (own voice),
// Avatar 5. Charged once per project; returned when the render fails.
"use strict";
const test = require("node:test");
const assert = require("node:assert");

const U = "11111111-1111-4111-8111-111111111111", P = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const db = { agent_marketing_charges: [], agent_marketing_jobs: [] };
function fake(method, table, body, qs = "") {
  const q = new URLSearchParams(qs.replace(/^\?/, "")); const t = db[table];
  const rows = t.filter((r) => ["id", "project_id", "item", "job_id", "user_id", "state"].every((k) => !q.get(k) || String(r[k]) === q.get(k).replace(/^eq\./, "")));
  if (method === "POST") {
    if (t.some((r) => r.project_id === body.project_id && r.item === body.item)) return Promise.resolve({ status: 409, data: {} });
    t.push({ ...body }); return Promise.resolve({ status: 201, data: [body] });
  }
  if (method === "PATCH") { rows.forEach((r) => Object.assign(r, body)); return Promise.resolve({ status: 200, data: rows.map((r) => ({ ...r })) }); }
  return Promise.resolve({ status: 200, data: rows.map((r) => ({ ...r })) });
}
let balance = 100, debitDown = false;
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub("../netlify/functions/lib/marketing-profile-lib", { supabase: fake });
stub("../netlify/functions/lib/reel-quota-lib", { callDebitCredit: async (userId, cost, reason, isRefund) => {
  if (debitDown) return { status: 500, data: {} };
  if (!isRefund && balance < cost) return { status: 402, data: { code: "NO_CREDITS", balance } };
  balance += isRefund ? cost : -cost; return { status: 200, data: { balance } };
} });
const c = require("../netlify/functions/lib/agent-marketing-charge-lib");
const items = (o) => c.itemsFor({ formats: ["9x16"], voice: "ssp", lipSync: false, ...o });
const both = ["9x16", "16x9"];
const reset = () => { db.agent_marketing_charges.length = 0; db.agent_marketing_jobs.length = 0; balance = 100; debitDown = false; };
const total = async (o) => (await c.quote(P, items(o))).total;

test("prices: one format, both, own voice and Avatar", async () => {
  reset();
  assert.strictEqual(await total({}), 6);                                             // 3 + narration 3
  assert.strictEqual(await total({ voice: "custom" }), 4);                            // 3 + 1
  assert.strictEqual(await total({ formats: both }), 7);
  assert.strictEqual(await total({ formats: both, lipSync: true }), 12);
  assert.strictEqual(await total({ formats: both, voice: "custom", lipSync: true }), 10);
});

test("second format charged at confirmation is not charged or returned again", async () => {
  reset();
  await c.charge(U, P, null, ["second_format"]);
  assert.strictEqual(balance, 99);
  await c.charge(U, P, "job1", items({ formats: both }));
  assert.strictEqual(balance, 93);
  assert.strictEqual(await c.refund(U, "job1"), 6);
  assert.strictEqual(balance, 99);
});

test("a failed render is returned once; retry takes it again", async () => {
  reset();
  await c.charge(U, P, "job1", items({}));
  assert.strictEqual(await c.refund(U, "job1"), 6);
  assert.strictEqual(await c.refund(U, "job1"), 0);
  assert.strictEqual(balance, 100);
  await c.recharge(U, "job1");
  await c.recharge(U, "job1");
  assert.strictEqual(balance, 94);
});

test("a finished Reel stays paid; adding Avatar later costs only 5, returned alone if it fails", async () => {
  reset();
  await c.charge(U, P, "job1", items({}));
  await c.delivered("job1");
  assert.strictEqual(await c.refund(U, "job1"), 0);
  const r = await c.charge(U, P, "job2", items({ lipSync: true }));
  assert.strictEqual(r.images, 5);
  assert.strictEqual(await c.refund(U, "job2"), 5);
  assert.strictEqual(balance, 94);
});

test("an unsettled earlier render: finished stays paid, unfinished moves to the new render", async () => {
  reset();
  db.agent_marketing_jobs.push({ id: "job1", status: "done" });
  await c.charge(U, P, "job1", items({}));
  await c.charge(U, P, "job2", items({}));
  assert.strictEqual(balance, 94);
  assert.strictEqual(await c.refund(U, "job2"), 0);

  reset();
  db.agent_marketing_jobs.push({ id: "job1", status: "error" });
  await c.charge(U, P, "job1", items({}));
  await c.charge(U, P, "job2", items({}));
  assert.strictEqual(balance, 94);
  assert.strictEqual(await c.refund(U, "job2"), 6);
  assert.strictEqual(balance, 100);
});

test("not enough Images charges nothing and can be tried again", async () => {
  reset(); balance = 5;
  const r = await c.charge(U, P, "job1", items({}));
  assert.deepStrictEqual([r.ok, r.status, r.required, balance], [false, 402, 6, 5]);
  assert.strictEqual(await total({}), 6);
  balance = 6;
  assert.strictEqual((await c.charge(U, P, "job2", items({}))).ok, true);
  assert.strictEqual(balance, 0);
});

test("a refund that cannot be written is tried again later", async () => {
  reset();
  await c.charge(U, P, "job1", items({}));
  debitDown = true;
  assert.strictEqual(await c.refund(U, "job1"), 0);
  debitDown = false;
  assert.strictEqual(await c.refund(U, "job1"), 6);
});

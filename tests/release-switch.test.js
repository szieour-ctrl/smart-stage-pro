const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const { isReleased } = require("../netlify/functions/lib/release-switch");

test("a feature is released only when its row says live; anything unreadable is not released", async () => {
  let answer = [200, []];
  const server = http.createServer((req, res) => { res.statusCode = answer[0]; res.end(JSON.stringify(answer[1])); });
  await new Promise((r) => server.listen(0, r));
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  try {
    for (const [status, body, expected] of [
      [200, [{ state: "live" }], true], [200, [{ state: "demo" }], false], [200, [], false], [404, { message: "no table" }, false],
    ]) {
      answer = [status, body];
      assert.strictEqual(await isReleased("ai_motion_3s"), expected);
    }
    answer = [200, [{ state: "live" }]];
    assert.strictEqual(await isReleased("not_a_feature"), false);
  } finally { server.close(); }
});

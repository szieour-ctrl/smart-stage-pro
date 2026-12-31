const test = require("node:test");
const assert = require("node:assert");
const src = require("fs").readFileSync(require("path").join(__dirname, "../netlify/functions/video-job.js"), "utf8");

// PostgREST refuses a bulk insert unless every row has the same keys ("All object keys must match").
test("video frame rows keep the same keys when only some photos are saved library photos", () => {
  const lines = src.split("\n").filter((l) => l.includes("asset_id: f.assetId"));
  assert.strictEqual(lines.length, 2, "create and re-generate both write asset_id");
  for (const line of lines) {
    const row = new Function("frames", "f", `return { ${line.split("//")[0]} };`);
    const frames = [{ assetId: "a1" }, {}];
    assert.deepStrictEqual(frames.map((f) => Object.keys(row(frames, f))), [["asset_id"], ["asset_id"]]);
    assert.deepStrictEqual(Object.keys(row([{}], {})), []);
  }
});

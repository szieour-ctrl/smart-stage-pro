// A picture already shown with <img> is cached without the cross-origin header, so a download must go back to storage.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

for (const file of ["ssp-ux.js", "ssp-ux-library.js"]) {
  test(`${file}: image downloads bypass the cached display copy`, () => {
    const src = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.match(src, /fetch\((url|it\.url), \{ cache: 'reload' \}\)/);
  });
}

test("UX scripts parse", () => {
  for (const file of ["ssp-ux.js", "ssp-ux-library.js"]) new Function(fs.readFileSync(path.join(__dirname, "..", file), "utf8"));
});

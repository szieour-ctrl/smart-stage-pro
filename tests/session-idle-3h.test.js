const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
test('idle limit is 3 hours and a staging poll counts as activity', () => {
  assert.match(html, /const IDLE_LIMIT_MS = 3 \* 60 \* 60 \* 1000;/);
  assert.doesNotMatch(html, /const IDLE_LIMIT_MS = 2 \*/);
  assert.match(html, /await new Promise\(r => setTimeout\(r, 1500\)\);\n    _markActivity\(\);/);
  assert.match(html, /IDLE_LIMIT_MS\) \{/);
});

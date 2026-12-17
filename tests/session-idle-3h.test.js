const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
test('idle limit is 3 hours and a staging poll counts as activity', () => {
  assert.match(html, /const IDLE_LIMIT_MS = 3 \* 60 \* 60 \* 1000;/);
  assert.doesNotMatch(html, /const IDLE_LIMIT_MS = 2 \*/);
  assert.match(html, /await new Promise\(r => setTimeout\(r, 1500\)\);\n    _markActivity\(\);/);
  assert.match(html, /IDLE_LIMIT_MS\) \{/);
});

test('activity and wake events renew the sign-in (Dec 16)', () => {
  assert.match(html, /function renewSessionNow\(\)/);
  assert.match(html, /if \(_currentUser && now - _lastRenewCheckAt > 15000\) \{ _lastRenewCheckAt = now; renewSessionIfDue\(\); \}/);
  assert.match(html, /\['focus', 'pageshow', 'online'\]\.forEach/);
  assert.match(html, /SESSION_RENEW_WINDOW_MS = 10 \* 60 \* 1000/);
  assert.doesNotMatch(html, /exp - Date\.now\(\) > 5 \* 60 \* 1000/);
});

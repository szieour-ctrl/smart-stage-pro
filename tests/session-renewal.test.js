const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('index.html');
const body = (name) => { const i = html.indexOf(name); assert.ok(i > 0, name); return html.slice(i, html.indexOf('\n}', i)); };

test('the auth listener never awaits (the Dec 22 deadlock)', () => {
  assert.doesNotMatch(html, /onAuthStateChange\(\s*async/);
  assert.match(html, /onAuthStateChange\(\(event, session\) => \{ setTimeout\(\(\) => handleAuthEvent\(event, session\), 0\); \}\);/);
});
test('a lapsed token never signs the subscriber out or clears work', () => {
  for (const f of ['function requireLiveSession()', 'function billingJwtOrSignOut()']) assert.doesNotMatch(body(f), /signOut\(\)|resetSession\(\)/, f);
  assert.match(html, /signOut\(\{ keepWork: true \}\);/);
});
test('every signed-in page loads the shared renewal', () => {
  for (const f of ['index.html', 'gallery.html', 'build-video-demo.html', 'agent-marketing.html']) assert.match(read(f), /<script src="\/ssp-api-auth\.js"><\/script>/, f);
});

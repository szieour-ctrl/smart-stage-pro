const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
test('Evaluation checkbox is read before the selector modal is closed', () => {
  const i = html.indexOf("genBtn.onclick = async () => {");
  const body = html.slice(i, html.indexOf('};', i));
  const read = body.indexOf("getElementById('hero-eval-all')");
  const close = body.indexOf('\n    closeModal();');
  assert.ok(read > -1 && close > -1, 'both present');
  assert.ok(read < close, 'checkbox must be read before closeModal()');
});

// Sign-out leaves nothing subscriber-specific on the public landing page (Dec 22, 2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const hero = fs.readFileSync(path.join(root, 'hero-sub.js'), 'utf8');

const block = html.slice(html.indexOf('const SUBSCRIBER_NOTICES'), html.indexOf('function hideAppUI()'));
function el(id) {
  const attrs = {};
  return { id, style: { display: 'flex' }, gone: false, remove() { this.gone = true; },
    hasAttribute: (k) => k in attrs, getAttribute: (k) => attrs[k], setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; } };
}
function run() {
  const notices = [el('hs-recovered'), el('dashboard-page')], dialogs = [el('hs-gallery'), el('overage-modal')];
  const toast = { textContent: '3027 Example Ct saved', className: 'show' };
  const cleared = [];
  const sandbox = { HeroSub: { clear: (k) => cleared.push(k) }, document: {
    getElementById: (id) => (id === 'toast' ? toast : null),
    querySelectorAll: (sel) => (sel.startsWith('#hs-recovered') ? notices : sel === '[data-ssp-held]' ? dialogs.filter((d) => d.hasAttribute('data-ssp-held')) : dialogs).filter((e) => !e.gone),
  } };
  vm.createContext(sandbox);
  vm.runInContext(block + '\nthis.clearSubscriberUI = clearSubscriberUI; this.restore = restoreHeldDialogs; this.NOTICES = SUBSCRIBER_NOTICES;', sandbox);
  return { sandbox, notices, dialogs, toast, cleared };
}

test('Sign Out removes subscriber notices, pages, dialogs and the last message', () => {
  const t = run();
  t.sandbox.clearSubscriberUI(false);
  assert.ok([...t.notices, ...t.dialogs].every((e) => e.gone));
  assert.strictEqual(t.toast.textContent, '');
  assert.deepStrictEqual(t.cleared, [false]);
  assert.match(t.sandbox.NOTICES, /#hs-recovered/);
});

test('idle sign-out removes notices, hides open dialogs, and brings them back for the same account', () => {
  const t = run();
  t.sandbox.clearSubscriberUI(true);
  t.sandbox.clearSubscriberUI(true); // the SIGNED_OUT event runs it a second time
  assert.ok(t.notices.every((e) => e.gone));
  assert.ok(t.dialogs.every((e) => !e.gone && e.style.display === 'none'));
  t.sandbox.restore();
  assert.ok(t.dialogs.every((e) => e.style.display === 'flex'));
});

test('both sign-out paths clear, and returning restores', () => {
  assert.match(html, /hideAppUI\(\);\n\s+clearSubscriberUI\(keepWork\);/);
  assert.match(html, /clearSubscriberUI\(why !== 'user' && !!_heldWork\);/);
  assert.match(html, /showStep\(held \? held\.step : 'step-property'\);\n\s+restoreHeldDialogs\(\);/);
});

test('a Hero Shot recovery still loading at sign-out cannot put its notice back', () => {
  assert.match(hero, /function clear\(keepWork\) \{\n\s+recoverEpoch\+\+/);
  assert.match(hero, /await post\('recover'[^\n]*\n\s+if \(epoch !== recoverEpoch\) return \[\];/);
});

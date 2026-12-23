// The sign-in helper run for real against a fake browser: identity binding, late refreshes and retry safety.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'ssp-api-auth.js'), 'utf8');
const KEY = 'sb-proj-auth-token';
const jwt = (o) => 'h.' + Buffer.from(JSON.stringify(o)).toString('base64url') + '.s';
const now = () => Math.floor(Date.now() / 1000);
let serial = 0;
function session(user, sid, secs = 3600) {
  const exp = now() + secs;
  return { access_token: jwt({ sub: user, session_id: sid, exp, n: ++serial }), refresh_token: 'r' + serial, expires_at: exp, user: { id: user } };
}
const deferred = () => { let resolve; const promise = new Promise((ok) => { resolve = ok; }); return { promise, resolve }; };
const tick = () => new Promise((ok) => setTimeout(ok, 5));

function page(initial, server) {
  const data = new Map(); if (initial) data.set(KEY, JSON.stringify(initial));
  const localStorage = { get length() { return data.size; }, key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
  const calls = []; const listeners = {}; const state = { reloads: 0, banner: 0, toast: 0 };
  const window = {
    location: { href: 'https://app.test/', origin: 'https://app.test', reload: () => { state.reloads++; } },
    sspPublicConfig: () => ({ env: 'production', projectRef: 'proj', supabaseUrl: 'https://sb.test', supabaseAnonKey: 'anon' }),
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); },
    showSessionBanner: () => { state.banner++; }, showToast: () => { state.toast++; },
    fetch: async (url, init = {}) => {
      const auth = new Headers(init.headers).get('Authorization');
      const call = { url: String(url), method: init.method || 'GET', auth, signal: init.signal };
      calls.push(call); return server(call, calls);
    },
  };
  vm.runInNewContext(SRC, { window, localStorage, console: { warn() {} }, Headers, AbortController, URL, atob, setTimeout, Object, Promise, Set, JSON, Date, Math, String, Number, Error });
  // Another tab writes the stored session.
  const otherTab = (s) => {
    const oldValue = data.get(KEY) ?? null;
    // What the other tab's own helper leaves behind: the replaced sign-in marked as over, then the new one.
    const before = oldValue && JSON.parse(oldValue);
    if (before) data.set('ssp_ended_sessions', JSON.stringify([JSON.parse(Buffer.from(before.access_token.split('.')[1], 'base64url')).session_id]));
    if (s) data.set(KEY, JSON.stringify(s)); else data.delete(KEY);
    (listeners.storage || []).forEach((f) => f({ key: KEY, oldValue, newValue: s ? JSON.stringify(s) : null }));
  };
  // Same, but before this tab has been told (no storage event yet).
  const silentSwap = (s) => data.set(KEY, JSON.stringify(s));
  const stored = () => JSON.parse(data.get(KEY) || 'null');
  return { window, calls, state, otherTab, silentSwap, stored, data, fn: (n, init) => window.fetch('/.netlify/functions/' + n, init) };
}
const res = (status, body) => ({ status, ok: status < 300, json: async () => body || {} });
const fnCalls = (p) => p.calls.filter((c) => c.url.includes('/.netlify/functions/'));
const isAbort = (e) => e.name === 'AbortError';

test('account switch while A is waiting: A is never repeated with B\'s token', async () => {
  const A = session('A', 's1'), B = session('B', 's2'); const gate = deferred();
  const p = page(A, (c) => (c.url.includes('media-gallery') ? gate.promise : res(200)));
  const req = p.fn('media-gallery');
  await tick(); p.otherTab(B); gate.resolve(res(401));
  await assert.rejects(req, isAbort); await tick();
  assert.equal(fnCalls(p).length, 1);
  assert.ok(fnCalls(p).every((c) => c.auth !== 'Bearer ' + B.access_token));
  assert.equal(p.state.reloads, 1);
});
test('the same when B\'s sign-in is stored but this tab has not been told yet', async () => {
  const A = session('A', 's1'), B = session('B', 's2'); const gate = deferred();
  const p = page(A, () => gate.promise);
  const req = p.fn('media-gallery'); await tick(); p.silentSwap(B); gate.resolve(res(401));
  await assert.rejects(req, isAbort);
  assert.equal(fnCalls(p).length, 1);
});
test('account switches during renewal: no repeat, and A\'s refresh does not overwrite B', async () => {
  const A = session('A', 's1'), B = session('B', 's2'), A2 = session('A', 's1'); const refresh = deferred();
  const p = page(A, (c) => (c.url.includes('grant_type') ? refresh.promise : res(401)));
  const req = p.fn('media-gallery'); await tick(); p.otherTab(B); refresh.resolve(res(200, A2));
  await assert.rejects(req, isAbort);
  assert.equal(fnCalls(p).length, 1);
  assert.equal(p.stored().access_token, B.access_token);
});
test('outstanding requests are cancelled when the account changes, and nothing more is sent', async () => {
  const p = page(session('A', 's1'), () => new Promise(() => {}));
  p.fn('stage-openai', { method: 'POST' }); await tick();
  p.otherTab(session('B', 's2'));
  assert.equal(fnCalls(p)[0].signal.aborted, true);
  await assert.rejects(p.fn('debit-credit', { method: 'POST' }), isAbort);
  assert.equal(fnCalls(p).length, 1);
});
test('a request built with another account\'s token is never sent', async () => {
  const p = page(session('A', 's1'), () => res(200));
  await assert.rejects(p.fn('debit-credit', { method: 'POST', headers: { Authorization: 'Bearer ' + session('B', 's2').access_token } }), isAbort);
  assert.equal(p.calls.length, 0);
});
test('a delayed refresh response cannot restore a signed-out sign-in', async () => {
  const A = session('A', 's1', -10); const refresh = deferred();
  const p = page(A, () => refresh.promise);
  const renewing = p.window.sspAuth.renew(60000); await tick();
  p.window.sspAuth.release(); p.window.sspAuth.endStored(); p.data.delete(KEY);
  refresh.resolve(res(200, session('A', 's1')));
  assert.equal(await renewing, null);
  assert.equal(p.stored(), null);
});
test('a late library write cannot restore a signed-out or replaced sign-in', () => {
  const A = session('A', 's1'); const p = page(A, () => res(200)); const store = p.window.sspAuth.storage;
  store.removeItem(KEY); store.setItem(KEY, JSON.stringify(session('A', 's1')));
  assert.equal(p.stored(), null);
  const q = page(session('A', 's3'), () => res(200)); const B = session('B', 's4');
  q.window.sspAuth.storage.setItem(KEY, JSON.stringify(B));
  q.window.sspAuth.storage.setItem(KEY, JSON.stringify(session('A', 's3')));
  assert.equal(q.stored().access_token, B.access_token);
});
test('signing in again after sign-out works', () => {
  const p = page(session('A', 's1'), () => res(200)); const next = session('A', 's9');
  p.window.sspAuth.release(); p.window.sspAuth.storage.removeItem(KEY);
  p.window.sspAuth.storage.setItem(KEY, JSON.stringify(next));
  assert.equal(p.stored().access_token, next.access_token);
  assert.equal(p.state.reloads, 0);
});
test('a refused charge or generation request is not re-sent', async () => {
  for (const n of ['debit-credit', 'stage-openai', 'stage-image-start', 'video-job', 'reel-render', 'hero-order', 'upscale-image']) {
    const p = page(session('A', 's1'), (c) => (c.url.includes('grant_type') ? res(200, session('A', 's1')) : res(401)));
    const r = await p.fn(n, { method: 'POST', body: '{}' });
    assert.equal(r.status, 401, n); assert.equal(fnCalls(p).length, 1, n); assert.equal(p.state.toast, 1, n);
  }
});
test('an unlisted GET is not re-sent either', async () => {
  const p = page(session('A', 's1'), (c) => (c.url.includes('grant_type') ? res(200, session('A', 's1')) : res(401)));
  await p.fn('video-job?jobId=1');
  assert.equal(fnCalls(p).length, 1);
});
test('a listed read is repeated once, with the same account\'s renewed token', async () => {
  const A = session('A', 's1'), A2 = session('A', 's1');
  const p = page(A, (c) => (c.url.includes('grant_type') ? res(200, A2) : res(c.auth === 'Bearer ' + A2.access_token ? 200 : 401)));
  assert.equal((await p.fn('media-gallery')).status, 200);
  assert.deepEqual(fnCalls(p).map((c) => c.auth), ['Bearer ' + A.access_token, 'Bearer ' + A2.access_token]);
});
test('a lapsed token is replaced before a charge request is sent', async () => {
  const A = session('A', 's1', -10), A2 = session('A', 's1');
  const p = page(A, (c) => (c.url.includes('grant_type') ? res(200, A2) : res(200)));
  await p.fn('debit-credit', { method: 'POST', headers: { Authorization: 'Bearer ' + A.access_token } });
  assert.deepEqual(fnCalls(p).map((c) => c.auth), ['Bearer ' + A2.access_token]);
});
test('every listed repeatable function answers GET without creating or charging', () => {
  const listed = JSON.parse(SRC.match(/SAFE_TO_REPEAT = (\[[^\]]*\])/)[1]);
  for (const n of listed) assert.ok(fs.existsSync(path.join(__dirname, '..', 'netlify/functions', n + '.js')), n);
  for (const n of listed) assert.doesNotMatch(n, /stage|debit|render|job|order|upscale|generate|upload/, n);
});

// UX-001 Phase 5 refinements: My Projects, My Reels, Research Library (Dec 24, 2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const lib = require('../netlify/functions/lib/agent-marketing-reels-lib');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const row = (id, x) => ({ id, template: 'local_market_insider', title: null, created_at: '2026-01-01', hidden_at: null, ...x });
const job = (id, at, x) => ({ id: 'j-' + id + at, project_id: id, status: 'done', updated_at: at, created_at: at, formats: ['9x16'], result: { keys: { '9x16': 'smart-stage-reel-drafts/x/' + id } }, ...x });
const label = t => (t === 'meet_your_agent' ? 'Meet Your Agent' : 'Other');
const rows = [
  row('m', { market: 'Roseville' }), row('e', { topicKind: 'local_events', market: 'Lincoln' }), row('h', { hidden_at: '2026-02-02' }),
  row('a', { template: 'meet_your_agent', title: 'First', series_root_project_id: null, latestDone: true }),
  row('b', { template: 'meet_your_agent', title: 'Second', created_at: '2026-02-01', series_root_project_id: 'a', source_project_id: 'a' }),
  row('s', { template: 'why_list_with_me', title: 'Solo pricing', series_root_project_id: null }),
];
const done = lib.finishedJobs([job('m', '2026-03-01'), job('e', '2026-03-05'), job('h', '2026-03-09'), job('a', '2026-03-02'), job('b', '2026-03-07'), job('s', '2026-03-03'), job('m', '2026-03-04', { id: 'newer' }), job('q', '2026-03-01', { status: 'error' })]);
const all = lib.entries(rows, done, rows, label);

test('finished Reels are grouped by series, newest first, with hidden ones left out', () => {
  assert.strictEqual(done.m.id, 'newer');
  assert.deepStrictEqual(all.map(e => e.type === 'series' ? 'series:' + e.rootId : e.item.id), ['series:a', 'e', 'm', 's']);
  assert.deepStrictEqual(all[0].episodes.map(i => [i.id, i.series.episode, i.followup]), [['a', 1, true], ['b', 2, false]]);
});

test('search, categories and paging cover the whole collection', () => {
  const p = lib.page(all, { view: 'all', limit: 2 });
  assert.deepStrictEqual([p.total, p.nextOffset, p.counts.all, p.counts.market, p.counts.events, p.counts.branding], [4, 2, 5, 1, 1, 3]);
  assert.strictEqual(lib.page(all, { view: 'all', offset: 2, limit: 2 }).nextOffset, null);
  assert.deepStrictEqual(lib.page(all, { view: 'market', q: 'rose' }).entries.map(e => e.item.id), ['m']);
  assert.strictEqual(lib.page(all, { view: 'events' }).entries.length, 1);
  assert.strictEqual(lib.page(all, { q: 'second' }).entries[0].type, 'series');
  const many = Array.from({ length: 130 }, (_, i) => row('p' + i, { market: i === 129 ? 'Auburn' : 'Roseville' }));
  const big = lib.entries(many, lib.finishedJobs(many.map((r, i) => job(r.id, '2026-04-' + String(100000 - i)))), many, label);
  assert.strictEqual(lib.page(big, { q: 'auburn' }).total, 1);
});

test('a Download is offered only when the file is there', async () => {
  const item = { keys: ['k'], completedAt: new Date().toISOString() }, old = { keys: ['k'], completedAt: '2026-01-01T00:00:00Z' };
  const fail = name => async () => { throw Object.assign(new Error(name), { name }); };
  assert.strictEqual(await lib.available(old, async () => {}), true);
  assert.strictEqual(await lib.available(item, fail('NotFound')), false);
  assert.strictEqual(await lib.available(item, fail('AccessDenied')), true);
  assert.strictEqual(await lib.available(old, fail('AccessDenied')), false);
  assert.strictEqual(await lib.available({ keys: [], completedAt: item.completedAt }, async () => {}), false);
});

test('a Local Event started from its own button is listed as one before a topic is chosen', () => {
  assert.strictEqual(lib.categoryOf(row('x', { contentKind: 'local_events' })), 'events');
  assert.strictEqual(lib.categoryOf(row('x', { contentKind: 'local_events', topicKind: 'market_update' })), 'market');
});

test('the new screens are behind the same demo switch and reuse the page\'s own actions', () => {
  const js = read('am-workspace.js'), studio = read('am-studio.js'), page = read('agent-marketing.html');
  assert.match(studio, /root\.amWorkspace\.enable\(\)/);
  assert.match(page, /window\.amWorkspace && window\.amWorkspace\.on\(\)\) return window\.amWorkspace\.projects\(\)/);
  ['New Market Update', 'New Local Event', 'New Agent Branding Reel', 'My Projects', 'My Reels', 'Research Library', 'My Photos', 'My Voice'].forEach(t => assert.ok(js.includes(t), t));
  assert.doesNotMatch(js, /openai|anthropic|claude|gpt-|kling|elevenlabs/i);
});

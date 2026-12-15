// Hero Shot remediation (Dec 13, 2026): framing geometry, duplicate labelling, TV rule,
// draft validation parsing, and guarantees on the Hero Shot code paths.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const F = require('../hero-framing');
const { TV_SCREEN_RULE, withTvRule } = require('../netlify/functions/lib/tv-screen-rule');
const { parseVerdict, qaRecord, handler: validateHandler } = require('../netlify/functions/validate-hero-shot');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const W = 1499, H = 999;
const exact32 = (box, w, h) => { const p = F.toPixels(box, w, h); assert.strictEqual(p.w * 2, p.h * 3); 
  assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= w && p.y + p.h <= h, JSON.stringify(p)); return p; };
const B = (x, y, w, h) => ({ x, y, w, h });

// Vision boxes recorded for 1515 Demo St (family room).
const DEMO = { 3: B(.3, .2, .35, .65), 4: B(.6, .1, .4, .75), 7: B(.22, .4, .2, .45) };

test('1515 Demo St shots 3, 4 and 7: whole subject inside an exact 3:2 capture', () => {
  for (const box of Object.values(DEMO)) {
    const c = F.computeCapture({ bbox: box }, W, H);
    exact32(c.box, W, H);
    assert.ok(c.subjectFits && F.contains(c.box, box, W, H));
  }
});

test('subjects on every edge and corner stay whole and inside the image', () => {
  for (const s of [B(0, 0, .2, .3), B(.8, 0, .2, .3), B(0, .7, .2, .3), B(.8, .7, .2, .3), B(.9, .2, .1, .6), B(0, .4, 1, .1)]) {
    const c = F.computeCapture({ subject_bbox: s }, W, H);
    exact32(c.box, W, H);
    assert.ok(F.contains(c.box, s, W, H), JSON.stringify(s));
  }
});

test('portrait, panoramic, tiny and odd-sized sources', () => {
  for (const [w, h] of [[999, 1499], [3000, 800], [1000, 1000], [301, 199], [4032, 3024]]) {
    const c = F.computeCapture({ bbox: B(.4, .4, .2, .2) }, w, h);
    exact32(c.box, w, h);
    assert.ok(c.subjectFits, `${w}x${h}`);
  }
});

test('a subject that cannot fit 3:2 is reported and centred on the focal point', () => {
  const c = F.computeCapture({ subject_bbox: B(.4, 0, .2, 1), focal_point: { x: .5, y: .8 } }, 999, 1499);
  const p = exact32(c.box, 999, 1499);
  assert.strictEqual(c.subjectFits, false);
  assert.ok(p.y + p.h / 2 > 1499 / 2);
});

test('context is kept when close to the subject and dropped when it would swamp it', () => {
  const subject = B(.4, .4, .2, .2);
  const near = F.computeCapture({ subject_bbox: subject, context_bbox: B(.36, .37, .28, .26) }, W, H);
  assert.strictEqual(near.contextFits, true);
  const huge = F.computeCapture({ subject_bbox: subject, context_bbox: B(0, 0, 1, 1) }, W, H);
  assert.ok(huge.box.w < .5 && huge.subjectFits);
});

test('manual move, resize and zoom stay exact 3:2 inside the image', () => {
  let box = F.computeCapture({ bbox: DEMO[3] }, W, H).box;
  for (const step of [b => F.moveBox(b, 5000, -5000, W, H), b => F.resizeBox(b, 10, W, H),
    b => F.setZoom(b, 2.2, W, H), b => F.resizeBox(b, 99999, W, H, 0, 0), b => F.setZoom(b, 999, W, H)]) {
    box = step(box);
    exact32(box, W, H);
  }
});

const shot = (id, key, subject, capture) => ({ id, subject_key: key, subject_bbox: subject, capture });

test('similar needs same subject AND same frame; overlap alone never counts', () => {
  const s = B(.3, .3, .2, .2), frame = B(.2, .2, .5, .5);
  assert.deepStrictEqual(F.findSimilar([shot(1, 'fireplace', s, frame), shot(2, 'fireplace', s, frame)]), { 2: 1 });
  // overlapping frames, different subject: not the same photograph
  assert.deepStrictEqual(F.findSimilar([shot(1, 'fireplace', s, frame), shot(2, 'sofa', B(.55, .5, .1, .1), B(.3, .3, .5, .5))]), {});
  // same subject, wide versus detail
  assert.deepStrictEqual(F.findSimilar([shot(1, 'fireplace', s, B(0, 0, 1, 1)), shot(2, 'fireplace', s, B(.3, .3, .3, .3))]), {});
  // near-identical frames are the same photograph even with different labels
  assert.deepStrictEqual(F.findSimilar([shot(1, 'fireplace', s, frame), shot(2, 'sofa', B(.55, .5, .1, .1), B(.21, .21, .5, .5))]), { 2: 1 });
  // contained frames (old shots 3 and 5 overlapped about 40%)
  assert.deepStrictEqual(F.findSimilar([shot(3, 'fireplace', DEMO[3], B(.30, .35, .35, .35)), shot(5, 'seating', B(.15, .35, .55, .55), B(.15, .35, .55, .55))]), {});
});

test('TV rule: new screens off, existing screens preserved, appended to every staging job', () => {
  assert.match(TV_SCREEN_RULE, /newly add must be powered off/);
  assert.match(TV_SCREEN_RULE, /already visible in the source photograph must keep its screen/);
  assert.ok(withTvRule('Stage it.').startsWith('Stage it.'));
  const src = fs.readFileSync(path.join(__dirname, '../netlify/functions/stage-openai.js'), 'utf8');
  assert.match(src, /stagingPrompt: withTvRule\(prompt, kind\)/);
  assert.strictEqual(withTvRule('x', 'hero'), 'x'); // Hero Shot prompt is header + one line, no television wording
  assert.match(src, /const DEFAULT_INPUT_DIM = 768;/);
});

test('Hero Shot never receives the staging header; every other job is unchanged', () => {
  const read = n => fs.readFileSync(path.join(__dirname, '../netlify/functions', n), 'utf8');
  const staging = read('stage-openai-background.js'), hero = read('hero-openai-background.js');
  assert.doesNotMatch(hero, /Stage furniture|virtual staging assistant|adds furniture/i);
  assert.match(hero, /This is not a staging or decorating task/);
  assert.match(hero, /HERO_HEADER \+ prompt/);
  assert.match(staging, /Stage furniture and decor ONLY/);
  // identical apart from the header
  const code = s => (s.slice(s.indexOf('const https'), s.search(/(\/\/[^\n]*\n)*const (AB723|HERO)_HEADER/)) +
    s.slice(s.indexOf('function buildOpenAIMultipart'))).replace(/(AB723|HERO)_HEADER \+/, 'HEADER +').replace(/\/\/[^\n]*\n/g, '').replace(/\s+/g, ' ');
  // the admin-only minimal-header branch (Dec 15, 2026) is the only other difference
  const minimalBranch = /const minimal = [^;]*; const wrappedPrompt = minimal \? [^:]*: /;
  assert.strictEqual(code(hero).replace(minimalBranch, 'const wrappedPrompt = '), code(staging));
  assert.match(read('stage-openai.js'), /payload\.kind === "hero"\s*\? `[^`]*hero-openai-background`\s*: `[^`]*stage-openai-background`/);
});

test('input-size dry run starts no job and gives 768 without an admin sign-in', async () => {
  const { handler } = require('../netlify/functions/stage-openai');
  const res = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ dryRun: true, ctx: { kind: 'hero', inputDim: 1024 } }) });
  assert.deepStrictEqual(JSON.parse(res.body), { dryRun: true, inputDim: 768, admin: false });
});

test('validation verdicts', () => {
  const ok = { subject_present: true, subject_prominent: true, architecture_preserved: true, no_obvious_defects: true, composition_sound: true, issues: [] };
  assert.strictEqual(parseVerdict(JSON.stringify(ok)).passed, true);
  const bad = parseVerdict('```json\n' + JSON.stringify({ ...ok, architecture_preserved: false, issues: ['A window was added.'] }) + '\n```');
  assert.deepStrictEqual([bad.passed, bad.failed], [false, ['architecture_preserved']]);
  assert.strictEqual(parseVerdict('looks good'), null);
  assert.strictEqual(parseVerdict('{"subject_present":true}'), null);
});

test('QA record marks automatic versus adjusted shots and keeps only known fields', () => {
  const verdict = { passed: false, failed: ['composition_sound'], issues: ['Cut at the edge.'] };
  const row = qaRecord(verdict, { rule: 'R11', adjusted: false, cropWidth: 756, extra: 'x' });
  assert.deepStrictEqual([row.adjusted, row.cropWidth, row.failed, 'extra' in row], [false, 756, ['composition_sound'], false]);
});

test('hero draft instructions: the header says not a staging task, the one-line prompt says duplicate exactly', () => {
  const draft = fn("async function generateDraftCollage", "function openHeroShotPreview");
  assert.match(draft, /Duplicate this image exactly\./);
  assert.doesNotMatch(draft, /ct\.lens_feel|ct\.camera_angle|ct\.composition/);
  assert.match(fs.readFileSync(path.join(__dirname, '../netlify/functions/hero-openai-background.js'), 'utf8'), /This is not a staging or decorating task/);
});

test('validation requires a signed-in user', async () => {
  const res = await validateHandler({ httpMethod: 'POST', headers: {}, body: '{}' });
  assert.strictEqual(res.statusCode, 401);
});

const fn = (name, until) => html.slice(html.indexOf(name), html.indexOf(until, html.indexOf(name)));

test('refine dialog and validation cannot spend credits or generate', () => {
  const dialog = fs.readFileSync(path.join(__dirname, '../hero-refine.js'), 'utf8');
  assert.doesNotMatch(dialog, /fetch\(|debit-credit|callStageAPI/);
  const check = fn('async function validateHeroDraft', 'function refineAndRetryHeroShot');
  assert.doesNotMatch(check, /debit-credit|callStageAPI|generateDraftCollage/);
});

test('credit accounting unchanged: one per draft batch, one per final', () => {
  assert.strictEqual((html.match(/reason: 'hero_shot_draft_batch'/g) || []).length, 1);
  assert.strictEqual((html.match(/reason: 'hero_shot_final'/g) || []).length, 1);
  assert.match(html, /cost: 1, reason: 'hero_shot_draft_batch'/);
});

test('disclosure and compliance steps are still on the final path', () => {
  const final = fn('async function generateHeroShotFinal', 'async function attachHeroShotToProject');
  assert.match(final, /applyVirtuallyStagedBadge/);
  assert.match(final, /applyDigitallyEnhancedBadge/);
  assert.match(final, /attachHeroShotToProject/);
  assert.match(fn('async function attachHeroShotToProject', 'function retryHeroShotComplianceAttach'), /originalUrl: orig\?\.originalUrl/);
});

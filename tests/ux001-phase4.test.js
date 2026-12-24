// UX-001 Phase 4: the 30-scene limit agrees between browser and server, and the new screens stay behind the account switch.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('client and server allow the same number of Listing Video scenes', () => {
  const server = Number(/const MAX_FRAMES_PER_JOB = (\d+)/.exec(read('netlify/functions/video-job.js'))[1]);
  const client = Number(/const SCENE_LIMIT = (\d+)/.exec(read('ssp-video.js'))[1]);
  assert.strictEqual(server, 30);
  assert.strictEqual(client, server);
  assert.match(read('build-video-demo.html'), /let MAX_FRAMES = 20;/); // accounts without the switch keep their screen
});

test('auto selection has room to answer for 30 photos', () => {
  assert.ok(Number(/const MAX_TOKENS = (\d+)/.exec(read('netlify/functions/autoSelect.js'))[1]) >= 300 * 30);
});

test('new video screens switch on only for the ux001 account flag', () => {
  const js = read('ssp-video.js');
  assert.match(js, /app_metadata\.ux001 === true/);
  assert.match(js, /if \(await allowed\(\)\) enable\(\)/);
  assert.strictEqual(js.split('MAX_FRAMES = SCENE_LIMIT').length, 2);
});

test('the new screens name no AI vendor', () => {
  assert.doesNotMatch(read('ssp-video.js') + read('ssp-video.css'), /\b(OpenAI|Anthropic|Claude|Kling|ElevenLabs|HeyGen|Replicate|Suno)\b/);
});

test('a Smart Corrected photo is marked so the picker can keep its original private', () => {
  const { inventoryFramesFrom, stagedFramesFrom } = require('../netlify/functions/lib/listing-frames');
  const out = inventoryFramesFrom([{ asset_id: 'o', kind: 'camera_ready' }, { asset_id: 'c', kind: 'camera_ready', parent_asset_id: 'o' }],
    { o: { nativeUrl: 'https://x/o.jpg' }, c: { nativeUrl: 'https://x/c.jpg' } });
  assert.deepStrictEqual(out.map(f => [f.assetId, !!f.corrected, f.parentAssetId || null]), [['o', false, null], ['c', true, 'o']]);
  const [hero] = stagedFramesFrom([{ id: 'h', is_hero_shot: true, source_asset_id: 'c' }], new Set(), {});
  assert.strictEqual(hero.sourceAssetId, 'c');
  assert.ok(!('sourceAssetId' in stagedFramesFrom([{ id: 'h', source_asset_id: 'c' }], new Set(), { legacy: true })[0]));
});

test('a Reel can use a pair\'s Original on its own, and the request says so', () => {
  assert.match(read('netlify/functions/reel-render.js'), /s\.use === "original" && !hit\.r\.is_hero_shot/);
  assert.match(read('build-video-demo.html'), /use: window\.sspReelUse \? window\.sspReelUse\(s\.photoId\) : undefined/);
  assert.match(read('netlify/functions/video-job.js'), /badge_type,source_asset_id&order/);
});

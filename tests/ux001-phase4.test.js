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

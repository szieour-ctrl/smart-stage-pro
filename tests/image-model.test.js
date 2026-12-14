const test = require('node:test');
const assert = require('node:assert');
const https = require('https');
const { EventEmitter } = require('events');
const sharp = require('sharp');
const { imageSettingsFor, STAGING_KINDS } = require('../netlify/functions/lib/image-model');

const FLARE = 'gpt-image-2.6-flare';
const stage = { kind: 'stage', userId: 'sub', authed: true, internal: true };

test('nothing set: every job stays on gpt-image-2 and sends no complexity', () => {
  for (const kind of [...STAGING_KINDS, 'preset', 'declutter', 'enhance', 'hero', null])
    assert.deepStrictEqual(imageSettingsFor({ ...stage, kind }, {}), { model: 'gpt-image-2', complexity: null });
});

test('OPENAI_IMAGE_MODEL moves staging only', () => {
  const env = { OPENAI_IMAGE_MODEL: FLARE };
  for (const kind of STAGING_KINDS) assert.deepStrictEqual(imageSettingsFor({ ...stage, kind }, env), { model: FLARE, complexity: 'low' });
  for (const kind of ['preset', 'declutter', 'iterate_declutter', 'enhance', 'hero', null])
    assert.strictEqual(imageSettingsFor({ ...stage, kind }, env).model, 'gpt-image-2');
});

test('complexity values, fallback, and rollback to gpt-image-2', () => {
  for (const c of ['low', 'medium', 'high', 'HIGH'])
    assert.strictEqual(imageSettingsFor(stage, { OPENAI_IMAGE_MODEL: FLARE, STAGE_IMAGE_COMPLEXITY: c }).complexity, c.toLowerCase());
  assert.strictEqual(imageSettingsFor(stage, { OPENAI_IMAGE_MODEL: FLARE, STAGE_IMAGE_COMPLEXITY: 'max' }).complexity, 'low');
  assert.strictEqual(imageSettingsFor(stage, { OPENAI_IMAGE_MODEL: 'gpt-image-2', STAGE_IMAGE_COMPLEXITY: 'high' }).complexity, null);
});

test('admin test model reaches verified admins through the dispatcher only', () => {
  const env = { STAGE_ADMIN_IMAGE_MODEL: FLARE, PLATFORM_ADMIN_USER_IDS: 'a1, a2' };
  assert.strictEqual(imageSettingsFor({ ...stage, userId: 'a2' }, env).model, FLARE);
  for (const job of [stage, { ...stage, userId: 'a1', authed: false }, { ...stage, userId: 'a1', internal: false }, { ...stage, userId: 'a1', kind: 'preset' }])
    assert.strictEqual(imageSettingsFor(job, env).model, 'gpt-image-2');
});

test('platform admins default to medium; a set variable still wins; subscribers stay on low', () => {
  const env = { OPENAI_IMAGE_MODEL: FLARE, PLATFORM_ADMIN_USER_IDS: 'a1' };
  for (const kind of STAGING_KINDS) assert.strictEqual(imageSettingsFor({ ...stage, userId: 'a1', kind }, env).complexity, 'medium');
  assert.strictEqual(imageSettingsFor(stage, env).complexity, 'low');
  assert.strictEqual(imageSettingsFor({ ...stage, userId: 'a1', internal: false }, env).complexity, 'low');
  assert.strictEqual(imageSettingsFor({ ...stage, userId: 'a1' }, { ...env, STAGE_IMAGE_COMPLEXITY: 'low' }).complexity, 'low');
});

// Runs a real background handler with the network and Blobs stubbed, and returns what it would send to OpenAI.
async function sentBy(file, kind, env) {
  const blobs = require.resolve('@netlify/blobs');
  const saved = { request: https.request, env: { ...process.env }, blobs: require.cache[blobs] };
  let body = '';
  require.cache[blobs] = { id: blobs, filename: blobs, loaded: true, exports: { getStore: () => ({ setJSON: async () => {} }) } };
  https.request = (opts, cb) => {
    const req = new EventEmitter();
    req.write = (b) => { if (opts.hostname === 'api.openai.com') body = b.toString('latin1'); };
    req.setTimeout = () => {};
    req.end = () => { const res = new EventEmitter(); res.statusCode = 200; cb(res); res.emit('data', Buffer.from('{"data":[{"b64_json":"AA=="}]}')); res.emit('end'); };
    return req;
  };
  Object.assign(process.env, { OPENAI_API_KEY: 'test', NETLIFY_SITE_ID: 's', NETLIFY_ACCESS_TOKEN: 't' }, env);
  try {
    const path = require.resolve('../netlify/functions/' + file);
    delete require.cache[path];
    const png = await sharp({ create: { width: 300, height: 180, channels: 3, background: '#888' } }).png().toBuffer();
    await require(path).handler({ headers: {}, body: JSON.stringify({ jobId: 'j', imageBase64: png.toString('base64'), mimeType: 'image/png', stagingPrompt: 'x', quality: 'low', kind }) });
    delete require.cache[path];
  } finally {
    https.request = saved.request; process.env = saved.env;
    if (saved.blobs) require.cache[blobs] = saved.blobs; else delete require.cache[blobs];
  }
  const field = (n) => (body.match(new RegExp(`name="${n}"\\r\\n\\r\\n([^\\r]*)`)) || [])[1];
  return { model: field('model'), complexity: field('complexity'), quality: field('quality'), size: field('size') };
}

test('the staging request carries model and complexity; quality and size are unchanged', async () => {
  assert.deepStrictEqual(await sentBy('stage-openai-background', 'stage', { OPENAI_IMAGE_MODEL: FLARE }),
    { model: FLARE, complexity: 'low', quality: 'low', size: '1536x1024' });
  assert.deepStrictEqual(await sentBy('stage-openai-background', 'stage', {}),
    { model: 'gpt-image-2', complexity: undefined, quality: 'low', size: '1536x1024' });
  assert.deepStrictEqual(await sentBy('hero-openai-background', 'hero', { OPENAI_IMAGE_MODEL: FLARE }),
    { model: 'gpt-image-2', complexity: undefined, quality: 'low', size: '1536x1024' });
});

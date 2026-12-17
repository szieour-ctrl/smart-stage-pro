const test = require('node:test');
const assert = require('node:assert');
const https = require('https');
const { EventEmitter } = require('events');
const sharp = require('sharp');
const { imageSettingsFor, STAGING_KINDS } = require('../netlify/functions/lib/image-model');

const FLARE = 'gpt-image-2.6-flare';
const stage = { kind: 'stage', userId: 'sub', authed: true, internal: true };

test('nothing set: staging is Flare high for everyone; every other job stays on gpt-image-2', () => {
  for (const kind of STAGING_KINDS)
    assert.deepStrictEqual(imageSettingsFor({ ...stage, kind }, {}), { model: FLARE, complexity: 'high' });
  for (const kind of ['preset', 'declutter', 'enhance', null])
    assert.deepStrictEqual(imageSettingsFor({ ...stage, kind }, {}), { model: 'gpt-image-2', complexity: null });
  // Dec 17, 2026: Hero Shots are Flare at the calibrated complexity for every signed-in subscriber the dispatcher vouches for.
  assert.deepStrictEqual(imageSettingsFor({ ...stage, kind: 'hero' }, {}), { model: FLARE, complexity: 'high' });
  assert.deepStrictEqual(imageSettingsFor({ ...stage, kind: 'hero', authed: false }, {}), { model: 'gpt-image-2', complexity: null });
});

test('OPENAI_IMAGE_MODEL moves staging only', () => {
  const env = { OPENAI_IMAGE_MODEL: FLARE };
  for (const kind of STAGING_KINDS) assert.deepStrictEqual(imageSettingsFor({ ...stage, kind }, env), { model: FLARE, complexity: 'high' });
  for (const kind of ['preset', 'declutter', 'iterate_declutter', 'enhance', null])
    assert.strictEqual(imageSettingsFor({ ...stage, kind }, env).model, 'gpt-image-2');
});

test('complexity values, fallback, and rollback to gpt-image-2', () => {
  for (const c of ['low', 'medium', 'high', 'HIGH'])
    assert.strictEqual(imageSettingsFor(stage, { OPENAI_IMAGE_MODEL: FLARE, STAGE_IMAGE_COMPLEXITY: c }).complexity, c.toLowerCase());
  assert.strictEqual(imageSettingsFor(stage, { OPENAI_IMAGE_MODEL: FLARE, STAGE_IMAGE_COMPLEXITY: 'max' }).complexity, 'high');
  assert.strictEqual(imageSettingsFor(stage, { OPENAI_IMAGE_MODEL: 'gpt-image-2', STAGE_IMAGE_COMPLEXITY: 'high' }).complexity, null);
});

test('admin test model reaches verified admins through the dispatcher only', () => {
  const env = { STAGE_ADMIN_IMAGE_MODEL: 'gpt-image-2.6-sunburst', PLATFORM_ADMIN_USER_IDS: 'a1, a2' };
  assert.strictEqual(imageSettingsFor({ ...stage, userId: 'a2' }, env).model, 'gpt-image-2.6-sunburst');
  for (const job of [stage, { ...stage, userId: 'a1', authed: false }, { ...stage, userId: 'a1', internal: false }])
    assert.strictEqual(imageSettingsFor(job, env).model, FLARE);
});

test('a set complexity variable still wins over the staging default', () => {
  assert.strictEqual(imageSettingsFor(stage, { STAGE_IMAGE_COMPLEXITY: 'low' }).complexity, 'low');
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
  assert.deepStrictEqual(await sentBy('stage-openai-background', 'stage', {}),
    { model: FLARE, complexity: 'high', quality: 'low', size: '1536x1024' });
  assert.deepStrictEqual(await sentBy('stage-openai-background', 'stage', { OPENAI_IMAGE_MODEL: 'gpt-image-2' }),
    { model: 'gpt-image-2', complexity: undefined, quality: 'low', size: '1536x1024' });
  assert.deepStrictEqual(await sentBy('hero-openai-background', 'hero', { OPENAI_IMAGE_MODEL: FLARE }),
    { model: 'gpt-image-2', complexity: undefined, quality: 'low', size: '1536x1024' });
});

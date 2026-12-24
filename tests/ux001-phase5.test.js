'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('Agent Marketing redesign is on only for the ux001 flag', () => {
  const js = read('am-studio.js');
  assert.match(js, /app_metadata\.ux001 === true/);
  assert.ok(read('agent-marketing.html').includes('<script src="/am-studio.js"></script>'));
});

test('every new style is scoped to the redesign', () => {
  const css = read('am-studio.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '');
  for (const m of css.matchAll(/([^{}]+)\{/g)) for (const s of m[1].split(',')) assert.ok(s.trim().startsWith('body.uxa'), s.trim());
});

test('no engine vendor names in the new files or the lip sync messages', () => {
  const vendor = /\b(OpenAI|Anthropic|Claude|Kling|HeyGen|Replicate|Suno)\b/;
  assert.doesNotMatch(read('am-studio.js'), vendor);
  const page = read('agent-marketing.html').split('\n').filter(l => !/^\s*(\/\/|<!--)/.test(l)).join('\n').replace(/\s\/\/ .*$/gm, '');
  assert.doesNotMatch(page, /HeyGen/);
});

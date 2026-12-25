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

test("vertical recomposition: the 9:16 image is composed from the approved 16:9 image, never cropped from it", () => {
  const img = require("../netlify/functions/lib/agent-marketing-images-lib");
  const concept = img.buildRecomposePrompt({ kind: "concept", scenePrompt: "keys on a kitchen table", framing: "keys low in frame" });
  assert.match(concept, /Image 1 is the approved wide photograph/); assert.match(concept, /Do not crop, stretch, squeeze or letterbox/);
  assert.match(concept, /keys on a kitchen table/); assert.match(concept, /No people at all/); assert.doesNotMatch(concept, /Image 2/);
  const agent = img.buildRecomposePrompt({ kind: "agent_scene", scenePrompt: "on a front walk", direction: "a little closer", facing: true });
  assert.match(agent, /Image 2 is the real person/); assert.match(agent, /a little closer/); assert.match(agent, /faces the camera/);
  const read = (f) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8");
  const fn = read("netlify/functions/agent-marketing-images.js");
  assert.match(fn, /b\.recompose === true && format === img\.TALL && ordered\.includes\(img\.WIDE\) && !reviseBaseAsset/);
  assert.match(fn, /code: "wide_needed"/);
  const build = read("netlify/functions/agent-marketing-prepare-background.js");
  assert.ok(build.indexOf("!t.plate && !isRecompose(t)") < build.indexOf("!t.plate && isRecompose(t)"), "wide images are made before the portraits composed from them");
  assert.doesNotMatch(read("agent-marketing.html"), /9:16 version is cropped/);
});

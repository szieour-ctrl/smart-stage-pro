const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
test('Create Hero Shots shows a progress panel that stays until the step ends', () => {
  assert.match(html, /async function openHeroShotMapModal\(roomId, reanalyze\) \{\n  showHeroBusy\(/);
  assert.match(html, /try \{ await _openHeroShotMapModalInner\(roomId, reanalyze\); \}\n  finally \{ hideHeroBusy\(\); \}/);
  assert.match(html, /id = 'hero-busy-overlay'/);
  assert.match(html, /animation:spin 0\.9s linear infinite/);
  assert.doesNotMatch(html, /Analyzing staged image for hero shot opportunities/);
});
test('sign-in is renewed before the long hero steps', () => {
  assert.match(html, /async function _openHeroShotMapModalInner[\s\S]{0,200}renewSessionIfDue\(\)/);
  assert.match(html, /async function generateDraftCollage[\s\S]{0,300}renewSessionIfDue\(\)/);
});

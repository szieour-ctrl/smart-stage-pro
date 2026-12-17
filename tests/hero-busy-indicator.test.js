const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
test('Create Hero Shots shows a progress panel that stays until the step ends', () => {
  assert.match(html, /async function openHeroShotMapModal\(roomId, reanalyze\) \{\n  if \(document\.getElementById\('hero-busy-overlay'\)\) return;[^\n]*\n  showHeroBusy\(/);
  assert.match(html, /try \{ await _openHeroShotMapModalInner\(roomId, reanalyze\); \}\n  finally \{ hideHeroBusy\(\); \}/);
  assert.match(html, /id = 'hero-busy-overlay'/);
  assert.match(html, /animation:spin 0\.9s linear infinite/);
  assert.doesNotMatch(html, /Analyzing staged image for hero shot opportunities/);
});
test('sign-in is renewed before the long hero steps', () => {
  assert.match(html, /async function _openHeroShotMapModalInner[\s\S]{0,200}renewSessionIfDue\(\)/);
  assert.match(html, /async function _generateDraftCollageInner[\s\S]{0,300}renewSessionIfDue\(\)/);
  assert.match(html, /let _draftBatchBusy = false;\n(?:\/\/[^\n]*\n)*async function generateDraftCollage\([^)]*\) \{\n  if \(_draftBatchBusy\)/);
});

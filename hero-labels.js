// hero-labels.js — how a Hero Shot is shown on compact subscriber cards. Display only: stored metadata keeps the full room label.
(function (root) {
  'use strict';
  const BADGE = { editorial_dof: 'EDOF', fixture_macro: 'MDOF' };
  const compactRoom = (room) => String(room || '').replace(/^\s*open plan\s*\([^()]*\)/i, 'Open Plan');
  function title(hero, fallback) {
    if (!hero) return fallback || '';
    const room = compactRoom(hero.roomLabel), feature = hero.featureLabel || '';
    return room && feature ? room + ' \u2014 ' + feature : feature || room || fallback || '';
  }
  // Standard and unknown get no badge. Unknown is never treated as Standard.
  const badge = (hero) => (hero && BADGE[hero.heroStyle]) || '';
  const badgeHtml = (hero) => (badge(hero) ? '<i class="ssp-dof" title="' + (badge(hero) === 'EDOF' ? 'Editorial' : 'Macro') + ' depth of field">' + badge(hero) + '</i>' : '');
  if (root.document && !root.document.getElementById('ssp-dof-style')) {
    const st = root.document.createElement('style'); st.id = 'ssp-dof-style';
    st.textContent = '.ssp-dof{display:inline-block;flex:0 0 auto;font-style:normal;font-weight:700;font-size:10px;line-height:1.5;letter-spacing:.04em;padding:0 5px;border:1px solid currentColor;border-radius:4px;opacity:.75;vertical-align:middle;margin-left:4px}';
    (root.document.head || root.document.documentElement).appendChild(st);
  }
  root.sspHero = { compactRoom, title, badge, badgeHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.sspHero;
})(typeof window !== 'undefined' ? window : globalThis);

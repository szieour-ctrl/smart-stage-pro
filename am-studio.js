/* am-studio.js — UX-001 Phase 5 (Dec 24, 2026). Agent Marketing: full-width screens, compact scene and topic cards,
 * and one editor with Previous / Next. Presentation only: the page's own nodes are moved into the editor with their
 * listeners, so writing, image creation, approval, charging and rendering are unchanged.
 * On only where app_metadata.ux001 === true; Agent Marketing access itself is decided by the server as before. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let on = false;

  async function allowed() {
    try {
      const stored = root.sspAuth && root.sspAuth.stored();
      if (!stored || !stored.s || !stored.s.access_token) return false;
      const cfg = root.sspPublicConfig();
      const res = await fetch(cfg.supabaseUrl + '/auth/v1/user', { headers: { apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + stored.s.access_token } });
      if (!res.ok) return false;
      const u = await res.json();
      return !!(u && u.app_metadata && u.app_metadata.ux001 === true);
    } catch (e) { return false; }
  }

  const text = (node, sel) => { const n = node.querySelector(sel); return n ? n.textContent.trim() : ''; };
  // "Scene 2 · market data" from a scene heading, without the pills that sit inside it.
  const heading = node => { const h = node.querySelector('h4'); return h && h.firstChild ? h.firstChild.textContent.trim() : ''; };
  const role = node => { const parts = heading(node).split('·'); const r = (parts[1] || parts[0] || '').trim(); return r ? r.charAt(0).toUpperCase() + r.slice(1) : 'Scene'; };

  const BOARDS = [
    { id: 'scenes', item: '.scene', noun: 'Scene',
      card: n => ({ title: role(n), sub: [...n.querySelectorAll('h4 .pill')].map(p => p.textContent).join(', '), thumb: (n.querySelector('.pick img') || {}).src }) },
    { id: 'imageSlots', item: '.img-scene', noun: 'Scene',
      card: n => {
        const img = n.querySelector('img');
        const slots = n.querySelectorAll('.slot').length;
        const done = [...n.querySelectorAll('.slot')].filter(s => s.querySelector('.pill.ok')).length;
        let state = img ? 'Ready to review' : 'No image yet';
        if (n.querySelector('.spinner')) state = 'Creating';
        else if (slots && done === slots) state = 'Approved';
        else if (done) state = done + ' of ' + slots + ' approved';
        else if (!slots && img) state = 'Photo added';
        else if (!slots) state = 'No image needed';
        return { title: role(n), sub: state, thumb: img && img.src, good: state === 'Approved' || state === 'Photo added' };
      } },
    { id: 'resTopics', item: '.topic', noun: 'Topic',
      card: n => ({ title: text(n, 'h3'), sub: [...n.querySelectorAll('.tags .tag')].slice(1, 3).map(t => t.textContent).join(', '), good: n.classList.contains('picked'), flag: n.classList.contains('picked') ? 'Selected' : '' }) },
  ];

  function board(def) {
    const host = $(def.id);
    if (!host) return;
    let current = 0, observer = null, timer = 0;
    const watch = () => observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'class'] });

    function build() {
      const items = [...host.querySelectorAll(def.item)];
      let grid = host.querySelector(':scope > .uxa-board');
      if (!items.length) { if (grid) grid.remove(); return; }
      if (!grid || items.some(n => n.parentNode.className !== 'uxa-editor-body')) {
        const loose = items.filter(n => n.parentNode.className !== 'uxa-editor-body');
        if (grid && loose.length) grid.remove();
        const fresh = document.createElement('div');
        fresh.className = 'uxa-board';
        fresh.innerHTML = '<div class="uxa-cards" role="list"></div><div class="uxa-editor"><div class="uxa-editor-head">' +
          '<button type="button" data-step="-1">Previous</button><span class="uxa-count" aria-live="polite"></span><button type="button" data-step="1">Next</button></div>' +
          '<div class="uxa-editor-body"></div></div>';
        const list = loose.length ? loose : items;
        host.insertBefore(fresh, list[0]);
        list.forEach(n => fresh.querySelector('.uxa-editor-body').appendChild(n));
        fresh.addEventListener('click', e => {
          const card = e.target.closest('.uxa-card'), step = e.target.closest('.uxa-editor-head [data-step]');
          if (card) select(Number(card.dataset.i), true);
          else if (step) select(current + Number(step.dataset.step), false);
        });
        grid = fresh;
      }
      paint();
    }

    function paint() {
      const grid = host.querySelector(':scope > .uxa-board');
      if (!grid) return;
      const items = [...grid.querySelector('.uxa-editor-body').children];
      current = Math.max(0, Math.min(current, items.length - 1));
      items.forEach((n, i) => n.classList.toggle('uxa-current', i === current));
      const cards = items.map((n, i) => {
        const c = def.card(n);
        return '<button type="button" role="listitem" class="uxa-card' + (i === current ? ' on' : '') + (c.good ? ' good' : '') + '" data-i="' + i + '" aria-pressed="' + (i === current) + '">' +
          (def.id === 'resTopics' || (def.id === 'scenes' && !c.thumb) ? '' : '<span class="uxa-thumb">' + (c.thumb ? '<img alt="" src="' + esc(c.thumb) + '">' : '') + '</span>') +
          '<span class="uxa-num">' + (i + 1) + '</span><span class="uxa-title">' + esc(c.title) + '</span><span class="uxa-sub">' + esc(c.flag || c.sub) + '</span></button>';
      }).join('');
      const list = grid.querySelector('.uxa-cards');
      if (list.dataset.html !== cards) { list.dataset.html = cards; list.innerHTML = cards; }
      grid.querySelector('.uxa-count').textContent = def.noun + ' ' + (current + 1) + ' of ' + items.length;
      grid.querySelector('[data-step="-1"]').disabled = current === 0;
      grid.querySelector('[data-step="1"]').disabled = current === items.length - 1;
    }

    function select(i, reveal) {
      current = i;
      run(paint);
      if (reveal && root.matchMedia('(max-width: 999px)').matches) host.querySelector('.uxa-editor').scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    // Our own changes must not set the observer off again.
    function run(fn) { observer.disconnect(); fn(); watch(); }
    observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(() => run(build), 0); });
    run(build);
  }

  // Setup: length, format, voice and music side by side (the same controls, grouped).
  function outputRow() {
    const first = $('durChoices');
    if (!first || $('stepSetup').querySelector('.uxa-output')) return;
    const row = document.createElement('div');
    row.className = 'uxa-output';
    first.previousElementSibling.before(row);
    [['durChoices'], ['fmtChoices'], ['voiceChoices'], ['musicSelect', 'musicHint']].forEach(ids => {
      const cell = document.createElement('div'), label = $(ids[0]).previousElementSibling;
      row.appendChild(cell);
      cell.append(label, ...ids.map($));
    });
  }

  function enable() {
    if (on) return;
    on = true;
    document.body.classList.add('uxa');
    BOARDS.forEach(board);
    outputRow();
    if (root.amWorkspace) root.amWorkspace.enable();
  }

  root.amStudio = { start: async () => { if (await allowed()) enable(); }, enable };
  root.amStudio.start();
})(window);

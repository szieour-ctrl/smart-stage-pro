/* am-workspace.js — UX-001 Phase 5 (Dec 24, 2026). Agent Marketing navigation, My Projects, My Reels, Research Library and the
 * three entry points. It draws screens and calls the page's own functions (window.amPage): creating, saving, research, rendering,
 * approval and charging are unchanged. On only when am-studio.js turns it on (app_metadata.ux001 === true). */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PAGE_API = () => root.amPage;
  const RESEARCH = '/.netlify/functions/agent-marketing-research', RENDER = '/.netlify/functions/agent-marketing-render';
  const CATS = [['all', 'All Projects', 'All Reels'], ['market', 'Market Updates'], ['events', 'Local Events'], ['branding', 'Branding Reels']];
  const CAT_NAME = { market: 'Market Update', events: 'Local Event', branding: 'Branding Reel' };
  const NEW = [['market', 'New Market Update'], ['events', 'New Local Event'], ['branding', 'New Agent Branding Reel']];
  const NAV = [['projects', 'My Projects'], ['reels', 'My Reels'], ['library', 'Research Library'], ['photos', 'My Photos'], ['voice', 'My Voice']];

  let on = false, view = null, entry = null;
  const pj = { cat: 'all', all: [], hidden: false };
  const rl = { cat: 'all', q: '', entries: [], next: null, counts: null, total: 0, seq: 0, open: {} };
  const lib = { q: '', sets: [], next: null, total: 0, seq: 0 };
  const brand = { answers: {}, template: null, pending: null, homes: null };

  const day = v => { const d = new Date(v); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };

  // ── navigation ──
  function mark(name) {
    view = name;
    document.querySelectorAll('.uxa-nav button').forEach(b => { const is = b.dataset.nav === name; b.classList.toggle('on', is); if (is) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  }
  function closePanels() {
    ['phClose', 'vcClose'].forEach(id => { const panel = $(id) && $(id).closest('section.panel'); if (panel && !panel.classList.contains('hidden')) $(id).click(); });
  }
  function nav(name) {
    if (name === 'photos') { closePanels(); PAGE_API().showPhotos(); return mark('photos'); }
    if (name === 'voice') { closePanels(); PAGE_API().showVoice(); return mark('voice'); }
    closePanels();
    if (name === 'projects') return projects();
    if (name === 'reels') return reels();
    return library();
  }

  function title(text) { const t = document.querySelector('.app-title'); if (t) t.innerHTML = 'Agent <em>Marketing</em> · ' + esc(text); }

  // Called by the page every time it switches steps.
  function shown(ids) {
    if (!on) return;
    const mine = $('uxaView');
    if (mine) mine.classList.add('hidden');
    if (ids.indexOf('stepSetup') < 0) restoreSetup();
    const p = PAGE_API().state.project;
    if (ids.indexOf('stepProjects') >= 0) return;
    mark(ids.length ? null : view);
    if (!ids.length) return;
    title(workflowName(p));
  }

  function workflowName(p) {
    if (p && p.template && p.template !== 'local_market_insider') return (PAGE_API().tplSchema(p.template) || {}).label || 'Agent Branding';
    const events = p ? (p.reelType === 'Local Event' || (p.intake && p.intake.content_kind === 'local_events')) : entry === 'events';
    if (!p && entry === 'branding') return 'New Agent Branding Reel';
    return events ? 'Local Event' : 'Market Update';
  }

  function screen(name, heading) {
    PAGE_API().show([]);
    restoreSetup();
    const host = $('uxaView');
    host.classList.remove('hidden');
    $('steps').innerHTML = '';
    mark(name);
    title(heading);
    return host;
  }

  const tabs = (current, counts, kind) => '<div class="uxa-tabs" role="group" aria-label="Category">' + CATS.map(c =>
    `<button type="button" data-cat="${c[0]}" aria-pressed="${c[0] === current}">${esc(kind === 'reels' && c[2] ? c[2] : c[1])}${counts ? ` <span>${counts[c[0]] || 0}</span>` : ''}</button>`).join('') + '</div>';

  // ── My Projects ──
  async function projects() {
    const host = screen('projects', 'My Projects');
    host.dataset.view = 'projects';
    host.innerHTML = '<div class="uxa-new">' + NEW.map(n => `<button type="button" data-new="${n[0]}">${n[1]}</button>`).join('') + '</div><div id="uxaBody"><p class="uxa-note">Loading your projects…</p></div>';
    const r = await PAGE_API().api('GET', '?active=1');
    if (view !== 'projects') return;
    if (!r.ok) { $('uxaBody').innerHTML = '<p class="uxa-note">Your projects could not be loaded. <button type="button" class="uxa-btn" data-reload>Try again</button></p>'; return; }
    pj.all = r.json.projects || [];
    paintProjects();
  }

  function projectCard(p) {
    const page = PAGE_API(), st = page.pjState(p), se = p.series;
    const series = se ? `<div class="uxa-meta">${esc(se.title || p.reelType)} · Episode ${se.episode}${se.sourceId ? ' · follow-up to ' + esc(se.sourceTitle || 'Episode ' + se.sourceEpisode) : ''}</div>` : '';
    const action = p.hidden
      ? `<button type="button" class="uxa-btn" data-hide="${esc(p.id)}" data-to="unhide">Restore</button>`
      : `<button type="button" class="uxa-btn main" data-open="${esc(p.id)}">${esc(st.label)}</button>`;
    return `<article class="uxa-pj"><h3>${esc(page.pjTitle(p))}</h3><div class="uxa-meta">${esc(CAT_NAME[p.category])}${p.category === 'branding' && p.reelType !== page.pjTitle(p) ? ' · ' + esc(p.reelType) : ''}</div>${series}
      <div class="uxa-foot"><span class="uxa-status ${esc(st.cls)}">${esc(p.hidden ? 'Hidden' : st.pill)}</span>${p.hidden ? '' : `<button type="button" class="uxa-link" data-hide="${esc(p.id)}" data-to="hide">Hide</button>`}${action}</div></article>`;
  }

  function paintProjects() {
    const body = $('uxaBody');
    const mine = pj.all.filter(p => !!p.hidden === pj.hidden && (pj.cat === 'all' || p.category === pj.cat));
    const hidden = pj.all.filter(p => p.hidden).length;
    const counts = { all: 0, market: 0, events: 0, branding: 0 };
    pj.all.filter(p => !!p.hidden === pj.hidden).forEach(p => { counts.all++; counts[p.category]++; });
    const empty = pj.hidden ? [] : mine.filter(p => p.emptyDraft);
    const rest = mine.filter(p => pj.hidden || !p.emptyDraft).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const allEmpty = pj.all.filter(p => !p.hidden && p.emptyDraft).length;
    body.innerHTML = tabs(pj.cat, counts) +
      (rest.length ? '<div class="uxa-grid">' + rest.map(projectCard).join('') + '</div>' : (empty.length ? '' : `<p class="uxa-note">${pj.hidden ? 'Nothing is hidden here.' : 'Nothing in progress here. Start one above, or find finished work in My Reels.'}</p>`)) +
      (empty.length ? `<details class="uxa-empty"><summary>Empty drafts (${empty.length})</summary><div class="uxa-grid">${empty.map(projectCard).join('')}</div>${allEmpty > 1 ? `<button type="button" class="uxa-btn" data-hide-drafts>Hide all ${allEmpty} empty drafts</button>` : ''}</details>` : '') +
      (hidden || pj.hidden ? `<button type="button" class="uxa-link" data-toggle-hidden>${pj.hidden ? 'Back to my projects' : 'Show hidden (' + hidden + ')'}</button>` : '');
  }

  // ── My Reels ──
  async function reels() {
    const host = screen('reels', 'My Reels');
    host.dataset.view = 'reels';
    host.innerHTML = `<div id="uxaTabs">${tabs(rl.cat, rl.counts, 'reels')}</div><div class="uxa-bar"><input type="search" id="uxaSearch" placeholder="Search by title, location or series" aria-label="Search all your Reels" value="${esc(rl.q)}"><span>Newest first</span></div><div id="uxaBody" aria-live="polite"><p class="uxa-note">Loading your Reels…</p></div>`;
    loadReels(true);
  }

  async function loadReels(reset) {
    const seq = ++rl.seq;
    const qs = `?reels=1&view=${encodeURIComponent(rl.cat)}&q=${encodeURIComponent(rl.q)}&offset=${reset ? 0 : rl.next || 0}`;
    const r = await PAGE_API().api('GET', qs);
    if (seq !== rl.seq || view !== 'reels') return;
    if (!r.ok) { $('uxaBody').innerHTML = '<p class="uxa-note">Your Reels could not be loaded. <button type="button" class="uxa-btn" data-reload>Try again</button></p>'; return; }
    rl.entries = reset ? r.json.entries : rl.entries.concat(r.json.entries);
    rl.next = r.json.nextOffset; rl.counts = r.json.counts; rl.total = r.json.total;
    $('uxaTabs').innerHTML = tabs(rl.cat, rl.counts, 'reels');
    paintReels();
  }

  function reelActions(i) {
    const follow = i.followup ? `<button type="button" class="uxa-btn" data-follow="${esc(i.id)}">Follow-up</button>` : '';
    if (i.available) return `<button type="button" class="uxa-btn main" data-play="${esc(i.id)}">Play</button><button type="button" class="uxa-btn" data-download="${esc(i.id)}">Download</button>${follow}`;
    return `<span class="uxa-gone">Video file no longer stored</span><button type="button" class="uxa-btn" data-open="${esc(i.id)}">Open project</button>${follow}`;
  }
  const thumb = i => `<span class="uxa-shot">${i.thumbUrl ? `<img src="${esc(i.thumbUrl)}" alt="" loading="lazy">` : `<span>${esc(CAT_NAME[i.category])}</span>`}</span>`;
  const context = i => i.category === 'branding' ? (i.series ? i.series.title + ' · Episode ' + i.series.episode : 'Standalone · ' + i.label) : CAT_NAME[i.category] + (i.location ? ' · ' + i.location : '');

  function reelCard(i) {
    return `<article class="uxa-reel">${thumb(i)}<div class="uxa-reel-body"><h3>${esc(i.title)}</h3><div class="uxa-meta">${esc(context(i))}</div><div class="uxa-meta">Completed ${day(i.completedAt)}</div><div class="uxa-actions">${reelActions(i)}</div></div></article>`;
  }

  function seriesGroup(e) {
    const open = !!rl.open[e.rootId], last = e.episodes[e.episodes.length - 1];
    // Closed, a series takes one place in the grid like any Reel; opened, it takes the full row.
    if (!open) return `<article class="uxa-reel">${thumb(last)}<div class="uxa-reel-body"><h3>${esc(e.title)}</h3><div class="uxa-meta">Series · ${e.episodes.length} finished episodes</div><div class="uxa-meta">Latest ${day(e.completedAt)}</div><div class="uxa-actions"><button type="button" class="uxa-btn main" data-series="${esc(e.rootId)}" aria-expanded="false">Show episodes</button></div></div></article>`;
    return `<section class="uxa-series"><button type="button" class="uxa-series-head" data-series="${esc(e.rootId)}" aria-expanded="${open}">${thumb(last)}<span><b>${esc(e.title)}</b><span class="uxa-meta">Series · ${e.episodes.length} finished episodes · latest ${day(e.completedAt)}</span></span><span class="uxa-chev" aria-hidden="true">Hide episodes</span></button>
      <div class="uxa-episodes">${e.episodes.map(i => `<div class="uxa-episode">${thumb(i)}<div><b>Episode ${i.series.episode}. ${esc(i.title)}</b><div class="uxa-meta">Completed ${day(i.completedAt)}</div></div><div class="uxa-actions">${reelActions(i)}</div></div>`).join('')}</div></section>`;
  }

  function paintReels() {
    const body = $('uxaBody');
    if (!rl.entries.length) { body.innerHTML = `<p class="uxa-note">${rl.q ? 'No finished Reels match that search.' : 'No finished Reels here yet. A Reel appears as soon as it finishes rendering.'}</p>`; return; }
    body.innerHTML = '<div class="uxa-grid reels">' + rl.entries.map(e => e.type === 'series' ? seriesGroup(e) : reelCard(e.item)).join('') + '</div>' +
      (rl.next != null ? '<button type="button" class="uxa-btn uxa-more" data-more>Load more</button>' : '');
  }

  const allItems = () => rl.entries.flatMap(e => e.type === 'series' ? e.episodes : [e.item]);

  function viewer(heading, html) {
    closeViewer();
    const el = document.createElement('div');
    el.id = 'uxaViewer';
    el.innerHTML = `<div class="uxa-backdrop" data-close></div><div class="uxa-sheet" role="dialog" aria-modal="true" aria-label="${esc(heading)}" tabindex="-1"><div class="uxa-sheet-head"><b>${esc(heading)}</b><button type="button" class="uxa-btn" data-close>Close</button></div><div class="uxa-sheet-body">${html}</div></div>`;
    document.body.appendChild(el);
    el.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeViewer(); });
    el.querySelector('.uxa-sheet').focus();
  }
  function closeViewer() { const el = $('uxaViewer'); if (el) el.remove(); }

  async function media(id, download) {
    const item = allItems().find(i => i.id === id);
    if (!item) return;
    viewer(item.title, '<p class="uxa-note">Getting your video…</p>');
    const r = await PAGE_API().api('GET', '?jobId=' + encodeURIComponent(item.jobId) + (download ? '&download=1' : ''), undefined, RENDER);
    if (!$('uxaViewer')) return;
    const videos = Object.entries((r.ok && r.json.videos) || {}).filter(v => v[1]);
    if (!videos.length) return viewer(item.title, '<p class="uxa-note">The video could not be opened. Please try again.</p>');
    const name = f => f === '9x16' ? '9:16' : '16:9';
    if (download && videos.length === 1) {
      const a = document.createElement('a');
      a.href = videos[0][1]; a.rel = 'noopener'; a.download = '';
      document.body.appendChild(a); a.click(); a.remove();
      return closeViewer();
    }
    viewer(item.title, '<div class="uxa-videos">' + videos.map(v => `<figure>${download ? '' : `<video controls playsinline preload="metadata" src="${esc(v[1])}"></video>`}<figcaption>${download ? `<a class="uxa-btn main" href="${esc(v[1])}" rel="noopener" download>Download ${name(v[0])}</a>` : name(v[0])}</figcaption></figure>`).join('') + '</div>');
  }

  // ── Research Library ──
  async function library() {
    const host = screen('library', 'Research Library');
    host.dataset.view = 'library';
    host.innerHTML = `<div class="uxa-bar"><input type="search" id="uxaSearch" placeholder="Search by place or topic" aria-label="Search your saved research" value="${esc(lib.q)}"><span>Newest first. Opening research costs nothing.</span></div><div id="uxaBody" aria-live="polite"><p class="uxa-note">Loading your research…</p></div>`;
    loadLibrary(true);
  }
  async function loadLibrary(reset) {
    const seq = ++lib.seq;
    const r = await PAGE_API().api('GET', `?library=1&q=${encodeURIComponent(lib.q)}&offset=${reset ? 0 : lib.next || 0}`, undefined, RESEARCH);
    if (seq !== lib.seq || view !== 'library') return;
    const body = $('uxaBody');
    if (!r.ok) { body.innerHTML = '<p class="uxa-note">Your research could not be loaded. <button type="button" class="uxa-btn" data-reload>Try again</button></p>'; return; }
    lib.sets = reset ? r.json.sets : lib.sets.concat(r.json.sets);
    lib.next = r.json.nextOffset; lib.total = r.json.total;
    body.innerHTML = !lib.sets.length ? `<p class="uxa-note">${lib.q ? 'No saved research matches that search.' : 'No saved research yet. It appears here after a Market Update or Local Event finds topics.'}</p>`
      : '<div class="uxa-grid">' + lib.sets.map(s => `<article class="uxa-pj"><h3>${esc(s.place || s.modeLabel)}</h3><div class="uxa-meta">${esc(s.modeLabel)} · ${day(s.researchDate)}</div><details><summary>${s.topics.length} topic${s.topics.length === 1 ? '' : 's'}</summary><ul>${s.topics.map(t => `<li>${esc(t)}</li>`).join('')}</ul></details><div class="uxa-foot"><span></span><button type="button" class="uxa-btn main" data-research="${esc(s.projectId)}">Open project</button></div></article>`).join('') + '</div>' +
        (lib.next != null ? '<button type="button" class="uxa-btn uxa-more" data-more>Load more</button>' : '');
  }

  async function openProject(id, step) {
    const page = PAGE_API();
    const x = await page.api('GET', '?id=' + encodeURIComponent(id));
    if (!x.ok) return false;
    page.setProject(x.json.project);
    page.go(step || page.stage());
    return true;
  }

  // ── The three entry points: the page's own Setup step, opened for one kind of work ──
  function start(kind) {
    const page = PAGE_API();
    entry = kind;
    brand.pending = null; brand.answers = {}; brand.template = null;
    page.setProject(null);
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    page.go(1);
    const radios = [...document.querySelectorAll('#tplChoices input[name="tpl"]')];
    const local = 'local_market_insider';
    radios.forEach(r => { const lab = r.closest('label'); if (lab) lab.classList.toggle('hidden', kind === 'branding' ? r.value === local : r.value !== local); });
    const want = kind === 'branding' ? (radios.find(r => r.value !== local) || {}).value : local;
    radios.forEach(r => { r.checked = r.value === want; });
    $('tplWrap').classList.toggle('hidden', kind !== 'branding');
    $('tplChoices').dispatchEvent(new Event('change', { bubbles: true }));
    const head = $('stepSetup').querySelector('.panel-title');
    head.textContent = NEW.find(n => n[0] === kind)[1];
    $('stepSetup').querySelector('.panel-sub').textContent = kind === 'branding' ? 'Choose a template, answer its questions, then set the output.' : 'Set the output, then ' + (kind === 'events' ? 'tell us which events to look for.' : 'choose the market to research.');
    $('createBtn').textContent = kind === 'branding' ? 'Continue to script' : 'Continue';
    $('stepSetup').dataset.entry = kind;
    title(NEW.find(n => n[0] === kind)[1]);
    if (kind === 'branding') showQuestions(want);
  }

  // The chosen template's own questions, on the same screen (the page's form, moved into Setup while it is open).
  function showQuestions(template) {
    const page = PAGE_API(), setup = $('stepSetup');
    if (!template) return;
    if (brand.template) brand.answers[brand.template] = page.serAnswers();
    brand.template = template;
    if (!brand.homes) {
      brand.homes = ['serRecap', 'serForm', 'serPhotoNote'].map(id => { const node = $(id), back = document.createComment(id); node.before(back); return [node, back]; });
      let box = $('uxaQuestions');
      if (!box) { box = document.createElement('div'); box.id = 'uxaQuestions'; box.innerHTML = '<p id="uxaPurpose" class="uxa-meta"></p>'; }
      $('tplWrap').after(box);
      brand.homes.forEach(h => box.appendChild(h[0]));
    }
    page.state.project = { template: template, intake: brand.answers[template] || {} };
    page.renderSeries();
    $('uxaPurpose').textContent = (page.tplSchema(template) || {}).purpose || '';
    setup.dataset.entry = 'branding';
  }
  function restoreSetup() {
    if (!brand.homes) return;
    brand.homes.forEach(h => h[1].after(h[0]));
    brand.homes = null;
    const box = $('uxaQuestions'); if (box) box.remove();
  }

  async function create() {
    const page = PAGE_API(), btn = $('createBtn'), msg = $('setupMsg');
    const f = page.pickedValue('fmt');
    const body = { action: 'create', template: page.pickedValue('tpl') || 'local_market_insider', durationSec: Number(page.pickedValue('dur')), formats: f === 'both' ? ['9x16', '16x9'] : [f], voice: page.pickedValue('voice'), music: $('musicSelect').value };
    if (entry === 'events') body.contentKind = 'local_events';
    const answers = entry === 'branding' ? page.serAnswers() : null;
    btn.disabled = true; msg.textContent = ''; msg.className = 'msg';
    try {
      const key = JSON.stringify(body);
      let project = brand.pending && brand.pending.key === key ? brand.pending.project : null;
      if (!project) {
        const r = await page.api('POST', '', body);
        if (!r.ok) throw new Error(r.json.error || 'Could not start');
        project = r.json.project;
      }
      if (answers) {
        brand.pending = { key, project };
        delete answers.series_recap; delete answers.publicTitleEdited;
        const saved = await page.api('POST', '', { action: 'save_intake', id: project.id, intake: answers });
        if (!saved.ok) throw new Error(saved.json.error || 'Could not save your answers');
        brand.pending = null;
        restoreSetup();
        page.setProject(saved.json.project); page.go(3);
      } else { page.setProject(project); page.go(2); }
    } catch (e) { msg.textContent = e.message; msg.className = 'msg err'; }
    btn.disabled = false;
  }

  // A Local Event draft with no saved research opens on Local Events.
  function researchShown(project) {
    if (!on || !project || project.selectedTopic || !(project.intake && project.intake.content_kind === 'local_events')) return;
    const radio = document.querySelector('input[name="mode"][value="local_events"]');
    if (radio && !radio.checked) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
  }

  // ── events ──
  let timer = 0;
  function wire() {
    const host = $('uxaView');
    host.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      const d = b.dataset, v = host.dataset.view;
      if (d.new) return start(d.new);
      if (d.cat) { if (v === 'reels') { rl.cat = d.cat; $('uxaTabs').innerHTML = tabs(rl.cat, rl.counts, 'reels'); return loadReels(true); } pj.cat = d.cat; return paintProjects(); }
      if ('reload' in d) return v === 'reels' ? reels() : v === 'library' ? library() : projects();
      if ('more' in d) { b.disabled = true; return v === 'reels' ? loadReels(false) : loadLibrary(false); }
      if (d.open) { b.disabled = true; if (!(await openProject(d.open))) b.disabled = false; return; }
      if (d.research) { b.disabled = true; if (!(await openProject(d.research, 2))) b.disabled = false; return; }
      if (d.play) return media(d.play, false);
      if (d.download) return media(d.download, true);
      if (d.follow) return PAGE_API().createFollowup(d.follow, b);
      if (d.series) { rl.open[d.series] = !rl.open[d.series]; paintReels(); const again = host.querySelector(`[data-series="${CSS.escape(d.series)}"]`); if (again) again.focus(); return; }
      if (d.hide) { b.disabled = true; await PAGE_API().api('POST', '', { action: d.to, id: d.hide }); return projects(); }
      if ('hideDrafts' in d) { b.disabled = true; await PAGE_API().api('POST', '', { action: 'hide_drafts' }); return projects(); }
      if ('toggleHidden' in d) { pj.hidden = !pj.hidden; return paintProjects(); }
    });
    host.addEventListener('input', e => {
      if (e.target.id !== 'uxaSearch') return;
      const v = host.dataset.view, q = e.target.value.trim();
      clearTimeout(timer);
      timer = setTimeout(() => { if (v === 'reels') { rl.q = q; loadReels(true); } else { lib.q = q; loadLibrary(true); } }, 250);
    });
    $('tplChoices').addEventListener('change', () => { if (entry === 'branding' && !$('stepSetup').classList.contains('hidden')) { const t = PAGE_API().pickedValue('tpl'); if (t !== brand.template) showQuestions(t); } });
    // Setup's Continue: taken here so the entry point (and a Branding Reel's answers) go with it.
    document.addEventListener('click', e => { if (on && entry && e.target.closest && e.target.closest('#createBtn')) { e.stopImmediatePropagation(); e.preventDefault(); create(); } }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeViewer(); });
    ['phClose', 'vcClose'].forEach(id => $(id) && $(id).addEventListener('click', () => { if (view === 'photos' || view === 'voice') mark(null); }));
  }

  function enable() {
    if (on || !root.amPage) return;
    on = true;
    const bar = document.createElement('nav');
    bar.className = 'uxa-nav';
    bar.setAttribute('aria-label', 'Agent Marketing');
    bar.innerHTML = NAV.map(n => `<button type="button" data-nav="${n[0]}">${n[1]}</button>`).join('');
    document.querySelector('.app-header').appendChild(bar);
    bar.addEventListener('click', e => { const b = e.target.closest('button'); if (b) nav(b.dataset.nav); });
    const host = document.createElement('section');
    host.id = 'uxaView';
    host.className = 'hidden';
    $('app').appendChild(host);
    wire();
    // The page may already have drawn the older My Projects while the account check was running.
    const waiting = setInterval(() => {
      if ($('app').classList.contains('hidden')) return;
      if (!$('stepProjects').classList.contains('hidden')) { clearInterval(waiting); projects(); }
      else if (['stepSetup', 'stepSeries', 'stepResearch', 'stepScript', 'stepBoard', 'stepImages'].some(id => !$(id).classList.contains('hidden'))) { clearInterval(waiting); title(workflowName(PAGE_API().state.project)); }
    }, 120);
    setTimeout(() => clearInterval(waiting), 15000);
  }

  root.amWorkspace = { enable, on: () => on, shown, projects, reels, researchShown };
})(window);

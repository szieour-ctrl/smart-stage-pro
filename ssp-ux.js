/* ssp-ux.js — UX-001 Phase 1 (Dec 23, 2026). Navigation frame, Subscriber Dashboard, My Listings and Listing Workspace.
 * Presentation only. Data comes from get-user-listings, and every action calls the function the page already uses, so
 * generation, rendering, billing, credits, security and compliance behave as before.
 * On only for accounts with the ux001 row in subscriber_features. Any error, or a missing table, leaves it off. */
(function (root) {
  'use strict';
  const FEATURE = 'ux001';
  let barText = '';
  let sizeWatch = null, toolWatch = null, tool = null;
  const images = {}; // listing id -> published images, read once per visit
  let on = false, forUser = null, view = null, currentId = null, observer = null, loadError = '', loading = false;
  const $ = id => document.getElementById(id);
  const esc = v => escHtml(v);
  const listings = () => (_dashboardData && _dashboardData.listings) || [];
  const find = id => listings().find(l => l.id === id);
  const hasWork = () => !!(SESSION.originals.length || SESSION.rooms.length);
  const fmt = iso => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const statusOf = l => LISTING_STATUS_META[l.status] ? l.status : 'active';
  const pill = l => `${l.hidden ? '<span class="ux-pill ux-s-archived">Archived</span> ' : ''}<span class="ux-pill ux-s-${statusOf(l)}">${LISTING_STATUS_META[statusOf(l)].label}</span>`;
  const byUpdated = (a, b) => new Date(b.lastStaged || b.createdAt || 0) - new Date(a.lastStaged || a.createdAt || 0);
  const thumb = l => {
    const t = (l.thumbnails || []).find(x => x.stagedUrl);
    return t ? `<img src="${esc(t.thumbnailUrl || t.stagedUrl)}" alt="" loading="lazy">` : 'No staged image yet';
  };

  async function enabled(userId) {
    try {
      const query = getSupabase().from('subscriber_features').select('enabled').eq('user_id', userId).eq('feature', FEATURE).maybeSingle();
      const res = await Promise.race([query, new Promise(r => setTimeout(() => r(null), 4000))]);
      return !!(res && !res.error && res.data && res.data.enabled);
    } catch (e) { return false; }
  }

  // Called by showMainApp() after sign-in. Work already open in this tab is left where it is.
  async function enter(user) {
    if (!(await enabled(user.id))) return;
    if (!_currentUser || _currentUser.id !== user.id) return;
    const first = !on || forUser !== user.id;
    on = true; forUser = user.id;
    document.body.classList.add('ux-on');
    if (!barText) barText = $('compliance-bar-text')?.textContent || '';
    buildNav(); watchNotices(); watchHeader();
    if (hasWork() || SESSION.projectId) { showContext(); toolNotices(); }
    else if (first || !view) go('dashboard');
  }

  function leave() {
    if (observer) { observer.disconnect(); observer = null; }
    releaseNotices();
    resetBar();
    if (sizeWatch) { sizeWatch.disconnect(); sizeWatch = null; }
    stopToolWatch(); closeLightbox(); tool = null;
    Object.keys(images).forEach(k => delete images[k]);
    ['ux-nav', 'ux-account', 'ux-page', 'ux-context', 'ux-tool-notices'].forEach(id => $(id)?.remove());
    document.body.classList.remove('ux-on');
    on = false; forUser = null; view = null; currentId = null; loadError = '';
  }

  // ── Navigation frame ───────────────────────────────────
  function buildNav() {
    if ($('ux-nav')) return;
    const right = document.querySelector('.header .header-right');
    const nav = document.createElement('nav');
    nav.id = 'ux-nav'; nav.className = 'ux-nav'; nav.setAttribute('aria-label', 'Main');
    nav.innerHTML = `
      <button type="button" class="ux-navlink btn-ghost" data-go="dashboard">Dashboard</button>
      <button type="button" class="ux-navlink btn-ghost" data-go="listings">My Listings</button>
      <a class="ux-navlink btn-ghost" href="/agent-marketing.html" target="_blank" rel="noopener">Agent Marketing</a>
      <a class="ux-navlink btn-ghost" href="/gallery.html" target="_blank" rel="noopener">Gallery</a>`;
    const acct = document.createElement('details');
    acct.id = 'ux-account'; acct.className = 'ux-menu ux-account';
    acct.innerHTML = `<summary class="ux-navlink btn-ghost">Account</summary><div class="ux-menu-list">
      <button type="button" data-proxy="header-branding-btn">Branding</button>
      <button type="button" data-proxy="header-billing-btn">Billing</button>
      <button type="button" data-proxy="header-getting-started-btn">Getting Started</button>
      <button type="button" data-proxy="header-faq-btn">FAQ</button>
      <button type="button" data-proxy="header-signout-btn">Sign Out</button></div>`;
    right.prepend(nav);
    right.appendChild(acct);
    nav.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });
    acct.addEventListener('click', e => { const b = e.target.closest('[data-proxy]'); if (b) { acct.open = false; $(b.dataset.proxy).click(); } });
  }
  function resetBar() { const bar = $('compliance-bar-text'); if (bar && barText) bar.textContent = barText; }
  function markNav() {
    document.querySelectorAll('#ux-nav [data-go]').forEach(b => {
      const active = b.dataset.go === view || (view === 'workspace' && b.dataset.go === 'listings');
      if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }

  function watchHeader() {
    const header = document.querySelector('.header');
    const set = () => document.documentElement.style.setProperty('--ux-header-h', header.offsetHeight + 'px');
    set();
    if (!sizeWatch && root.ResizeObserver) { sizeWatch = new ResizeObserver(set); sizeWatch.observe(header); }
  }

  // ── Recovery notices: the existing Hero Shot and video notices, shown on the Dashboard instead of floating ──
  const NOTICES = '#hs-recovered, #pending-video-banner';
  function adoptNotices() {
    const slot = $('ux-notices') || $('ux-tool-notices');
    if (slot) document.querySelectorAll(NOTICES).forEach(el => { if (el.parentNode !== slot) slot.appendChild(el); });
  }
  function releaseNotices() { document.querySelectorAll('.ux-notices > *').forEach(el => document.body.appendChild(el)); }
  function watchNotices() {
    if (observer) return;
    observer = new MutationObserver(adoptNotices);
    observer.observe(document.body, { childList: true });
  }

  // ── Views ──────────────────────────────────────────────
  function page() {
    let el = $('ux-page');
    if (!el) {
      el = document.createElement('main');
      el.id = 'ux-page'; el.className = 'ux-page';
      el.addEventListener('click', onClick);
      el.addEventListener('input', e => { if (e.target.id === 'ux-search') { _dbSearch = e.target.value; renderList(); } });
      el.addEventListener('change', e => { if (e.target.id === 'ux-sort') { _dbSort = e.target.value; renderList(); } });
      document.body.appendChild(el);
    }
    return el;
  }

  function go(next, id) {
    releaseNotices();
    resetBar(); // the project line belongs to the staging tool
    $('ux-tool-notices')?.remove();
    view = next; currentId = id || null; tool = null;
    stopToolWatch(); closeLightbox();
    $('app-container').classList.add('hidden');
    $('ux-context')?.remove();
    $('dashboard-page')?.remove();
    page(); markNav(); render(); load();
    window.scrollTo(0, 0);
  }

  async function load() {
    if (loading) return;
    loading = true;
    const owner = forUser;
    try {
      const token = readStoredSessionDirect()?.access_token;
      if (!token) throw new Error('Your session expired. Please sign in again.');
      const res = await fetch('/.netlify/functions/get-user-listings', { headers: { 'Authorization': 'Bearer ' + token } });
      if (!res.ok) throw new Error('Your listings could not be loaded.');
      const data = await res.json();
      if (owner !== forUser) return; // signed out or switched account while loading
      _dashboardData = data; loadError = '';
      Object.keys(images).forEach(k => delete images[k]);
    } catch (e) {
      if (owner === forUser) loadError = e.message || 'Your listings could not be loaded.';
    } finally { loading = false; }
    if (on && $('ux-page')) render();
  }

  function render() {
    const el = $('ux-page');
    if (!el) return;
    const focused = document.activeElement?.id === 'ux-compliance';
    releaseNotices();
    if (!_dashboardData) {
      el.innerHTML = loadError
        ? `<div class="ux-panel ux-note ux-error">${esc(loadError)} <button type="button" class="ux-btn" data-act="retry">Try again</button></div>`
        : '<div class="ux-note">Loading your listings…</div>';
      return;
    }
    if (view === 'listings') renderListings(el);
    else if (view === 'workspace') renderWorkspace(el);
    else renderDashboardView(el);
    adoptNotices();
    if (focused) $('ux-compliance')?.focus({ preventScroll: true });
  }

  function renderDashboardView(el) {
    const s = _dashboardData.stats || {};
    const live = listings().filter(l => !l.hidden);
    const first = String(s.userName || '').split(/[ @]/)[0];
    const byStatus = STATUS_FILTER_ORDER.map(k => [k, live.filter(l => statusOf(l) === k).length]).filter(x => x[1]);
    const sub = _userRecord?.subscription_status;
    const plan = sub === 'package' ? '' : (s.plan || 'Solo');
    const smart = ($('header-smart-correct-badge')?.textContent || '').trim();
    const recent = [...live].sort(byUpdated).slice(0, 10);
    el.innerHTML = `
      <div class="ux-head">
        <h1 class="ux-title">Welcome back${first ? ', ' + esc(first) : ''}</h1>
        <button type="button" class="ux-btn ux-btn-gold" data-act="new">New listing</button>
      </div>
      ${hasWork() ? `<div class="ux-panel ux-resume"><div><b>Work open in this tab</b><div class="ux-sub">${esc(SESSION.projectAddress || 'Photos not yet tied to a property')}</div></div>
        <button type="button" class="ux-btn ux-btn-primary" data-act="resume">Return to it</button></div>` : ''}
      <section class="ux-waiting" aria-label="Waiting for you"><h2 class="ux-h2">Waiting for you</h2><div id="ux-notices" class="ux-notices"></div></section>
      <div class="ux-panel ux-stats">
        <div class="ux-stat"><div class="ux-stat-label">Images available</div><div class="ux-stat-value">${esc(s.creditsRemaining ?? '—')}</div><div class="ux-stat-line">${smart ? esc(smart) : ''}</div></div>
        <div class="ux-stat"><div class="ux-stat-label">Listings</div><div class="ux-stat-value">${s.totalListings || 0}</div>
          <div class="ux-stat-line">${byStatus.map(([k, n]) => `<button type="button" class="ux-chiplink" data-act="status" data-status="${k}">${n} ${LISTING_STATUS_META[k].label.toLowerCase()}</button>`).join('')}
          <span>${count(s.totalImageSets || 0, 'staged image set')}</span></div></div>
        <div class="ux-stat"><div class="ux-stat-label">${['package', 'trial'].includes(sub) ? 'Plan' : 'Subscription'}</div>
          <div class="ux-stat-value ux-small">${esc(plan)} ${subscriptionStatusChip()}</div>
          <div class="ux-stat-line"><button type="button" class="ux-chiplink" data-act="billing">Manage billing</button></div></div>
      </div>
      <h2 class="ux-h2">Recently updated <button type="button" class="ux-btn ux-btn-link" data-act="all">All listings</button></h2>
      ${recent.length ? `<div class="ux-tiles">${recent.map(l => `
        <button type="button" class="ux-tile" data-act="open" data-id="${l.id}"><div class="ux-tile-img">${thumb(l)}</div>
          <div class="ux-tile-body"><b title="${esc(l.address)}">${esc(l.address)}</b><span>${pill(l)} ${count(l.imageCount, 'image set')}</span></div></button>`).join('')}</div>`
        : '<div class="ux-panel ux-note">No listings yet. Choose New listing to search for your first property.</div>'}`;
  }

  // ── My Listings: same search, status, tier, archive and sort rules as before ──
  function filtered() {
    const q = (_dbSearch || '').toLowerCase();
    return listings().filter(l => {
      const tier = _dbFilter === 'all' || l.tier === _dbFilter;
      if (q) return tier && l.address.toLowerCase().includes(q); // a search finds any status, archived too
      if (_dbStatusFilter === 'archived') return tier && l.hidden === true;
      return tier && !l.hidden && (_dbStatusFilter === 'all' || statusOf(l) === _dbStatusFilter);
    }).sort((a, b) => _dbSort === 'address' ? a.address.localeCompare(b.address)
      : _dbSort === 'status' ? statusOf(a).localeCompare(statusOf(b)) : byUpdated(a, b));
  }

  function chips(act, items, selected) {
    return items.map(([value, label]) => `<button type="button" class="ux-chip" data-act="${act}" data-value="${value}" aria-pressed="${value === selected}">${label}</button>`).join('');
  }

  function renderListings(el) {
    const focus = document.activeElement?.id === 'ux-search';
    const hasTiers = listings().some(l => l.tier === 'team' || l.tier === 'brokerage');
    el.innerHTML = `
      <div class="ux-head"><h1 class="ux-title">My Listings</h1><button type="button" class="ux-btn ux-btn-gold" data-act="new">New listing</button></div>
      <div class="ux-filterbar"><div class="ux-toolbar">
        <input id="ux-search" class="ux-field ux-search" type="search" placeholder="Search by address" aria-label="Search by address" value="${esc(_dbSearch)}" autocomplete="off">
        <select id="ux-sort" class="ux-field" aria-label="Sort listings">
          ${[['updated', 'Last updated'], ['address', 'Address A–Z'], ['status', 'Status']].map(([v, t]) => `<option value="${v}" ${_dbSort === v ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </div>
      <div class="ux-chips" role="group" aria-label="Filter by status">${chips('filter-status',
        [['all', 'All'], ...STATUS_FILTER_ORDER.map(k => [k, LISTING_STATUS_META[k].label]), ['archived', 'Archived']], _dbStatusFilter)}</div>
      ${hasTiers ? `<div class="ux-chips" role="group" aria-label="Filter by plan">${chips('filter-tier', [['all', 'All plans'], ['solo', 'Solo'], ['team', 'Team'], ['brokerage', 'Brokerage']], _dbFilter)}</div>` : ''}</div>
      <div id="ux-list" class="ux-list"></div>`;
    renderList();
    if (focus) { const i = $('ux-search'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  }

  function moreMenu(l) {
    const item = (act, label) => `<button type="button" data-act="${act}" data-id="${l.id}">${label}</button>`;
    return `<details class="ux-menu"><summary class="ux-btn">More</summary><div class="ux-menu-list">
      ${l.projectId ? item('images', 'View images') : ''}
      ${l.hiddenCount ? item('hidden', `Hidden images (${l.hiddenCount})`) : ''}
      ${item('video', 'Create video or Reel')}
      ${l.projectId ? item('qr', 'Download QR code') : ''}
      ${item('details', (l.beds != null || l.baths != null || l.sqft != null || l.yearBuilt != null) ? 'Edit details' : 'Add details')}
      ${item('change-status', 'Change status')}
      ${l.hidden ? item('restore', 'Restore') : (ARCHIVABLE_FROM.includes(statusOf(l)) ? item('archive', 'Archive') : '')}
    </div></details>`;
  }

  function renderList() {
    const box = $('ux-list');
    if (!box) return;
    const rows = filtered();
    box.innerHTML = rows.length ? rows.map(l => `
      <article class="ux-panel ux-card" data-project-id="${esc(l.projectId || '')}">
        <div class="ux-thumb">${thumb(l)}</div>
        <div>
          <button type="button" class="ux-card-addr" data-act="open" data-id="${l.id}">${esc(l.address)}</button>
          <div class="ux-card-line">${pill(l)}${l.tier && l.tier !== 'solo' ? `<span>${esc(l.tier[0].toUpperCase() + l.tier.slice(1))}</span>` : ''}${listingDetailsLine(l) ? `<span>${listingDetailsLine(l)}</span>` : ''}</div>
          <div class="ux-card-line"><span>${count(l.imageCount, 'staged image set')}</span><span>Updated ${fmt(l.lastStaged || l.createdAt)}</span>${l.complianceUrl ? '<span class="ux-ok">Compliance page and QR active</span>' : ''}</div>
        </div>
        <div class="ux-actions">
          ${l.complianceUrl ? `<a class="ux-btn" href="${esc(l.complianceUrl)}" target="_blank" rel="noopener">Compliance page</a>` : ''}
          ${moreMenu(l)}
          <button type="button" class="ux-btn ux-btn-primary" data-act="open" data-id="${l.id}">Open</button>
        </div>
      </article>`).join('')
      : `<div class="ux-panel ux-note">No listings found${_dbSearch ? ' matching “' + esc(_dbSearch) + '”' : ''}.</div>`;
  }

  // ── Step bar: the same place in the Workspace and the staging tool, with the main action at its right end ──
  const STEPS = [['overview', 'Overview'], ['photos', 'Photos'], ['staging', 'Staging'], ['presets', 'Presets'], ['hero', 'Hero Shots'], ['video', 'Videos & Reels'], ['compliance', 'Compliance']];
  function stepBar(l, current, action) {
    return `<div class="ux-steps-top"><button type="button" class="ux-btn ux-btn-link" data-act="all">My Listings</button>
        <h1 class="ux-steps-title" title="${esc(l.address)}">${esc(l.address)}</h1>${pill(l)}</div>
      <div class="ux-steps-row"><nav class="ux-steplist" aria-label="Listing workflow">${STEPS.map(([k, t]) =>
        `<button type="button" class="ux-step" data-act="${k}" data-id="${l.id}" ${k === current ? 'aria-current="step"' : ''}>${t}</button>`).join('')}</nav>
      ${action ? `<button type="button" class="ux-btn ux-btn-primary ux-primary" data-act="${action[0]}" data-id="${l.id}">${action[1]}</button>` : ''}</div>`;
  }

  function imageList(l) {
    if (images[l.id]) return images[l.id].list;
    return (l.thumbnails || []).filter(t => t.stagedUrl);
  }
  async function loadImages(l) {
    if (!l.projectId || images[l.id]) return;
    images[l.id] = { list: (l.thumbnails || []).filter(t => t.stagedUrl) };
    const entry = images[l.id];
    try {
      const token = await getDashboardAuthToken();
      if (!token) return;
      const res = await fetch(`/.netlify/functions/hide-image?action=list-visible&projectId=${encodeURIComponent(l.projectId)}`, { headers: { 'Authorization': 'Bearer ' + token } });
      if (!res.ok) return;
      const list = ((await res.json()).visibleImages || []).filter(t => t.stagedUrl);
      if (images[l.id] !== entry || !list.length) return;
      entry.list = list;
      if (view === 'workspace' && currentId === l.id) render();
    } catch (e) { /* the thumbnails already shown stay */ }
  }

  function renderWorkspace(el) {
    const l = find(currentId);
    if (!l) { el.innerHTML = '<div class="ux-panel ux-note">That listing is not available. <button type="button" class="ux-btn" data-act="all">All listings</button></div>'; return; }
    const open = SESSION.projectId === l.projectId && hasWork();
    const list = imageList(l);
    const details = listingDetailsLine(l);
    el.innerHTML = `
      <div class="ux-steps">${stepBar(l, 'overview', open && SESSION.rooms.length ? ['staging', 'Continue staging'] : ['photos', 'Upload photos'])}</div>
      ${l.own === false ? '<div class="ux-panel ux-resume"><div>This project belongs to another agent. Photos, staging and Hero Shots open a separate project of your own at this address.</div></div>' : ''}
      <div class="ux-work">
        <section aria-label="Staged images">
          <h2 class="ux-h2">Staged images (${Math.max(l.imageCount, list.length)}) <button type="button" class="ux-btn ux-btn-link" data-act="images" data-id="${l.id}">Manage images</button></h2>
          ${list.length ? `<div class="ux-grid">${list.map((t, i) => `<button type="button" class="ux-shot" data-act="view" data-id="${l.id}" data-index="${i}"><img src="${esc(t.thumbnailUrl || t.stagedUrl)}" alt="" loading="lazy"><span>${esc(t.roomName || 'Room')}</span></button>`).join('')}</div>`
            : '<div class="ux-panel ux-note">Final images appear here once you generate them.</div>'}
        </section>
        <aside class="ux-side">
          <section class="ux-panel" id="ux-compliance" tabindex="-1" aria-label="Compliance">
            <h2>Compliance</h2>
            <p>${l.complianceUrl ? 'Public page and QR code are active. The page stays live whatever the listing status.' : 'The page is created with the first final image.'}</p>
            ${l.complianceUrl ? `<a class="ux-btn" href="${esc(l.complianceUrl)}" target="_blank" rel="noopener">View compliance page</a>` : ''}
            ${l.projectId ? `<button type="button" class="ux-btn" data-act="qr" data-id="${l.id}">Download QR code</button>` : ''}
            ${l.projectId ? `<a class="ux-btn" href="/.netlify/functions/generate-closing-card?address=${encodeURIComponent(l.address)}&projectId=${encodeURIComponent(l.projectId)}" download>Download video closing card</a>` : ''}
            ${l.hiddenCount ? `<button type="button" class="ux-btn" data-act="hidden" data-id="${l.id}">Hidden images (${l.hiddenCount})</button>` : ''}
          </section>
          <section class="ux-panel" aria-label="Listing details">
            <h2>Listing details</h2>
            <p>${details || 'No beds, baths or size added yet.'}${l.mlsNumber ? '<br>MLS ' + esc(l.mlsNumber) : ''}</p>
            <button type="button" class="ux-btn" data-act="details" data-id="${l.id}">${details ? 'Edit details' : 'Add details'}</button>
            <button type="button" class="ux-btn" data-act="change-status" data-id="${l.id}">Change status</button>
            ${l.hidden ? `<button type="button" class="ux-btn" data-act="restore" data-id="${l.id}">Restore</button>` : (ARCHIVABLE_FROM.includes(statusOf(l)) ? `<button type="button" class="ux-btn" data-act="archive" data-id="${l.id}">Archive</button>` : '')}
          </section>
        </aside>
      </div>`;
    loadImages(l);
  }

  // ── Lightbox ───────────────────────────────────────────
  function closeLightbox() { $('ux-lightbox')?.remove(); }
  function openLightbox(l, start) {
    const list = imageList(l);
    if (!list.length) return;
    closeLightbox();
    let i = start;
    const back = document.activeElement;
    const box = document.createElement('div');
    box.id = 'ux-lightbox'; box.className = 'ux-lightbox';
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Staged image');
    box.innerHTML = `<button type="button" class="ux-btn" data-lb="close">Close</button><button type="button" class="ux-btn" data-lb="prev" aria-label="Previous image">Previous</button>
      <figure><img alt=""><figcaption></figcaption></figure><button type="button" class="ux-btn" data-lb="next" aria-label="Next image">Next</button>`;
    const show = () => {
      const t = list[i];
      box.querySelector('img').src = t.stagedUrl; box.querySelector('img').alt = t.roomName || 'Room';
      box.querySelector('figcaption').textContent = `${t.roomName || 'Room'}, ${i + 1} of ${list.length}`;
    };
    const step = n => { i = (i + n + list.length) % list.length; show(); };
    const close = () => { box.remove(); if (back && back.focus) back.focus(); };
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-lb]');
      if (b) { if (b.dataset.lb === 'close') close(); else step(b.dataset.lb === 'next' ? 1 : -1); }
      else if (e.target === box) close();
    });
    box.addEventListener('keydown', e => {
      if (e.key === 'Escape') close(); else if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'Tab') { const f = [...box.querySelectorAll('button')]; const k = f.indexOf(document.activeElement); e.preventDefault(); f[(k + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus(); }
    });
    show();
    document.body.appendChild(box);
    box.querySelector('[data-lb=close]').focus();
  }

  // ── Into the existing staging tool ─────────────────────
  function showTool(step, label) {
    releaseNotices(); closeLightbox();
    $('ux-page')?.remove();
    view = null; tool = label || null; markNav();
    $('app-container').classList.remove('hidden');
    if (SESSION.projectAddress) continueToUpload(); else resetBar(); // sets the project line in the compliance bar
    showStep(step);
    showContext();
    toolNotices();
    window.scrollTo(0, 0);
  }

  function toolNotices() {
    if (!$('ux-tool-notices')) {
      const slot = document.createElement('div');
      slot.id = 'ux-tool-notices'; slot.className = 'ux-notices ux-tool-notices';
      const bar = $('ux-context');
      if (bar) bar.after(slot); else $('app-container').prepend(slot);
    }
    adoptNotices();
  }

  const visible = id => { const e = $(id); return !!e && !e.classList.contains('hidden'); };
  // The main action of whichever step the tool is on. Each one presses the page's own control.
  function toolAction() {
    if (visible('step-upload')) return visible('upload-actions') ? ['tool-intake', 'Begin session setup'] : ['tool-choose', 'Choose photos'];
    if (visible('step-mapping')) return ['tool-map', 'Confirm room map'];
    if (visible('step-staging')) return ['tool-more', 'Add more rooms'];
    return null;
  }
  function currentStep() {
    if (visible('step-staging')) return tool === 'presets' || tool === 'hero' ? tool : 'staging';
    if (visible('step-intake') || visible('step-mapping')) return 'staging';
    return 'photos';
  }

  function stopToolWatch() { if (toolWatch) { toolWatch.disconnect(); toolWatch = null; } }
  function showContext() {
    stopToolWatch();
    $('ux-context')?.remove();
    const l = listings().find(x => x.projectId && x.projectId === SESSION.projectId);
    if (!l) return;
    const bar = document.createElement('div');
    bar.id = 'ux-context'; bar.className = 'ux-steps ux-context';
    bar.addEventListener('click', onClick);
    $('app-container').prepend(bar);
    let last = '';
    const draw = () => {
      const html = stepBar(l, currentStep(), toolAction());
      if (html === last) return;
      last = html; bar.innerHTML = html;
      const at = bar.querySelector('[aria-current="step"]'), row = bar.querySelector('.ux-steplist');
      if (at && row) row.scrollLeft = Math.max(0, at.offsetLeft - row.offsetLeft - 40); // keep the current step in view on a phone
    };
    draw();
    toolWatch = new MutationObserver(draw);
    ['step-upload', 'step-intake', 'step-mapping', 'step-staging', 'upload-actions'].forEach(id => toolWatch.observe($(id), { attributes: true, attributeFilter: ['class'] }));
  }

  const replaceWork = () => !hasWork() || window.confirm('This replaces the photos and drafts open in this tab. Continue?');

  // Loads this listing's own project. The lookup is the one Property Search uses, so the Listing Package gate still applies.
  // It never creates a project.
  function arrive(step, label) {
    const rooms = SESSION.rooms.length;
    showTool(step !== 'auto' ? step : rooms ? 'step-staging' : 'step-upload', label);
    if (!rooms && label === 'presets') showToast('Add camera-ready photos, then choose Use As-Is → Presets.', '');
    if (!rooms && label === 'hero') showToast('Hero Shots start from a room in the queue. Add photos first.', '');
  }

  async function openProject(l, step, label) {
    if (SESSION.projectId === l.projectId) { arrive(step, label); return; }
    if (!replaceWork()) return;
    if (l.own === false) {
      resetSession(); showTool('step-property');
      $('addr-input').value = l.address;
      lookupOrCreateProject(l.address);
      return;
    }
    const userId = forUser;
    let data = null;
    try {
      const res = await fetch('/.netlify/functions/project-manage?action=lookup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address: l.address, userId }),
      });
      if (res.ok) data = await res.json();
    } catch (e) { data = null; }
    if (userId !== forUser) return;
    if (!data) { showToast('This listing could not be opened. Please try again.', 'error'); return; }
    resetSession();
    if (data.packageRequired) { showTool('step-property'); $('addr-input').value = l.address; showPackageRequiredCard(l.address); return; }
    SESSION.projectId = l.projectId;
    SESSION.listingId = l.id;
    SESSION.projectAddress = l.address;
    SESSION.complianceUrl = l.complianceUrl || null;
    SESSION.projectStatus = 'existing';
    SESSION.isProspecting = false;
    updateSessionButtons();
    arrive(step, label);
  }

  function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act, l = find(b.dataset.id);
    b.closest('details')?.removeAttribute('open');
    const address = l ? l.address.replace(/['"]/g, '') : '';
    switch (act) {
      case 'retry': loadError = ''; render(); load(); break;
      case 'new': if (replaceWork()) { resetSession(); resetBar(); showTool('step-property'); } break;
      case 'resume': showTool(SESSION.rooms.length ? 'step-staging' : 'step-upload'); break;
      case 'all': go('listings'); break;
      case 'billing': showBillingModal(); break;
      case 'status': _dbStatusFilter = b.dataset.status; _dbSearch = ''; go('listings'); break;
      case 'filter-status': _dbStatusFilter = b.dataset.value; render(); break;
      case 'filter-tier': _dbFilter = b.dataset.value; render(); break;
      case 'open': go('workspace', l.id); break;
      case 'photos': openProject(l, 'step-upload', 'photos'); break;
      case 'staging': case 'presets': case 'hero': openProject(l, 'auto', act); break;
      case 'overview': go('workspace', l.id); break;
      case 'view': openLightbox(l, Number(b.dataset.index)); break;
      case 'tool-intake': startIntake(); break;
      case 'tool-choose': fileInput.click(); break;
      case 'tool-map': confirmMapping(); break;
      case 'tool-more': continueProject(); break;
      case 'video': openVideoBuilderFor(l.id, l.projectId || ''); break;
      case 'compliance': if (view !== 'workspace') go('workspace', l.id); $('ux-compliance')?.scrollIntoView({ block: 'nearest' }); $('ux-compliance')?.focus({ preventScroll: true }); break;
      case 'images': openListingImages(l.id, l.projectId); break;
      case 'hidden': openHiddenImages(l.id, l.projectId); break;
      case 'qr': downloadQR(l.projectId, address); break;
      case 'details': openDetailsModal(l.id); break;
      case 'change-status': openStatusModal(l.id, address, statusOf(l)); break;
      case 'archive': archiveListing(l.id, address); break;
      case 'restore': restoreListing(l.id, address); break;
    }
  }

  // Close an open menu when the pointer goes elsewhere or Escape is pressed.
  document.addEventListener('click', e => { document.querySelectorAll('.ux-menu[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; }); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.ux-menu[open]').forEach(d => { d.open = false; }); });

  // The existing dialogs refresh the old page after a change, and older buttons open it. With the switch on, both come here.
  const oldLoad = root.loadDashboardData, oldShow = root.showDashboard;
  root.loadDashboardData = function () { return on ? load() : oldLoad.apply(this, arguments); };
  root.showDashboard = function () { if (!on) return oldShow.apply(this, arguments); go('listings'); };

  root.sspUX = { enter, leave, go, isOn: () => on };
  // If sign-in finished before this file loaded, start now.
  if (_currentUser && !$('app-container').classList.contains('hidden')) enter(_currentUser);
})(window);

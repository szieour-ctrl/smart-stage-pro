/* ssp-ux.js — UX-001 Phase 1 (Dec 23, 2026). Navigation frame, Subscriber Dashboard, My Listings and Listing Workspace.
 * Presentation only. Data comes from get-user-listings, and every action calls the function the page already uses, so
 * generation, rendering, billing, credits, security and compliance behave as before.
 * On only for accounts whose server-controlled app_metadata has ux001: true (a subscriber cannot write app_metadata).
 * Anything else, or any error, leaves it off. */
(function (root) {
  'use strict';
  let barText = '';
  let marketing = false, reels = [], category = 'all', brandWatch = null, badgeWatch = null;
  let workLoaded = false;
  let usage = {}, waiting = [], made = { rendering: [], completed: [] }, intent = null, intentWatch = null;
  const extras = {}; // listing id -> saved photos and video work, read once per visit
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
  const photosOf = l => { const s = (l.thumbnails || []).filter(x => x.stagedUrl); return s.length ? s : (l.cameraPhotos || []); };
  const imageLine = l => !l.imageCount && l.cameraCount ? count(l.cameraCount, 'Camera Ready photo') : count(l.imageCount, 'staged image set');
  const thumb = l => {
    const t = photosOf(l)[0];
    return t ? `<img src="${esc(t.thumbnailUrl || t.stagedUrl)}" alt="" loading="lazy">` : '<span class="ux-empty-photo">No photos yet</span>';
  };
  const icon = d => `<svg class="ux-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  const ICON = {
    images: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9.5h.01', page: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7',
    qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 20h2', edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    status: 'M5 21V4M5 4h12l-2 4 2 4H5', more: 'M5 12h.01M12 12h.01M19 12h.01',
    stage: 'M4 17v-5a2 2 0 0 1 4 0v2h8v-2a2 2 0 0 1 4 0v5H4zM6 17v2M18 17v2M7 11V7h10v4', video: 'M4 6h11v12H4zM15 10l5-3v10l-5-3',
    market: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  };

  // The switch lives in the account's app_metadata, read fresh from the sign-in service.
  async function enabled(userId) {
    try {
      const res = await Promise.race([getSupabase().auth.getUser(), new Promise(r => setTimeout(() => r(null), 4000))]);
      const u = res && !res.error && res.data && res.data.user;
      if (!(u && u.id === userId && u.app_metadata && u.app_metadata.ux001 === true)) return false;
      return true;
    } catch (e) { return false; }
  }

  // Called by showMainApp() after sign-in. Work already open in this tab is left where it is.
  async function enter(user) {
    if (forUser && forUser !== user.id) leave(); // another account in this tab: nothing of the last one stays
    if (!(await enabled(user.id))) return;
    if (!_currentUser || _currentUser.id !== user.id) return;
    const first = !on || forUser !== user.id;
    on = true; forUser = user.id;
    document.body.classList.add('ux-on');
    if (!barText) barText = $('compliance-bar-text')?.textContent || '';
    buildNav(); watchHeader(); watchBrand(); watchBadges(); checkMarketing();
    if (hasWork() || SESSION.projectId) showContext();
    else if (first || !view) go('dashboard');
    if (first) loginNotice();
  }

  // Agent Marketing is offered only where its own server check says yes (the same question its page asks).
  async function checkMarketing() {
    const owner = forUser;
    try {
      const token = readStoredSessionDirect()?.access_token;
      const res = await fetch('/.netlify/functions/agent-marketing-project?schema=1', { headers: { 'Authorization': 'Bearer ' + token } });
      if (owner !== forUser) return;
      marketing = res.ok;
    } catch (e) { marketing = false; }
    const link = $('ux-nav-marketing');
    if (link) link.hidden = !marketing;
    if ($('ux-page') && view === 'dashboard') render();
  }

  // The subscriber's brokerage or custom colours, not ours, drive the accent and the main buttons.
  function applyBrand() {
    const p = typeof _headerBrand !== 'undefined' && _headerBrand.profile;
    const style = document.body.style;
    if (!style || !style.setProperty) return;
    const hex = v => /^#[0-9a-fA-F]{6}$/.test(v || '') ? v : null;
    const primary = p && hex(p.brandPrimary), secondary = p && hex(p.brandSecondary), border = p && hex(p.brandBorder);
    // Buttons carry white text, so take the first brand colour that white stays readable on.
    const lum = c => [1, 3, 5].map(i => parseInt(c.substr(i, 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
    const dark = [primary, secondary].find(c => c && 1.05 / (lum(c) + 0.05) >= 4.5);
    const accent = primary && !/^#(fff|f[0-9a-f]f[0-9a-f]f[0-9a-f])$/i.test(primary) ? primary : border;
    if (dark) style.setProperty('--ux-strong', dark); else style.removeProperty('--ux-strong');
    if (accent) style.setProperty('--ux-accent', accent); else style.removeProperty('--ux-accent');
  }
  function watchBrand() {
    applyBrand();
    if (brandWatch) return;
    brandWatch = new MutationObserver(applyBrand);
    brandWatch.observe(document.head, { childList: true });
  }
  const smartText = () => (($('header-smart-correct-badge')?.textContent || '').match(/\d+ of \d+[^)]*/) || [''])[0].trim();
  function watchBadges() {
    const el = $('header-smart-correct-badge');
    if (badgeWatch || !el) return;
    badgeWatch = new MutationObserver(() => { const t = $('ux-smart'); if (t && smartText()) t.textContent = smartText(); });
    badgeWatch.observe(el, { childList: true, characterData: true, subtree: true });
  }

  function leave() {
    forgetNotice(); workLoaded = false;
    resetBar();
    if (sizeWatch) { sizeWatch.disconnect(); sizeWatch = null; }
    stopToolWatch(); closeLightbox(); closePicker(); tool = null;
    if (brandWatch) { brandWatch.disconnect(); brandWatch = null; }
    if (badgeWatch) { badgeWatch.disconnect(); badgeWatch = null; }
    Object.keys(extras).forEach(k => delete extras[k]); marketing = false; reels = []; category = 'all';
    library?.reset(); root.sspStudio?.reset(); root.sspDrafts?.reset(); document.body.classList.remove('ux-studio');
    usage = {}; waiting = []; made = { rendering: [], completed: [] }; endIntent();
    document.body.style.removeProperty('--ux-strong'); document.body.style.removeProperty('--ux-accent');
    Object.keys(images).forEach(k => delete images[k]);
    ['ux-nav', 'ux-quick', 'ux-account', 'ux-page', 'ux-context'].forEach(id => $(id)?.remove());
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
      <button type="button" class="ux-navlink btn-ghost" data-go="listings"><span class="ux-wordy">My </span>Listings</button>
      <button type="button" class="ux-navlink btn-ghost" data-go="studio">Videos &amp; Reels</button>
      <a id="ux-nav-marketing" class="ux-navlink btn-ghost" href="/agent-marketing.html" target="_blank" rel="noopener" hidden><span class="ux-wordy">Agent </span>Marketing</a>
      <button type="button" class="ux-navlink btn-ghost" data-go="gallery">Gallery</button>`;
    const acct = document.createElement('details');
    acct.id = 'ux-account'; acct.className = 'ux-menu ux-account';
    acct.innerHTML = `<summary class="ux-navlink btn-ghost">Account</summary><div class="ux-menu-list">
      <button type="button" data-proxy="header-branding-btn">Branding</button>
      <button type="button" data-proxy="header-billing-btn">Billing</button>
      <button type="button" data-proxy="header-getting-started-btn">Getting Started</button>
      <button type="button" data-proxy="header-faq-btn">FAQ</button>
      <button type="button" data-proxy="header-signout-btn">Sign Out</button></div>`;
    // Wide screens show the account destinations as links; narrower ones keep them in the Account menu.
    const quick = document.createElement('nav');
    quick.id = 'ux-quick'; quick.className = 'ux-quick'; quick.setAttribute('aria-label', 'Account');
    quick.innerHTML = [...acct.querySelectorAll('[data-proxy]')].map(b => `<button type="button" class="ux-navlink btn-ghost" data-proxy="${b.dataset.proxy}">${b.textContent}</button>`).join('');
    quick.addEventListener('click', e => { const b = e.target.closest('[data-proxy]'); if (b) $(b.dataset.proxy).click(); });
    right.prepend(nav);
    right.appendChild(quick);
    right.appendChild(acct);
    nav.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });
    acct.addEventListener('click', e => { const b = e.target.closest('[data-proxy]'); if (b) { acct.open = false; $(b.dataset.proxy).click(); } });
  }
  function resetBar() { const bar = $('compliance-bar-text'); if (bar && barText) bar.textContent = barText; }
  function markNav() {
    document.querySelectorAll('#ux-nav [data-go]').forEach(b => {
      const active = b.dataset.go === view || (['workspace', 'photos', 'smart'].includes(view) && b.dataset.go === 'listings');
      if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }

  function watchHeader() {
    const header = document.querySelector('.header');
    const set = () => document.documentElement.style.setProperty('--ux-header-h', header.offsetHeight + 'px');
    set();
    if (!sizeWatch && root.ResizeObserver) { sizeWatch = new ResizeObserver(set); sizeWatch.observe(header); }
  }

  // ── Recovery and download notices ──────────────────────
  // Shown once after sign-in, at most 30 seconds, in the page flow so nothing is covered. The Dashboard and each
  // property keep the permanent record; the floating notices of the older interface are not shown here.
  const NOTICE_MS = 30000, NOTICE_FADE_MS = 1000;
  let noticeTimers = [], noticePoll = null;
  const noticeKey = () => 'ssp_login_notice_' + forUser;
  const noticeSeen = () => { try { return sessionStorage.getItem(noticeKey()) === '1'; } catch (e) { return false; } };
  function closeNotice() {
    noticeTimers.forEach(clearTimeout); noticeTimers = [];
    if (noticePoll) { clearInterval(noticePoll); noticePoll = null; }
    $('ux-login-notice')?.remove();
  }
  const heroSummary = () => (typeof HeroSub !== 'undefined' && HeroSub.summary ? HeroSub.summary() : null);
  function noticeLines() {
    const p = productions(), h = heroSummary(), out = [];
    const rendering = p.progress.filter(x => x.state === 'Rendering').length;
    if (p.ready.length) out.push(p.ready.length === 1 ? `${p.ready[0].kind} ready to download` : `${p.ready.length} videos and Reels ready to download`);
    if (rendering) out.push(rendering === 1 ? '1 video or Reel rendering' : `${rendering} videos and Reels rendering`);
    if (h) out.push(`${count(h.count, 'Hero Shot composition')} from an earlier session`);
    return out;
  }
  function showNotice(lines) {
    if (!on || noticeSeen()) return;
    try { sessionStorage.setItem(noticeKey(), '1'); } catch (e) {}
    const box = document.createElement('div');
    box.id = 'ux-login-notice'; box.className = 'ux-login-notice'; box.setAttribute('role', 'status');
    box.innerHTML = `<span>${lines.map(esc).join('. ')}. Your Dashboard keeps these.</span><button type="button" class="ux-btn ux-btn-small" aria-label="Dismiss notification">Dismiss</button>`;
    box.querySelector('button').onclick = closeNotice;
    document.querySelector('.header').after(box);
    noticeTimers = [setTimeout(() => box.classList.add('is-leaving'), NOTICE_MS - NOTICE_FADE_MS), setTimeout(closeNotice, NOTICE_MS)];
  }
  // Waits for the listings, video work and Hero Shot recovery to load, so one notice reports all of them.
  function loginNotice() {
    closeNotice();
    if (noticeSeen()) return;
    let ticks = 0;
    noticePoll = setInterval(() => {
      ticks++;
      const settled = !!_dashboardData && workLoaded && (typeof HeroSub === 'undefined' || !HeroSub.recovered || HeroSub.recovered());
      if (!settled && ticks < 40) return;
      clearInterval(noticePoll); noticePoll = null;
      const lines = noticeLines();
      if (lines.length) showNotice(lines);
    }, 500);
  }
  function forgetNotice() { if (forUser) { try { sessionStorage.removeItem(noticeKey()); } catch (e) {} } closeNotice(); }

  // ── Views ──────────────────────────────────────────────
  function page() {
    let el = $('ux-page');
    if (!el) {
      el = document.createElement('main');
      el.id = 'ux-page'; el.className = 'ux-page';
      el.addEventListener('click', onClick);
      el.addEventListener('click', e => library?.onClick(e));
      el.addEventListener('input', e => { if (e.target.id === 'ux-search') { _dbSearch = e.target.value; renderList(); } else library?.onInput(e); });
      el.addEventListener('change', e => { if (e.target.id === 'ux-sort') { _dbSort = e.target.value; renderList(); } else library?.onChange(e); });
      document.body.appendChild(el);
    }
    return el;
  }

  function go(next, id) {
    if (view && view !== next) closeNotice(); // not shown again when moving around the workspace
    resetBar(); // the project line belongs to the staging tool
    if (next !== 'workspace' || currentId !== id) category = 'all';
    library?.leaveView();
    view = next; currentId = id || null; tool = null;
    stopToolWatch(); closeLightbox(); closePicker(); endIntent();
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
      const res = await fetch('/.netlify/functions/get-user-listings?include=media', { headers: { 'Authorization': 'Bearer ' + token } });
      if (!res.ok) throw new Error('Your listings could not be loaded.');
      const data = await res.json();
      if (owner !== forUser) return; // signed out or switched account while loading
      _dashboardData = data; loadError = '';
      library?.refresh();
      Object.keys(images).forEach(k => delete images[k]);
      Object.keys(extras).forEach(k => delete extras[k]);
      loadReels(token, owner); loadUsage(token, owner); loadWork(token, owner);
    } catch (e) {
      if (owner === forUser) loadError = e.message || 'Your listings could not be loaded.';
    } finally { loading = false; }
    if (on && $('ux-page')) render();
  }

  function render() {
    const el = $('ux-page');
    if (!el) return;
    const focused = document.activeElement?.id === 'ux-compliance';
    if (!_dashboardData) {
      el.innerHTML = loadError
        ? `<div class="ux-panel ux-note ux-error">${esc(loadError)} <button type="button" class="ux-btn" data-act="retry">Try again</button></div>`
        : '<div class="ux-note">Loading your listings…</div>';
      return;
    }
    if (view === 'listings') renderListings(el);
    else if (view === 'workspace') renderWorkspace(el);
    else if (view === 'studio') renderStudio(el);
    else if (library && (view === 'photos' || view === 'smart') && find(currentId)) library[view](el, find(currentId));
    else if (library && view === 'gallery') library.gallery(el);
    else renderDashboardView(el);
    if (focused) $('ux-compliance')?.focus({ preventScroll: true });
  }

  // Listing Reels finished in the last 7 days and not yet downloaded.
  async function loadReels(token, owner) {
    try {
      const res = await fetch('/.netlify/functions/reel-recent', { headers: { 'Authorization': 'Bearer ' + token } });
      if (!res.ok) return;
      const list = (await res.json()).reels || [];
      if (owner !== forUser) return;
      reels = list.filter(r => !r.downloaded && r.listingId);
      if ($('ux-page')) render();
    } catch (e) { /* a reminder only */ }
  }
  // Plan usage, read from the same records the video builder and Reel step use. Nothing is counted here.
  async function getJson(url, token) {
    try { const res = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token } }); return res.ok ? await res.json() : null; }
    catch (e) { return null; }
  }
  async function loadUsage(token, owner) {
    const [video, reel] = await Promise.all([
      getJson('/.netlify/functions/video-job?action=balance&userId=' + encodeURIComponent(owner), token),
      getJson('/.netlify/functions/reel-quota', token),
    ]);
    if (owner !== forUser) return;
    usage = { video, reel };
    if ($('ux-page')) render();
  }
  async function loadWork(token, owner) {
    const [pending, list] = await Promise.all([
      getJson('/.netlify/functions/video-job?action=pending&userId=' + encodeURIComponent(owner), token),
      getJson('/.netlify/functions/production-list', token),
    ]);
    if (owner !== forUser) return;
    waiting = (pending && pending.jobs) || [];
    made = { rendering: (list && list.rendering) || [], completed: (list && list.completed) || [] };
    workLoaded = true;
    if ($('ux-page')) render();
  }

  // What is left of the included Videos and Reels, and what a Video costs, as the server applies it today.
  function allowance(kind) {
    const u = usage[kind];
    if (!u) return null;
    const used = kind === 'video' ? u.videoQuotaUsed : u.used, limit = kind === 'video' ? u.videoQuotaLimit : u.limit;
    if (typeof used !== 'number' || typeof limit !== 'number') return null;
    const status = kind === 'video' ? u.planStatus : u.plan;
    const lifetime = status === 'trial' || status === 'package';
    const left = Math.max(0, limit - used);
    // Prices come from the server, so the wording follows whatever billing is deployed.
    const images = n => n + (n === 1 ? ' Image' : ' Images');
    let note;
    if (kind === 'video') {
      if (lifetime) note = left ? 'Included video is free to download' : '1 Image each at first download';
      else if (typeof u.nextVideoImages === 'number') note = `Next video: ${images(u.nextVideoImages)} at first download`;
      else note = '1 Image each at first download';
    } else {
      const price = typeof u.extraPrice === 'number' ? (left ? u.includedPrice : u.extraPrice) : (left ? 0 : 1);
      note = price ? `Next Reel: ${images(price)} at download` : 'Included Reels have no Image charge';
    }
    if (u.videoQuotaShared || u.shared) note += ' (shared allotment)';
    return { left, limit, used, note, period: lifetime ? '' : ' this month' };
  }
  function usageStat(kind, label) {
    const a = allowance(kind);
    return `<div><dt>${label}</dt><dd>${a ? `<b>${a.left}</b> <span>of ${a.limit} left${a.period}</span><small>${a.note}</small>` : '—'}</dd></div>`;
  }

  // ── Videos & Reels workspace: every video and Reel belongs to a property ──
  const STALE = 2 * 3600 * 1000;
  function videoJobRow(j) {
    const stale = j.status !== 'complete' && Date.now() - new Date(j.created_at) > STALE;
    return { kind: 'Video', listingId: j.listing_id, address: j.address, date: j.created_at,
      state: j.status === 'complete' ? 'Ready to download' : stale ? 'Did not finish' : 'Rendering' };
  }
  function productions(listingId) {
    const videos = waiting.map(videoJobRow);
    const all = {
      progress: videos.filter(v => v.state !== 'Ready to download')
        .concat(made.rendering.map(r => ({ kind: 'Listing Reel', listingId: r.listingId, address: r.address, date: r.date, state: 'Rendering' }))),
      ready: videos.filter(v => v.state === 'Ready to download')
        .concat(reels.map(r => ({ kind: 'Listing Reel', listingId: r.listingId, address: r.address, date: r.createdAt, state: 'Ready to download' }))),
      done: made.completed.map(c => ({ kind: c.kind === 'reel' ? 'Listing Reel' : 'Video', listingId: c.listingId, address: c.address, date: c.date, state: 'Downloaded', complianceUrl: c.complianceUrl })),
    };
    if (listingId) Object.keys(all).forEach(k => { all[k] = all[k].filter(x => x.listingId === listingId); });
    return all;
  }
  function productionRow(p, withAddress) {
    const l = find(p.listingId), page = p.complianceUrl || (l && l.complianceUrl);
    const act = p.state === 'Downloaded'
      ? (page ? `<a class="ux-btn" href="${esc(page)}" target="_blank" rel="noopener">Compliance Page</a>` : '')
      : (l ? `<button type="button" class="ux-btn ux-btn-primary" data-act="video" data-id="${l.id}">${p.state === 'Ready to download' ? 'Review and download' : 'Open'}</button>` : '');
    return `<li><span class="ux-prod-img">${l ? thumb(l) : ''}</span>
      <span class="ux-prod-what"><b>${withAddress ? esc(p.address || (l && l.address) || 'Property') : p.kind}</b><span class="ux-muted">${withAddress ? p.kind + ', ' : ''}${p.state.toLowerCase()}${p.date ? ', ' + fmt(p.date) : ''}</span></span>
      <span class="ux-prod-act">${l && withAddress ? `<button type="button" class="ux-btn" data-act="open" data-id="${l.id}">Open property</button>` : ''}${act}</span></li>`;
  }
  const productionList = (title, items, empty, withAddress = true) => `<section class="ux-prod" aria-label="${title}"><h2 class="ux-h2">${title} <span class="ux-muted">${items.length}</span></h2>
    ${items.length ? `<ul class="ux-panel">${items.map(p => productionRow(p, withAddress)).join('')}</ul>` : `<p class="ux-panel ux-note">${empty}</p>`}</section>`;

  const videoStarts = () => `<button type="button" class="ux-btn ux-btn-primary" data-act="pick-video">Existing Property</button><button type="button" class="ux-btn" data-act="new-video">New Address</button>`;

  function renderStudio(el) {
    const p = productions();
    const line = [['video', 'Videos'], ['reel', 'Listing Reels']].map(([k, t]) => { const a = allowance(k); return a ? `<span><b>${t}:</b> ${a.left} of ${a.limit} left${a.period}. ${a.note}.</span>` : ''; }).join('');
    el.innerHTML = `
      <div class="ux-head"><h1 class="ux-title">Videos &amp; Reels</h1><div class="ux-starts">${videoStarts()}</div></div>
      ${line ? `<div class="ux-sub ux-usageline">${line}</div>` : ''}
      <div class="ux-prods">
        <div>${productionList('Ready to download', p.ready, 'Nothing is waiting to be downloaded.')}
          ${productionList('In progress', p.progress, 'No video or Reel is rendering.')}</div>
        ${productionList('Completed', p.done, 'Downloaded videos and Reels are listed here.')}
      </div>`;
  }

  // The video and Reel builder is the existing page; this opens it for one property with both formats available.
  function openBuilder(l, start) {
    const user = readStoredSessionDirect()?.user;
    const q = new URLSearchParams({ listingId: l.id, userId: user?.id || '', projectId: l.projectId || '' });
    q.set('reels', '1');
    if (start === 'reel') q.set('start', 'reel');
    const url = '/build-video-demo.html?' + q.toString();
    window.open(url, '_blank');
  }

  // New Address under Videos & Reels: the normal property search and project creation, then straight to the builder.
  function endIntent() {
    intent = null;
    if (intentWatch) { intentWatch.disconnect(); intentWatch = null; }
    $('ux-intent')?.remove();
    document.body.classList.remove('ux-intent-video', 'ux-intent-ready');
  }
  function drawIntent() {
    const box = $('ux-intent');
    if (!box) return;
    const ready = !!(SESSION.listingId && SESSION.projectAddress);
    document.body.classList.toggle('ux-intent-ready', ready);
    box.className = ready ? 'ux-panel ux-intent ux-chosen' : 'ux-panel ux-resume ux-intent';
    const html = ready
      ? `<p class="ux-saved">Property saved</p><h1 class="ux-title">${esc(SESSION.projectAddress)}</h1>
         <p class="ux-muted">Use your Camera Ready photos as they are. No staging needed.</p>
         <div class="ux-starts"><button type="button" class="ux-btn ux-btn-primary" data-act="intent-video">Create Cinematic Video</button><button type="button" class="ux-btn" data-act="intent-reel">Create Listing Reel</button></div>`
      : `<div><b>New address for Videos &amp; Reels</b><span class="ux-muted">Search for the property. You will add photos and create the video next.</span></div>
         <div class="ux-starts"><button type="button" class="ux-btn" data-act="intent-cancel">Cancel</button></div>`;
    if (box.dataset.state !== html) { box.dataset.state = html; box.innerHTML = html; }
  }
  function startVideoAddress() {
    if (!startNew('')) return;
    intent = 'video';
    document.body.classList.add('ux-intent-video');
    const toggle = $('prospecting-toggle');
    if (toggle && toggle.checked) toggle.click(); // prospecting has no listing to attach a video to
    const box = document.createElement('div');
    box.id = 'ux-intent'; box.className = 'ux-panel ux-resume ux-intent';
    box.addEventListener('click', onClick);
    $('app-container').prepend(box);
    drawIntent();
    intentWatch = new MutationObserver(drawIntent);
    intentWatch.observe($('project-card-content'), { childList: true, subtree: true });
  }

  // Two compact lines: what needs the subscriber, and what is still being made. Each names its own job.
  function noticeRow(items, ready) {
    const p = items[0];
    if (!p) return '';
    const l = find(p.listingId), more = items.length - 1;
    return `<div class="ux-panel ux-resume ux-note-row"><div>${p.kind} ${ready ? 'ready to review' : 'rendering'} for ${esc(p.address || (l && l.address) || 'a listing')}</div>
      <span class="ux-note-act">${more ? `<button type="button" class="ux-chiplink" data-act="studio">+${more} more</button>` : ''}<button type="button" class="ux-btn ux-btn-small" data-act="video" data-id="${p.listingId}">${ready ? 'Review' : 'View'}</button></span></div>`;
  }
  // Drafts are temporary; purchased finals are saved with their property.
  function heroRow() {
    const h = heroSummary();
    if (!h) return '';
    const until = h.until ? ` Drafts are kept until ${fmt(h.until)}.` : '';
    const bought = h.finals ? ` ${h.finals} with a purchased final, saved with the property.` : '';
    return `<div class="ux-panel ux-resume ux-note-row"><div>Hero Shots: ${count(h.count, 'composition')} from an earlier session.${bought}${until}</div>
      <span class="ux-note-act"><button type="button" class="ux-btn ux-btn-small" data-act="hero-recovered">View</button></span></div>`;
  }
  function waitingBlock() {
    const p = productions();
    return `<section class="ux-waiting" aria-label="Notifications">
      <div class="ux-group"><h2>Ready for Review</h2><div class="ux-notices">${noticeRow(p.ready, true)}${heroRow()}</div></div>
      <div class="ux-group"><h2>Processing</h2><div class="ux-notices">${noticeRow(p.progress.filter(x => x.state === 'Rendering'), false)}</div></div>
    </section>`;
  }
  const resumeStrip = () => hasWork() ? `<div class="ux-panel ux-resume"><div><b>Work open in this tab</b> <span class="ux-muted">${esc(SESSION.projectAddress || 'Photos not yet tied to a property')}</span></div>
    <button type="button" class="ux-btn ux-btn-primary" data-act="resume">Return to it</button></div>` : '';

  // The header has no room for the brokerage on a phone, so the Dashboard carries it there.
  function brandLine() {
    const p = typeof _headerBrand !== 'undefined' && _headerBrand.profile;
    if (!p) return '';
    return `<div class="ux-brandline">${p.logoUrl ? `<img src="${esc(p.logoUrl)}" alt="">` : ''}<span>${esc([p.licensedName, p.brokerageName].filter(Boolean).join(', '))}</span></div>`;
  }

  function renderDashboardView(el) {
    const s = _dashboardData.stats || {};
    const live = listings().filter(l => !l.hidden);
    const first = String(s.userName || '').split(/[ @]/)[0];
    const byStatus = STATUS_FILTER_ORDER.map(k => [k, live.filter(l => statusOf(l) === k).length]).filter(x => x[1]);
    const sub = _userRecord?.subscription_status;
    const plan = sub === 'package' ? '' : (s.plan || 'Solo');
    const recent = [...live].sort(byUpdated).slice(0, 6);
    const card = (id, title, text, extra = '') => `<div class="ux-do">${icon(ICON[id])}<div><h2>${title}</h2><p>${text}</p></div>${extra}</div>`;
    el.innerHTML = `
      <div class="ux-head"><h1 class="ux-title">Welcome back${first ? ', ' + esc(first) : ''}</h1></div>
      ${brandLine()}
      ${resumeStrip()}
      <div class="ux-dos${marketing ? '' : ' ux-two'}">
        ${card('stage', 'Stage a Property', 'Pick up a property, or start a new one.', `<div class="ux-do-go"><button type="button" class="ux-btn ux-btn-primary" data-act="pick-stage">Continue Staging</button><button type="button" class="ux-btn" data-act="new">New Address</button></div>`)}
        ${card('video', 'Videos &amp; Reels', 'From staged or Camera Ready photos.', `<div class="ux-do-go">${videoStarts()}</div>`)}
        ${marketing ? card('market', 'Agent Marketing', 'Your own brand content, not tied to a listing.', `<div class="ux-do-go"><a class="ux-btn ux-btn-primary" href="/agent-marketing.html" target="_blank" rel="noopener">Open Agent Marketing</a></div>`) : ''}
      </div>
      ${waitingBlock()}
      <section class="ux-panel ux-usage" aria-label="Your plan and usage">
        <dl class="ux-stats">
          <div><dt>Available Images</dt><dd><b>${esc(s.creditsRemaining ?? '—')}</b></dd></div>
          <div><dt>Smart Correct</dt><dd id="ux-smart">${esc(smartText() || '—')}</dd></div>
          ${usageStat('video', 'Video allotment')}
          ${usageStat('reel', 'Listing Reel allotment')}
        </dl>
        <dl class="ux-stats ux-stats-two">
          <div class="ux-wide"><dt>Listings</dt><dd><b>${live.length}</b> ${byStatus.map(([k, n]) => `<button type="button" class="ux-chiplink" data-act="status" data-status="${k}">${n} ${LISTING_STATUS_META[k].label.toLowerCase()}</button>`).join('')}</dd></div>
          <div><dt>Staged image sets</dt><dd><b>${s.totalImageSets || 0}</b></dd></div>
          <div class="ux-sub-stat"><dt>${['package', 'trial'].includes(sub) ? 'Plan' : 'Subscription'}</dt><dd>${esc(plan)} ${subscriptionStatusChip()} <button type="button" class="ux-chiplink" data-act="billing">Manage billing</button></dd></div>
        </dl>
      </section>
      <h2 class="ux-h2">Recently updated <button type="button" class="ux-btn ux-btn-small" data-act="all">All listings</button></h2>
      ${recent.length ? `<div class="ux-tiles">${recent.map(l => `
        <button type="button" class="ux-tile" data-act="open" data-id="${l.id}"><span class="ux-tile-img">${thumb(l)}</span>
          <span class="ux-tile-body"><b title="${esc(l.address)}">${esc(l.address)}</b><span>${pill(l)} ${l.imageCount || !l.cameraCount ? count(l.imageCount, 'image set') : count(l.cameraCount, 'photo')}</span></span></button>`).join('')}</div>`
        : '<div class="ux-panel ux-note">No listings yet. Choose New Address to search for your first property.</div>'}`;
  }

  // ── Property picker: one step from the Dashboard into a property's staging or video work ──
  function closePicker() { $('ux-picker')?.remove(); }
  function openPicker(mode) {
    closePicker();
    const back = document.activeElement;
    const box = document.createElement('div');
    box.id = 'ux-picker'; box.className = 'ux-picker';
    const title = mode === 'video' ? 'Videos & Reels: choose a property' : 'Continue staging: choose a property';
    box.innerHTML = `<div class="ux-picker-box" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="ux-picker-head"><h2>${esc(title)}</h2><button type="button" class="ux-btn" data-pick="close">Close</button></div>
      <input class="ux-field" type="search" placeholder="Type an address" aria-label="Search your properties" autocomplete="off">
      <div class="ux-picker-list"></div>
      <div class="ux-picker-foot">${mode === 'video' ? '<span class="ux-muted">A property appears here once it has photos or a video.</span>'
        : '<button type="button" class="ux-btn" data-pick="new">Search a new address</button>'}</div></div>`;
    const input = box.querySelector('input'), list = box.querySelector('.ux-picker-list');
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const rows = listings().filter(l => !l.hidden && l.address.toLowerCase().includes(q)).sort(byUpdated);
      list.innerHTML = rows.length ? rows.map(l => `<button type="button" class="ux-pick" data-pick="${l.id}"><span class="ux-pick-img">${thumb(l)}</span>
        <span><b>${esc(l.address)}</b><span class="ux-muted">${imageLine(l)} · ${fmt(l.lastStaged || l.createdAt)}</span></span>${pill(l)}</button>`).join('')
        : '<p class="ux-note">None of your properties match.</p>';
    };
    const close = () => { box.remove(); if (back && back.focus) back.focus(); };
    box.addEventListener('click', e => {
      if (e.target === box) return close();
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      const what = b.dataset.pick, typed = input.value.trim();
      if (what === 'close') return close();
      box.remove();
      if (what === 'new') return startNew(typed);
      const l = find(what);
      if (mode === 'video') openBuilder(l); else openProject(l, 'auto', 'staging');
    });
    box.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (e.key === 'Tab') {
        const f = [...box.querySelectorAll('button, input')], first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    input.addEventListener('input', draw);
    draw();
    document.body.appendChild(box);
    input.focus();
  }

  function startNew(typed) {
    if (!replaceWork()) return false;
    endIntent(); resetSession(); resetBar(); showTool('step-property');
    const field = $('addr-input');
    if (!field) return true;
    if (typed) { field.value = typed; field.dispatchEvent(new Event('input', { bubbles: true })); }
    field.focus();
    return true;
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
      <div class="ux-head"><h1 class="ux-title">My Listings</h1><button type="button" class="ux-btn ux-btn-primary" data-act="new">New Address</button></div>
      ${resumeStrip()}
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

  const hasDetails = l => l.beds != null || l.baths != null || l.sqft != null || l.yearBuilt != null;
  // Card text only: a Hero Shot reads "Room — Feature"; stored names are untouched.
  const nameOf = (t, fallback) => (window.sspHero ? (t.heroAsset ? window.sspHero.title(t.heroAsset, t.roomName) : window.sspHero.compactRoom(t.roomName || fallback)) : t.roomName || fallback);
  const dofOf = t => (window.sspHero ? window.sspHero.badge(t.heroAsset) : '');
  function strip(l) {
    const shots = photosOf(l).slice(0, 5);
    if (!shots.length) return `<button type="button" class="ux-strip ux-strip-empty" data-act="staging" data-id="${l.id}">No photos to show yet. Continue Staging</button>`;
    const more = Math.max(0, (l.imageCount || l.cameraCount || 0) - shots.length);
    return `<div class="ux-strip">${shots.map((t, i) => `<button type="button" data-act="view" data-id="${l.id}" data-index="${i}" aria-label="View ${esc(nameOf(t, 'image'))}${dofOf(t) ? ' ' + dofOf(t) : ''}">
      <img src="${esc(t.thumbnailUrl || t.stagedUrl)}" alt="" loading="lazy">${more && i === shots.length - 1 ? `<span class="ux-more">+${more}</span>` : ''}</button>`).join('')}</div>`;
  }

  function manageRow(l) {
    const b = (act, ic, label, off) => `<button type="button" class="ux-tool" data-act="${act}" data-id="${l.id}"${off ? ' disabled' : ''}>${icon(ICON[ic])}<span>${label}</span></button>`;
    const archive = l.hidden ? ['restore', 'Restore'] : (ARCHIVABLE_FROM.includes(statusOf(l)) ? ['archive', 'Archive'] : null);
    return `<div class="ux-manage">
      ${b('images', 'images', 'View Images', !l.projectId)}
      ${l.complianceUrl ? `<a class="ux-tool" href="${esc(l.complianceUrl)}" target="_blank" rel="noopener">${icon(ICON.page)}<span>Compliance Page</span></a>`
        : `<button type="button" class="ux-tool" disabled>${icon(ICON.page)}<span>Compliance Page</span></button>`}
      ${b('qr', 'qr', 'Download QR', !l.complianceUrl)}
      ${b('details', 'edit', hasDetails(l) ? 'Edit Details' : 'Add Details')}
      ${b('change-status', 'status', 'Change Status')}
      ${archive ? `<details class="ux-menu"><summary class="ux-tool">${icon(ICON.more)}<span>More</span></summary><div class="ux-menu-list"><button type="button" data-act="${archive[0]}" data-id="${l.id}">${archive[1]}</button></div></details>` : ''}
    </div>`;
  }

  function renderList() {
    const box = $('ux-list');
    if (!box) return;
    const rows = filtered();
    box.innerHTML = rows.length ? rows.map(l => `
      <article class="ux-panel ux-card" data-project-id="${esc(l.projectId || '')}">
        <div class="ux-card-head"><button type="button" class="ux-card-addr" data-act="open" data-id="${l.id}">${esc(l.address)}</button>
          <span>${l.tier && l.tier !== 'solo' ? `<span class="ux-muted">${esc(l.tier[0].toUpperCase() + l.tier.slice(1))}</span> ` : ''}${pill(l)}</span></div>
        <div class="ux-card-line">${hasDetails(l) ? `<span>${listingDetailsLine(l)}</span>` : '<span>Property details not added</span>'}</div>
        <div class="ux-card-line"><span>${imageLine(l)}</span><span>${l.lastStaged ? 'Staged ' + fmt(l.lastStaged) : 'Created ' + fmt(l.createdAt)}</span>
          ${l.complianceUrl ? '<span class="ux-ok">✓ Compliance page and QR active</span>' : '<span>No compliance page yet</span>'}
          ${l.hiddenCount ? `<button type="button" class="ux-chiplink" data-act="hidden" data-id="${l.id}">Review ${count(l.hiddenCount, 'hidden image')}</button>` : ''}</div>
        ${strip(l)}
        <div class="ux-creative">
          <button type="button" class="ux-btn ux-btn-primary" data-act="staging" data-id="${l.id}">${icon(ICON.stage)}Continue Staging</button>
          <button type="button" class="ux-btn" data-act="video" data-id="${l.id}">${icon(ICON.video)}Videos &amp; Reels</button>
          <button type="button" class="ux-btn" data-act="open" data-id="${l.id}">Open Workspace</button>
        </div>
        ${manageRow(l)}
      </article>`).join('')
      : `<div class="ux-panel ux-note">No listings found${_dbSearch ? ' matching “' + esc(_dbSearch) + '”' : ''}.</div>`;
  }

  // ── Step bar: the same place in the Workspace and the staging tool, with the main action at its right end ──
  const STEPS = [['overview', 'Overview'], ['photos', 'Photos'], ['smart', 'Smart Correct'], ['staging', 'Staging'], ['presets', 'Presets'], ['hero', 'Hero Shots'], ['video', 'Videos & Reels'], ['compliance', 'Compliance']];
  function stepBar(l, current, action) {
    return `<div class="ux-steps-top"><button type="button" class="ux-btn ux-btn-small" data-act="all">My Listings</button>
        <h1 class="ux-steps-title" title="${esc(l.address)}">${esc(l.address)}</h1>${pill(l)}</div>
      <div class="ux-steps-row"><nav class="ux-steplist" aria-label="Property workspace">${STEPS.map(([k, t]) =>
        `<button type="button" class="ux-step" data-act="${k}" data-id="${l.id}" ${k === current ? 'aria-current="step"' : ''}>${t}</button>`).join('')}</nav>
      ${action ? `<button type="button" class="ux-btn ux-btn-primary ux-primary" data-act="${action[0]}" data-id="${l.id}">${action[1]}</button>` : ''}</div>`;
  }

  function imageList(l) {
    if (images[l.id]) return images[l.id].list;
    return (l.thumbnails || []).filter(t => t.stagedUrl);
  }
  function loadImages(l) {
    if (!l.projectId) return Promise.resolve();
    if (images[l.id]) return images[l.id].done;
    const entry = images[l.id] = { list: (l.thumbnails || []).filter(t => t.stagedUrl) };
    entry.done = (async () => {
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
    })();
    return entry.done;
  }

  // Camera Ready photos saved to the property, and its video work. Each is read with the existing owner-only calls.
  function loadExtras(l) {
    if (extras[l.id] || l.own === false) return;
    const entry = extras[l.id] = { ready: [], jobs: [] };
    const token = readStoredSessionDirect()?.access_token, owner = forUser;
    const done = () => { if (extras[l.id] === entry && view === 'workspace' && currentId === l.id) render(); };
    fetch('/.netlify/functions/listing-asset', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token }, body: JSON.stringify({ action: 'list', listingId: l.id }) })
      .then(r => r.ok ? r.json() : null).then(d => {
        entry.ready = ((d && d.assets) || []).filter(a => a.kind === 'camera_ready' || a.kind === 'source_original')
          .map(a => ({ roomName: a.room || a.filename || 'Photo', thumbnailUrl: a.thumbUrl, stagedUrl: a.processingUrl || a.nativeUrl || a.thumbUrl, downloadUrl: a.nativeUrl || a.processingUrl }));
        done();
      }).catch(() => {});
    fetch(`/.netlify/functions/video-job?action=pending&userId=${encodeURIComponent(owner)}&listingId=${encodeURIComponent(l.id)}`, { headers: { 'Authorization': 'Bearer ' + token } })
      .then(r => r.ok ? r.json() : null).then(d => { entry.jobs = (d && d.jobs) || []; done(); }).catch(() => {});
  }

  function assetsOf(l) {
    const all = imageList(l);
    const hero = all.filter(t => t.tier === 'hero_shot');
    const staged = all.filter(t => t.tier !== 'hero_shot');
    const seen = new Set();
    const originals = all.filter(t => t.originalUrl && !seen.has(t.originalUrl) && seen.add(t.originalUrl)).map(t => ({ roomName: t.roomName, stagedUrl: t.originalUrl }));
    const ready = ((extras[l.id] && extras[l.id].ready) || []).concat(l.cameraPhotos || []);
    const tag = (list, kind) => list.map(t => ({ ...t, kind }));
    return { staged: tag(staged, 'Staged or enhanced'), hero: tag(hero, 'Hero Shot'), originals: tag(originals, 'Original'), ready: tag(ready, 'Camera Ready') };
  }
  const CATEGORIES = [['all', 'All'], ['staged', 'Staged & enhanced'], ['hero', 'Hero Shots'], ['originals', 'Originals'], ['ready', 'Camera Ready'], ['videos', 'Videos & Reels']];
  const EMPTY = {
    all: ['No images for this property yet.', 'photos', 'Add photos'], staged: ['No staged or enhanced images yet.', 'staging', 'Continue Staging'],
    hero: ['No Hero Shots saved for this property yet.', 'hero', 'Open Hero Shots'], originals: ['Originals appear beside each published image.', 'photos', 'Add photos'],
    ready: ['No Camera Ready photos saved to this property.', 'photos', 'Add photos'], videos: ['No video or Reel for this property yet.', 'video', 'Open the video builder'],
  };
  const shownAssets = l => { const a = assetsOf(l); return category === 'all' ? [...a.staged, ...a.hero, ...a.ready] : (a[category] || []); };

  function videoWork(l) {
    const p = productions(l.id);
    return p.ready.concat(p.progress).map(x => ({ text: `${x.kind}: ${x.state.toLowerCase()}` }));
  }

  function renderWorkspace(el) {
    const l = find(currentId);
    if (!l) { el.innerHTML = '<div class="ux-panel ux-note">That listing is not available. <button type="button" class="ux-btn" data-act="all">All listings</button></div>'; return; }
    loadImages(l); loadExtras(l);
    const a = assetsOf(l), work = videoWork(l), list = shownAssets(l);
    const open = SESSION.projectId === l.projectId && hasWork();
    const mine = productions(l.id);
    const n = { all: a.staged.length + a.hero.length + a.ready.length, staged: a.staged.length, hero: a.hero.length, originals: a.originals.length, ready: a.ready.length, videos: mine.ready.length + mine.progress.length + mine.done.length };
    const details = listingDetailsLine(l);
    const empty = EMPTY[category];
    const workRow = (text, act, label) => `<li><span>${text}</span><button type="button" class="ux-btn" data-act="${act}" data-id="${l.id}">${label}</button></li>`;
    const inProgress = (open ? [workRow(`${count(SESSION.rooms.length || SESSION.originals.length, SESSION.rooms.length ? 'room' : 'photo')} open in this tab, not yet all published`, 'staging', 'Return to it')] : [])
      .concat(category === 'videos' ? [] : work.map(w => workRow(w.text, 'video', 'Review'))); // that tab lists them itself
    el.innerHTML = `
      <div class="ux-steps">${stepBar(l, 'overview')}</div>
      ${!open ? resumeStrip() : ''}
      ${l.own === false ? '<div class="ux-panel ux-resume"><div>This project belongs to another agent. Photos, staging and Hero Shots open a separate project of your own at this address.</div></div>' : ''}
      <div class="ux-work">
        <section aria-label="Property images and videos">
          ${inProgress.length ? `<ul class="ux-panel ux-progress" aria-label="In progress">${inProgress.join('')}</ul>` : ''}
          <div class="ux-cats"><div class="ux-chips" role="group" aria-label="Show">${chips('category', CATEGORIES.map(([k, t]) => [k, `${t} <small>${n[k]}</small>`]), category)}</div>
            <button type="button" class="ux-btn ux-btn-small" data-act="images" data-id="${l.id}">Manage images</button></div>
          ${category !== 'videos' && list.length ? `<div class="ux-grid">${list.map((t, i) => `<button type="button" class="ux-shot" data-act="view" data-id="${l.id}" data-index="${i}"><img src="${esc(t.thumbnailUrl || t.stagedUrl)}" alt="" loading="lazy"><span><em class="ux-shot-name">${esc(nameOf(t, 'Room'))}${window.sspHero ? window.sspHero.badgeHtml(t.heroAsset) : ''}</em>${category === 'all' ? `<small>${t.kind}</small>` : ''}</span></button>`).join('')}</div>`
            : category === 'videos' && n.videos ? `<ul class="ux-panel ux-prodlist">${mine.ready.concat(mine.progress, mine.done).map(p => productionRow(p, false)).join('')}</ul>
              <button type="button" class="ux-btn ux-btn-primary" data-act="video" data-id="${l.id}">Create a Video or Reel</button>`
            : `<div class="ux-panel ux-note">${empty[0]}<br><button type="button" class="ux-btn" data-act="${empty[1]}" data-id="${l.id}">${empty[2]}</button></div>`}
        </section>
        <aside class="ux-side">
          <section class="ux-panel" aria-label="Listing details">
            <h2>Listing details</h2>
            <p>${details || 'No beds, baths or size added yet.'}${l.mlsNumber ? '<br>MLS ' + esc(l.mlsNumber) : ''}<br>${l.lastStaged ? 'Staged ' + fmt(l.lastStaged) : 'Created ' + fmt(l.createdAt)}</p>
            <div class="ux-pair"><button type="button" class="ux-btn" data-act="details" data-id="${l.id}">${details ? 'Edit Details' : 'Add Details'}</button>
            <button type="button" class="ux-btn" data-act="change-status" data-id="${l.id}">Change Status</button></div>
            ${l.hidden ? `<button type="button" class="ux-btn" data-act="restore" data-id="${l.id}">Restore</button>` : (ARCHIVABLE_FROM.includes(statusOf(l)) ? `<button type="button" class="ux-btn" data-act="archive" data-id="${l.id}">Archive listing</button>` : '')}
          </section>
          <section class="ux-panel" id="ux-compliance" tabindex="-1" aria-label="Compliance">
            <h2>Compliance</h2>
            <p>${l.complianceUrl ? 'Public page and QR code are active. The page stays live whatever the listing status.' : 'The page is created with the first final image.'}</p>
            ${l.complianceUrl ? `<a class="ux-btn" href="${esc(l.complianceUrl)}" target="_blank" rel="noopener">View Compliance Page</a>` : ''}
            ${l.complianceUrl ? `<button type="button" class="ux-btn" data-act="qr" data-id="${l.id}">Download QR Code</button>` : ''}
            ${l.projectId ? `<a class="ux-btn" href="/.netlify/functions/generate-closing-card?address=${encodeURIComponent(l.address)}&projectId=${encodeURIComponent(l.projectId)}" download>Download video closing card</a>` : ''}
            ${l.hiddenCount ? `<button type="button" class="ux-btn" data-act="hidden" data-id="${l.id}">Review hidden images (${l.hiddenCount})</button>` : ''}
          </section>
        </aside>
      </div>`;
  }

  // ── Lightbox ───────────────────────────────────────────
  function closeLightbox() { $('ux-lightbox')?.remove(); }
  // Saves the stored full-resolution file itself. Nothing is rendered again and no credit is involved.
  async function saveImage(url, name) {
    if (!url) return showToast('That image could not be downloaded.', 'error');
    const base = String(name || 'photo').replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'photo';
    try {
      // 'reload': the copy the browser cached for showing the picture has no cross-origin header, so reading it back fails.
      const res = await fetch(url, { cache: 'reload' });
      if (!res.ok) throw new Error('storage ' + res.status);
      const blob = await res.blob();
      const ext = ({ 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' })[blob.type] || 'jpg';
      const href = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = href; a.download = `${base}.${ext}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
    } catch (e) {
      if (!root.open(url, '_blank', 'noopener')) showToast('That image could not be downloaded. Please try again.', 'error');
    }
  }
  function openLightbox(list, start) {
    if (!list.length) return;
    closeLightbox();
    let i = start;
    const back = document.activeElement;
    const box = document.createElement('div');
    box.id = 'ux-lightbox'; box.className = 'ux-lightbox';
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Property image');
    box.innerHTML = `<button type="button" class="ux-btn" data-lb="download">Download Image</button><button type="button" class="ux-btn" data-lb="close">Close</button><button type="button" class="ux-btn" data-lb="prev" aria-label="Previous image">Previous</button>
      <figure><img alt=""><figcaption></figcaption></figure><button type="button" class="ux-btn" data-lb="next" aria-label="Next image">Next</button>`;
    const show = () => {
      const t = list[i];
      box.querySelector('img').src = t.stagedUrl; box.querySelector('img').alt = nameOf(t, 'Room');
      box.querySelector('figcaption').textContent = `${nameOf(t, 'Room')}${dofOf(t) ? ' \u00b7 ' + dofOf(t) : ''}, ${i + 1} of ${list.length}`;
    };
    const step = n => { i = (i + n + list.length) % list.length; show(); };
    const close = () => { box.remove(); if (back && back.focus) back.focus(); };
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-lb]');
      if (b) {
        if (b.dataset.lb === 'close') close();
        else if (b.dataset.lb === 'download') { const t = list[i]; saveImage(t.downloadUrl || t.stagedUrl, `${t.roomName || 'Room'} ${i + 1}`); }
        else step(b.dataset.lb === 'next' ? 1 : -1);
      }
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
    closeNotice(); closeLightbox();
    $('ux-page')?.remove();
    view = null; tool = label || null; markNav();
    $('app-container').classList.remove('hidden');
    if (SESSION.projectAddress) continueToUpload(); else resetBar(); // sets the project line in the compliance bar
    showStep(step);
    showContext();
    root.sspStudio?.setTab(label);
    window.scrollTo(0, 0);
  }

  const visible = id => { const e = $(id); return !!e && !e.classList.contains('hidden'); };
  // The main action of whichever step the tool is on. Each one presses the page's own control.
  function toolAction() {
    if (visible('step-upload')) return visible('upload-actions') ? ['tool-intake', 'Begin session setup'] : ['tool-choose', 'Choose photos'];
    if (visible('step-mapping')) return ['tool-map', 'Confirm room map'];
    if (visible('step-staging')) return root.sspStudio?.active() ? root.sspStudio.primary() : ['tool-more', 'Add more rooms'];
    return null;
  }
  function currentStep() {
    if (visible('step-staging')) return tool === 'presets' || tool === 'hero' ? tool : 'staging';
    if (visible('step-intake') || visible('step-mapping')) return 'staging';
    return 'photos';
  }

  let redrawContext = null; // the workspace asks for the step bar again after it changes
  function stopToolWatch() { redrawContext = null; if (toolWatch) { toolWatch.disconnect(); toolWatch = null; } }
  function showContext() {
    stopToolWatch();
    $('ux-context')?.remove();
    const l = listings().find(x => x.projectId && x.projectId === SESSION.projectId);
    if (!l && !SESSION.projectAddress) return;
    const bar = document.createElement('div');
    bar.id = 'ux-context'; bar.className = 'ux-steps ux-context';
    bar.addEventListener('click', onClick);
    $('app-container').prepend(bar);
    let last = '';
    const draw = () => {
      const action = toolAction();
      const pick = l && library?.isActive(l.id) && (visible('step-upload') || visible('step-staging')) ? '<button type="button" class="ux-btn ux-btn-small ux-pickbtn" data-act="tool-pick">Choose from this property</button>' : '';
      const html = l ? stepBar(l, currentStep(), action) + pick
        : `<div class="ux-steps-top"><button type="button" class="ux-btn ux-btn-small" data-act="all">My Listings</button><h1 class="ux-steps-title">${esc(SESSION.projectAddress)}</h1>${action ? `<button type="button" class="ux-btn ux-btn-primary ux-primary" data-act="${action[0]}">${action[1]}</button>` : ''}</div>`;
      if (html === last) return;
      last = html; bar.innerHTML = html;
      const at = bar.querySelector('[aria-current="step"]'), row = bar.querySelector('.ux-steplist');
      if (at && row) row.scrollLeft = Math.max(0, at.offsetLeft - row.offsetLeft - 40); // keep the current step in view on a phone
    };
    draw();
    redrawContext = draw;
    if (l && library) { const owner = forUser; library.load(l.id).then(() => { if (owner === forUser && bar.isConnected) draw(); }); }
    toolWatch = new MutationObserver(draw);
    ['step-upload', 'step-intake', 'step-mapping', 'step-staging', 'upload-actions'].forEach(id => toolWatch.observe($(id), { attributes: true, attributeFilter: ['class'] }));
  }

  const replaceWork = () => !hasWork() || window.confirm('This replaces the photos and drafts open in this tab. Continue?');

  // Loads this listing's own project. The lookup is the one Property Search uses, so the Listing Package gate still applies.
  // It never creates a project.
  async function arrive(step, label) {
    const show = () => showTool(step !== 'auto' ? step : SESSION.rooms.length ? 'step-staging' : 'step-upload', label);
    show();
    // Nothing open in this tab: bring back the listing's saved session, if there is one (UX-001 Phase 3).
    if (!hasWork() && root.sspDrafts) {
      const owner = forUser;
      if (await root.sspDrafts.resume()) { if (owner !== forUser) return; show(); if (SESSION.rooms.length) { if (typeof buildSummary === "function") buildSummary(); renderRoomQueue(); } return; }
      if (owner !== forUser || hasWork()) return;
    }
    if (!SESSION.rooms.length && label === 'presets') showToast('Add camera-ready photos, then choose Use As-Is → Presets.', '');
    if (!SESSION.rooms.length && label === 'hero') showToast('Hero Shots start from a room in the queue. Add photos first.', '');
  }

  async function openProject(l, step, label) {
    if (SESSION.projectId === l.projectId) { await arrive(step, label); return; }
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
    await arrive(step, label);
  }

  function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act, l = find(b.dataset.id);
    b.closest('details')?.removeAttribute('open');
    const address = l ? l.address.replace(/['"]/g, '') : '';
    switch (act) {
      case 'retry': loadError = ''; render(); load(); break;
      case 'new': startNew(''); break;
      case 'pick-stage': openPicker('stage'); break;
      case 'pick-video': openPicker('video'); break;
      case 'new-video': startVideoAddress(); break;
      case 'studio': go('studio'); break;
      case 'hero-recovered': if (typeof HeroSub !== 'undefined') HeroSub.openRecovered(); break;
      case 'intent-video': openBuilder({ id: SESSION.listingId, projectId: SESSION.projectId }); break;
      case 'intent-reel': openBuilder({ id: SESSION.listingId, projectId: SESSION.projectId }, 'reel'); break;
      case 'intent-cancel': go('dashboard'); break;
      case 'category': category = b.dataset.value; render(); break;
      case 'resume': showTool(SESSION.rooms.length ? 'step-staging' : 'step-upload'); break;
      case 'all': go('listings'); break;
      case 'billing': showBillingModal(); break;
      case 'status': _dbStatusFilter = b.dataset.status; _dbSearch = ''; go('listings'); break;
      case 'filter-status': _dbStatusFilter = b.dataset.value; render(); break;
      case 'filter-tier': _dbFilter = b.dataset.value; render(); break;
      case 'open': go('workspace', l.id); break;
      case 'photos': if (library) go('photos', l.id); else openProject(l, 'step-upload', 'photos'); break;
      case 'smart': if (library) go('smart', l.id); break;
      case 'upload-tool': openProject(l, 'step-upload', 'photos'); break;
      case 'staging': case 'presets': case 'hero': openProject(l, 'auto', act).then(() => offerPhotos(l, act)); break;
      case 'tool-pick': library?.openPicker(SESSION.listingId, tool === 'presets' || tool === 'hero' ? tool : 'staging', openAssetIds()); break;
      case 'overview': go('workspace', l.id); break;
      case 'view':
        if (view === 'workspace') openLightbox(shownAssets(l), Number(b.dataset.index));
        else { const i = Number(b.dataset.index), owner = forUser; loadImages(l).then(() => { if (owner === forUser && view === 'listings') openLightbox(imageList(l), i); }); }
        break;
      case 'tool-intake': startIntake(); break;
      case 'tool-choose': fileInput.click(); break;
      case 'tool-map': confirmMapping(); break;
      case 'tool-more': continueProject(); break;
      case 'tool-studio': root.sspStudio.runPrimary(); break;
      case 'tool-next': root.sspStudio.step(1); break;
      case 'video': openBuilder(l || { id: b.dataset.id }); break;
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

  // Coming back from the builder tab: refresh what is waiting.
  document.addEventListener('visibilitychange', () => { if (on && document.visibilityState === 'visible' && $('ux-page')) load(); });

  // ── The property photo library (ssp-ux-library.js) and how its photos reach the staging tool ──
  const openAssetIds = () => SESSION.originals.map(o => o.savedAssetId).filter(Boolean);
  // Arriving in Staging, Presets or Hero Shots with nothing open offers the property's saved photos.
  async function offerPhotos(l, purpose) {
    if (!library || SESSION.listingId !== l.id || hasWork() || !visible('step-upload')) return;
    const owner = forUser;
    await library.load(l.id);
    if (owner === forUser && SESSION.listingId === l.id && !hasWork() && visible('step-upload') && library.isActive(l.id)) library.openPicker(l.id, purpose);
  }
  // A picked photo enters the tool exactly like an uploaded one, and remembers which library photo it is.
  function useInTool(items, purpose) {
    const added = items.filter(x => !openAssetIds().includes(x.assetId)).map(x => ({ id: 'orig_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), name: x.filename || x.name,
      base64: x.base64, mimeType: x.mimeType, dataUrl: `data:${x.mimeType};base64,${x.base64}`, isFloorplan: false, originalUrl: null, ab723Status: 'pending',
      savedAssetId: x.assetId, libraryRoom: x.room || '' }));
    added.forEach(o => { SESSION.originals.push(o); renderThumb(o); });
    updateUploadUI();
    if (purpose === 'presets' || purpose === 'hero') {
      const hint = document.getElementById('toast'); if (hint) hint.className = '';   // photos are chosen, so the "add photos" hint no longer applies
      openUseAsIsPicker();   // the existing window: choose and label, then straight to the Room Queue
      added.forEach(o => {
        const box = document.querySelector(`#use-as-is-modal .uai-check[data-id="${o.id}"]`);
        if (box) box.checked = true;
        ['.uai-room', '.uai-ext'].forEach(c => {
          const sel = document.querySelector(`#use-as-is-modal ${c}[data-id="${o.id}"]`);
          const match = sel && o.libraryRoom && [...sel.options].find(p => p.value.split(' || ')[0] === o.libraryRoom);
          if (match) sel.value = match.value;
        });
      });
    } else showStep(SESSION.rooms.length ? 'step-staging' : 'step-upload');
  }
  const library = root.sspLibrary || null;
  library?.attach({ find, listings, render, current: () => `${view}:${currentId}`, stepBar: (l, current) => stepBar(l, current),
    visibleImages: l => imageList(l), loadVisible: l => loadImages(l), useInTool, uploadFromDevice: () => { showStep('step-upload'); fileInput.click(); } });

  root.addEventListener?.('ssp-hero-recovered', () => { if (on && view === 'dashboard') render(); });
  root.sspUX = { enter, leave, go, isOn: () => on, redraw: () => redrawContext && redrawContext(), setTool: name => { tool = name === 'staging' ? null : name; redrawContext && redrawContext(); } };
  // If sign-in finished before this file loaded, start now.
  if (_currentUser && !$('app-container').classList.contains('hidden')) enter(_currentUser);
})(window);

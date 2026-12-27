/* ssp-ux-library.js — UX-001 Phase 2: the property photo library, Smart Correct workspace, shared photo picker and Gallery.
 * Presentation only. Every read and change goes through listing-asset and smart-correct-run, which check the signed-in owner.
 * Loaded only for use by ssp-ux.js, which is on for accounts with the ux001 switch. Nothing here reads or changes credits:
 * the Smart Correct cost shown is the server's quote, and usage is recorded by the server when a result has been saved. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => escHtml(v == null ? '' : String(v));
  const count = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  let host = null;                       // { find, listings, render, stepBar, pill, current, useInTool, goSmart, goPhotos }
  const libs = {};                       // listing id -> { data, loading, error }
  let gallery = null, galleryQuery = '', galleryKind = 'all';
  let ui = fresh();
  let poll = null, run = 0;              // run: bumps when the view or account changes, so late answers are dropped

  function fresh() {
    return { listingId: null, filter: 'all', query: '', selecting: false, selected: new Set(), version: {},
      sc: 'eligible', scPick: new Set(), scAt: 0, approvedPick: new Set(), quote: null, busy: false };
  }
  function reset() { Object.keys(libs).forEach(k => delete libs[k]); gallery = null; ui = fresh(); run++; stopPoll(); closeLayer(); }
  function leaveView() { stopPoll(); closeLayer(); ui.selecting = false; ui.selected.clear(); ui.scPick.clear(); ui.quote = null; }
  const stopPoll = () => { if (poll) { clearTimeout(poll); poll = null; } };

  // ── Server calls ──────────────────────────────────────
  async function call(fn, body) {
    try {
      const token = readStoredSessionDirect()?.access_token;
      const r = await fetch('/.netlify/functions/' + fn, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token }, body: JSON.stringify(body) });
      let j = {}; try { j = await r.json(); } catch (e) { /* no body */ }
      return { status: r.status, body: j };
    } catch (e) { return { status: 0, body: {} }; }
  }
  const asset = body => call('listing-asset', body);
  const smart = body => call('smart-correct-run', body);

  async function load(listingId, force) {
    const known = libs[listingId];
    if (known && !force) return known.wait;
    const entry = libs[listingId] = { data: known && known.data, error: '' };
    const at = run;
    entry.wait = (async () => {
      const r = await asset({ action: 'library', listingId });
      if (at !== run || libs[listingId] !== entry) return entry;
      if (r.status === 200 && r.body.ok) entry.data = r.body;
      else entry.error = 'Your photo library could not be loaded.';
      return entry;
    })();
    return entry.wait;
  }
  const dataOf = id => libs[id] && libs[id].data;
  const isActive = id => !!(dataOf(id) && dataOf(id).active);

  // ── Photos and their versions, one card per source photo ──
  function visibleUrls(l) { return new Set((host.visibleImages(l) || []).map(t => t.stagedUrl)); }
  function photos(l) {
    const d = dataOf(l.id);
    if (!d) return [];
    const byId = {}; d.assets.forEach(a => { byId[a.assetId] = a; });
    const shown = visibleUrls(l), thumbs = {};
    (host.visibleImages(l) || []).forEach(t => { thumbs[t.stagedUrl] = t.thumbnailUrl; });
    const rootOf = a => { let x = a; for (let i = 0; i < 5 && x.parentAssetId && byId[x.parentAssetId]; i++) x = byId[x.parentAssetId]; return x; };
    const cards = new Map();
    d.assets.forEach(a => {
      const top = rootOf(a);
      if (!cards.has(top.assetId)) cards.set(top.assetId, { id: top.assetId, root: top, versions: [] });
      cards.get(top.assetId).versions.push({ key: a.assetId, asset: a, name: a.corrected && a !== top ? 'Smart Corrected' : 'Original',
        thumb: a.thumbUrl, big: a.processingUrl || a.nativeUrl, download: a.downloadUrl, asUploaded: a.asUploadedUrl });
    });
    cards.forEach(c => {
      c.versions.sort((a, b) => (a.name === 'Original' ? 0 : 1) - (b.name === 'Original' ? 0 : 1));
      const ids = new Set(c.versions.map(v => v.key));
      // a finished image appears only while it is still published and visible; hidden or removed ones stay out
      (d.versions || []).filter(v => ids.has(v.sourceAssetId) && shown.has(v.stagedUrl)).forEach((v, i) => c.versions.push({
        key: 'f:' + v.stagedUrl, staged: true, name: i ? `Staged ${i + 1}` : 'Staged', thumb: thumbs[v.stagedUrl] || v.stagedUrl, big: v.stagedUrl, download: v.stagedUrl }));
    });
    return [...cards.values()];
  }
  const isPlan = c => c.root.role === 'reference';
  const nameOf = c => c.root.room || (c.root.filename || 'Photo').replace(/\.[A-Za-z0-9]+$/, '');
  const versionOf = c => c.versions.find(v => v.key === ui.version[c.id]) || c.versions[0];
  const statusLine = c => isPlan(c) ? 'Private reference' : c.root.kind === 'camera_ready' ? 'Camera Ready' : 'Source photo';
  const kindOf = c => isPlan(c) ? 'plan' : c.root.space === 'Exterior' ? 'exterior' : 'interior';
  const FILTERS = [['all', 'All'], ['interior', 'Interior'], ['exterior', 'Exterior'], ['plan', 'Floor plan']];
  const shownCards = l => photos(l).filter(c => (ui.filter === 'all' || kindOf(c) === ui.filter)
    && (!ui.query || (nameOf(c) + ' ' + (c.root.filename || '')).toLowerCase().includes(ui.query.toLowerCase())));

  const img = (src, alt) => src ? `<img src="${esc(src)}" alt="${esc(alt || '')}" loading="lazy">` : '<span class="ux-empty-photo">Preview unavailable</span>';
  function card(c, o = {}) {
    const v = o.version || versionOf(c), extra = c.versions.length - 1;
    const select = o.select ? `<button type="button" class="ux-mark${o.on ? ' is-on' : ''}" data-lib="${o.select}" data-id="${c.id}" aria-pressed="${!!o.on}" aria-label="Select ${esc(nameOf(c))}">${o.on ? (o.number || '✓') : ''}</button>` : '';
    const row = o.note != null ? `<span class="ux-photo-note">${esc(o.note)}</span>`
      : isPlan(c) ? '<span class="ux-photo-note">Private reference</span>'
      : extra ? `<select class="ux-field ux-ver" data-ver="${c.id}" aria-label="Version of ${esc(nameOf(c))}">${c.versions.map(x => `<option value="${esc(x.key)}"${x.key === v.key ? ' selected' : ''}>${x.name}</option>`).join('')}</select>`
      : `<span class="ux-photo-note">${statusLine(c)}</span>`;
    return `<div class="ux-photo${o.on ? ' is-on' : ''}${isPlan(c) ? ' is-plan' : ''}">
      <div class="ux-photo-img"><button type="button" class="ux-photo-open" data-lib="${o.open || 'open'}" data-id="${c.id}" aria-label="Open large view of ${esc(nameOf(c))}">${img(v.thumb, nameOf(c))}</button>
      ${extra && !o.plain ? `<button type="button" class="ux-badge" data-lib="files" data-id="${c.id}">${count(extra, 'version')}</button>` : ''}${select}</div>
      <div class="ux-photo-body"><b title="${esc(nameOf(c))}">${esc(nameOf(c))}</b>${row}</div></div>`;
  }

  const shell = (l, current, sub, actions, inner) => `
    <div class="ux-steps">${host.stepBar(l, current)}</div>
    <div class="ux-libhead"><p class="ux-muted">${sub}</p><div class="ux-starts">${actions}</div></div>${inner}`;
  function waiting(l, current) {
    const e = libs[l.id];
    if (e && e.error && !e.data) return shell(l, current, '', '', `<div class="ux-panel ux-note ux-error">${e.error} <button type="button" class="ux-btn" data-lib="reload">Try again</button></div>`);
    return shell(l, current, '', '', '<div class="ux-note">Loading photos…</div>');
  }
  function inactive(l, current) {
    return shell(l, current, 'This property has no saved photo library yet.', '',
      `<div class="ux-panel ux-note">Photos are added and used directly in the staging tool for this property.<br><button type="button" class="ux-btn ux-btn-primary" data-act="upload-tool" data-id="${l.id}">Add photos in the staging tool</button></div>`);
  }
  function ready(el, l, current) {
    if (ui.listingId !== l.id) { ui = fresh(); ui.listingId = l.id; }
    if (l.own === false) { el.innerHTML = inactive(l, current); return false; }
    if (!libs[l.id]) load(l.id).then(() => host.render());
    host.loadVisible(l);
    if (!dataOf(l.id)) { el.innerHTML = waiting(l, current); return false; }
    if (!dataOf(l.id).active) { el.innerHTML = inactive(l, current); return false; }
    return true;
  }

  // ── Photos ────────────────────────────────────────────
  function photosView(el, l) {
    if (!ready(el, l, 'photos')) return;
    const all = photos(l), list = shownCards(l), n = ui.selected.size;
    const chip = ([k, t]) => `<button type="button" class="ux-chip" data-lib="filter" data-value="${k}" aria-pressed="${ui.filter === k}">${t} <small>${k === 'all' ? all.length : all.filter(c => kindOf(c) === k).length}</small></button>`;
    const focus = document.activeElement?.id === 'ux-libsearch';
    el.innerHTML = shell(l, 'photos', count(all.length, 'source photo'),
      `${all.length ? `<button type="button" class="ux-btn" data-lib="selecting">${ui.selecting ? 'Done' : 'Select photos'}</button>` : ''}<button type="button" class="ux-btn ux-btn-primary" data-lib="add">Add photos</button>`,
      `${all.length ? `<div class="ux-toolbar ux-libbar"><div class="ux-chips" role="group" aria-label="Filter photos">${FILTERS.map(chip).join('')}</div>
        <input id="ux-libsearch" class="ux-field ux-libsearch" type="search" placeholder="Search room or file name" aria-label="Search room or file name" value="${esc(ui.query)}" autocomplete="off"></div>` : ''}
      ${list.length ? `<div class="ux-photos">${list.map(c => card(c, ui.selecting && !isPlan(c) ? { select: 'pick', on: ui.selected.has(c.id) } : {})).join('')}</div>`
        : all.length ? '<div class="ux-panel ux-note">No photos match.</div>'
        : '<div class="ux-panel ux-note">No photos saved to this property yet.<br><button type="button" class="ux-btn ux-btn-primary" data-lib="add">Add photos</button></div>'}
      ${n ? `<div class="ux-selbar"><b>${n} selected</b><button type="button" class="ux-btn ux-btn-primary" data-lib="label-selected">Change label</button><button type="button" class="ux-btn" data-lib="download-selected">Download</button></div>` : ''}`);
    if (focus) { const i = $('ux-libsearch'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  }

  // ── Layers: lightbox, files popover, forms ────────────
  let layerBack = null;
  function closeLayer() { $('ux-layer')?.remove(); if (layerBack && layerBack.isConnected) layerBack.focus(); layerBack = null; }
  function layer(label, html, wide) {
    const back = layerBack || document.activeElement;
    $('ux-layer')?.remove();
    layerBack = back;
    const box = document.createElement('div');
    box.id = 'ux-layer'; box.className = 'ux-picker';
    box.innerHTML = `<div class="ux-picker-box${wide ? ' ux-wide-box' : ''}" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</div>`;
    box.addEventListener('click', e => { if (e.target === box) closeLayer(); else onClick(e); });
    box.addEventListener('change', onChange);
    box.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); closeLayer(); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') box.querySelector(`[data-lib=${e.key === 'ArrowRight' ? 'next' : 'prev'}]`)?.click();
      else if (e.key === 'Tab') {
        const f = [...box.querySelectorAll('button:not([disabled]), input, select, a[href]')], first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    document.body.appendChild(box);
    box.querySelector('[data-lib=close]')?.focus();
    return box;
  }
  const head = (title, sub, actions, lead) => `<div class="ux-picker-head">${lead ? `<div class="ux-picker-lead">${lead}</div>` : ''}<div class="ux-picker-title"><h2>${title}</h2>${sub ? `<span class="ux-muted">${sub}</span>` : ''}</div><div class="ux-starts">${actions}</div></div>`;
  const closeBtn = '<button type="button" class="ux-btn" data-lib="close">Close</button>';

  let viewing = null;                    // { ids:[card ids], at }
  function openLarge(l, id) {
    const ids = shownCards(l).map(c => c.id);
    viewing = { ids: ids.includes(id) ? ids : [id], at: Math.max(0, ids.indexOf(id)) };
    drawLarge(l);
  }
  function drawLarge(l) {
    const c = photos(l).find(x => x.id === viewing.ids[viewing.at]);
    if (!c) return closeLayer();
    const v = versionOf(c);
    const note = v.staged ? 'Made from this photo. It keeps its existing disclosure.' : v.name === 'Smart Corrected' ? 'Approved correction of the original.'
      : isPlan(c) ? 'Private reference. Never used by an image or video engine.' : 'Private original. Not published.';
    layer(nameOf(c), head(esc(nameOf(c)), `Photo ${viewing.at + 1} of ${viewing.ids.length}`,
      `<button type="button" class="ux-btn" data-lib="prev">Previous</button><button type="button" class="ux-btn" data-lib="next">Next</button>${closeBtn}`,
      `<button type="button" class="ux-btn ux-btn-primary" data-lib="download-one" data-id="${c.id}">Download Image</button>`)
      + `<div class="ux-large"><figure>${img(v.big, nameOf(c))}<figcaption><b>${v.name}.</b> ${note}</figcaption></figure>
      <div class="ux-versions"><b>${c.versions.length > 1 ? 'Versions of this photo' : 'This photo'}</b>${c.versions.map(x => `<button type="button" class="ux-vrow${x.key === v.key ? ' is-on' : ''}" data-lib="version" data-id="${c.id}" data-value="${esc(x.key)}" aria-pressed="${x.key === v.key}">${img(x.thumb, x.name)}<span>${x.name}</span></button>`).join('')}</div></div>
      <div class="ux-starts">${v.asUploaded ? `<a class="ux-btn" href="${esc(v.asUploaded)}">File as uploaded</a>` : ''}<button type="button" class="ux-btn" data-lib="label-one" data-id="${c.id}">Edit label</button></div>`, true);
  }
  function openFiles(l, id) {
    const c = photos(l).find(x => x.id === id);
    if (!c) return;
    const sel = versionOf(c);
    layer(nameOf(c) + ' files', head(esc(nameOf(c)), count(c.versions.length, 'file'), closeBtn)
      + `<div class="ux-picker-list">${c.versions.map(x => `<button type="button" class="ux-vrow${x.key === sel.key ? ' is-on' : ''}" data-lib="choose-version" data-id="${c.id}" data-value="${esc(x.key)}">${img(x.thumb, x.name)}<span><b>${x.name}</b><small>${x.staged ? 'Finished image' : x.name === 'Original' ? 'Private' : 'Approved'}</small></span></button>`).join('')}</div>
      <div class="ux-starts"><button type="button" class="ux-btn ux-btn-primary" data-lib="open" data-id="${c.id}">Open large view</button><button type="button" class="ux-btn" data-lib="label-one" data-id="${c.id}">Edit label</button></div>`);
  }

  // ── Labels ────────────────────────────────────────────
  const rooms = () => {
    const clean = list => list.filter(v => !v.startsWith('──')).map(v => v.split(' || ')[0]);
    return { Interior: ['Open Plan (Kitchen / Dining / Living)', ...clean(SINGLE_ROOM_OPTIONS.filter(v => !v.endsWith('|| __fp__')))], Exterior: clean(EXTERIOR_ROOM_OPTIONS), 'Floor Plan': ['Floor Plan'] };
  };
  const roomOptions = (space, chosen) => {
    const list = rooms()[space] || [];
    return (chosen && !list.includes(chosen) ? [chosen, ...list] : list).map(v => `<option${v === chosen ? ' selected' : ''}>${esc(v)}</option>`).join('');
  };
  const seg = (name, items, on) => `<div class="ux-seg" role="group" aria-label="${name}">${items.map(t => `<button type="button" data-lib="seg" data-seg="${name}" data-value="${t}" aria-pressed="${t === on}">${t}</button>`).join('')}</div>`;
  const segValue = (box, name) => box.querySelector(`[data-seg="${name}"][aria-pressed="true"]`)?.dataset.value;
  const labelFields = (space, room) => `<div><span class="ux-lab">Type</span>${seg('Type', ['Interior', 'Exterior', 'Floor Plan'], space)}</div>
    <label><span class="ux-lab">Room or area</span><select class="ux-field" data-room>${roomOptions(space, room)}</select></label>`;

  let labelling = [];
  function openLabel(l, ids) {
    const cards = photos(l).filter(c => ids.includes(c.id));
    if (!cards.length) return;
    labelling = cards;
    const one = cards.length === 1 && cards[0];
    const space = one ? (isPlan(one) ? 'Floor Plan' : one.root.space || 'Interior') : 'Interior';
    layer('Edit label', head(one ? 'Edit label' : `Label ${cards.length} selected photos`, 'A label change never alters the file or its versions.', closeBtn)
      + `<div class="ux-form">${labelFields(space, one ? one.root.room : '')}${one && one.root.filename ? `<div><span class="ux-lab">Original file name, kept</span>${esc(one.root.filename)}</div>` : ''}
      <button type="button" class="ux-btn ux-btn-primary" data-lib="save-label">${cards.length > 1 ? `Save ${cards.length} photos` : 'Save label'}</button></div>`);
  }
  async function saveLabel(l, button) {
    const box = $('ux-layer'), space = segValue(box, 'Type'), label = box.querySelector('[data-room]').value;
    button.disabled = true;
    let failed = 0;
    for (const c of labelling) {
      const r = await asset({ action: 'relabel', listingId: l.id, associationId: c.root.associationId, label, space });
      if (r.status !== 200) failed++;
    }
    await load(l.id, true);
    ui.selected.clear(); ui.selecting = false; closeLayer(); host.render();
    showToast(failed ? `${count(failed, 'label')} could not be saved.` : 'Label saved.', failed ? 'error' : 'success');
  }

  // ── Downloads ─────────────────────────────────────────
  function saveLink(url, name) {
    const a = document.createElement('a');
    a.href = url; a.download = name || ''; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  }
  async function download(items) {   // [{url, name, remote}]
    let failed = 0;
    for (const it of items) {
      if (!it.url) { failed++; continue; }
      if (it.remote) {   // published images are on another address, so fetch the file to keep its name
        try { const res = await fetch(it.url, { cache: 'reload' }); if (!res.ok) throw new Error('storage ' + res.status); const b = await res.blob(); const u = URL.createObjectURL(b); saveLink(u, it.name); setTimeout(() => URL.revokeObjectURL(u), 30000); }
        catch (e) { window.open(it.url, '_blank', 'noopener'); }
      } else saveLink(it.url, it.name);
      if (items.length > 1) await new Promise(r => setTimeout(r, 600));
    }
    if (failed) showToast(`${count(failed, 'file')} could not be downloaded.`, 'error');
  }
  const downloadItem = c => { const v = versionOf(c); return { url: v.download, name: v.staged ? nameOf(c).replace(/[^A-Za-z0-9 ._-]+/g, '') + ' staged.jpg' : '', remote: !!v.staged }; };

  // ── Add photos: batch upload and labelling ────────────
  let batch = [];                        // { key, file, name, state, note, assetId, on }
  const LIMIT = 60 * 1024 * 1024;
  function openAdd(l) {
    batch = [];
    layer('Add photos', head('Add photos to ' + esc(l.address), '<span data-batch-sum></span>', '<button type="button" class="ux-btn" data-lib="close">Back to library</button>')
      + `<div class="ux-add"><div class="ux-add-files"><label class="ux-drop">Drop photos here or <span class="ux-btn ux-btn-small">Choose files</span> JPEG, PNG, WEBP or HEIC, up to 60 MB each
        <input type="file" accept="image/jpeg,image/png,image/webp,.heic,.heif" multiple data-files></label><div class="ux-photos ux-batch"></div></div>
      <div class="ux-panel ux-form ux-add-form" hidden><b data-sel-title></b><span class="ux-muted">Each can be changed later.</span>${labelFields('Interior', '')}
        <div><span class="ux-lab">Photo status</span>${seg('Status', ['Camera Ready', 'Source photo'], 'Camera Ready')}</div>
        <button type="button" class="ux-btn ux-btn-primary" data-lib="save-batch" data-save></button></div></div>`, true);
    const drop = $('ux-layer').querySelector('.ux-drop');
    drop.addEventListener('dragover', e => { e.preventDefault(); });
    drop.addEventListener('drop', e => { e.preventDefault(); addFiles(l, [...e.dataTransfer.files]); });
  }
  function addFiles(l, files) {
    files.forEach(file => {
      const item = { key: 'b' + (++run) + Math.random().toString(36).slice(2, 6), file, name: file.name, state: 'ready', note: 'Ready to label', on: true, preview: '' };
      if (!/^image\/(jpeg|png|webp)$/.test(file.type) && !isHeicFile(file)) { item.state = 'bad'; item.note = 'That file type is not supported'; item.on = false; }
      else if (file.size > LIMIT) { item.state = 'bad'; item.note = 'Larger than 60 MB'; item.on = false; }
      else if (!isHeicFile(file)) item.preview = URL.createObjectURL(file);
      batch.push(item);
    });
    drawBatch();
  }
  function drawBatch() {
    const box = $('ux-layer');
    const grid = box && box.querySelector('.ux-batch');
    if (!grid) return;
    grid.innerHTML = batch.map(b => `<div class="ux-photo${b.on && b.state !== 'saved' ? ' is-on' : ''}"><div class="ux-photo-img">
        <span class="ux-photo-open ux-photo-static">${b.preview ? `<img src="${b.preview}" alt="">` : `<span class="ux-empty-photo">${/\.hei[cf]$/i.test(b.name) ? 'HEIC' : 'No preview'}</span>`}</span>
        ${b.state === 'ready' || b.state === 'retry' ? `<button type="button" class="ux-mark${b.on ? ' is-on' : ''}" data-lib="batch-pick" data-value="${b.key}" aria-pressed="${b.on}" aria-label="Select ${esc(b.name)}">${b.on ? '✓' : ''}</button>` : ''}</div>
      <div class="ux-photo-body"><b title="${esc(b.name)}">${esc(b.name)}</b><span class="ux-photo-note${b.state === 'retry' || b.state === 'bad' ? ' ux-error' : ''}">${esc(b.note)}</span></div></div>`).join('');
    const chosen = batch.filter(b => b.on && (b.state === 'ready' || b.state === 'retry'));
    const form = box.querySelector('.ux-add-form');
    form.hidden = !chosen.length;
    box.querySelector('[data-sel-title]').textContent = `Label ${count(chosen.length, 'selected photo')}`;
    const save = box.querySelector('[data-save]');
    save.textContent = `Save ${count(chosen.length, 'photo')}`;
    save.disabled = ui.busy;
    const by = s => batch.filter(b => b.state === s).length;
    box.querySelector('[data-batch-sum]').textContent = batch.length ? [`${batch.length} chosen`, by('ready') && `${by('ready')} ready`, by('saved') && `${by('saved')} saved`, by('duplicate') && `${by('duplicate')} already in this property`, by('retry') && `${by('retry')} to retry`, by('bad') && `${by('bad')} not usable`].filter(Boolean).join(', ') : '';
  }
  const WHY = { 0: 'Interrupted. Retry', 401: 'Signed out. Sign in and retry', 409: 'This property cannot take photos', 413: 'Larger than 60 MB', 415: 'That file type is not supported', 422: 'Did not verify. Retry', 503: 'Library unavailable. Retry' };
  async function uploadOne(listingId, item, kind, label) {
    const set = (state, note) => { item.state = state; item.note = note; drawBatch(); };
    try {
      let file = item.file, heic = null;
      if (isHeicFile(file)) {
        set('busy', 'Converting from HEIC');
        heic = file;
        file = await convertHeicToJpegFile(heic);
        if (!file) return set('bad', 'Could not convert this HEIC file');
      }
      set('busy', 'Uploading');
      const native = new Uint8Array(await file.arrayBuffer()), mime = file.type;
      const url = URL.createObjectURL(file);
      const picture = await new Promise(res => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight, img: i }); i.onerror = () => res(null); i.src = url; });
      if (!picture) { URL.revokeObjectURL(url); return set('bad', 'Could not be read as an image'); }
      let proc = null, thumb = null;
      if (!(mime === 'image/jpeg' && Math.max(picture.w, picture.h) <= SSP_INV.PROC_MAX_DIM && native.length <= SSP_INV.PROC_MAX_BYTES)) proc = await SSP_INV.derive(picture, SSP_INV.PROC_MAX_DIM, SSP_INV.PROC_MAX_BYTES);
      if (!(mime === 'image/jpeg' && Math.max(picture.w, picture.h) <= SSP_INV.THUMB_DIM && native.length <= SSP_INV.THUMB_MAX_BYTES)) thumb = await SSP_INV.derive(picture, SSP_INV.THUMB_DIM, 400000);
      URL.revokeObjectURL(url);
      const part = async p => p ? { bytes: p.length, sha256: await SSP_INV.sha256(p) } : undefined;
      const base = { listingId, kind, sha256: await SSP_INV.sha256(native), bytes: native.length, mime, filename: item.name, room: label,
        width: picture.w, height: picture.h, processing: await part(proc), thumb: await part(thumb) };
      const init = await asset({ ...base, action: 'init' });
      if (init.status !== 200) return set('retry', WHY[init.status] || 'Not saved. Retry');
      let id = init.body.assetId;
      if (!init.body.duplicate) {
        const u = init.body.uploads;
        await SSP_INV.put(u.native, native);
        if (proc && u.processing) await SSP_INV.put(u.processing, proc);
        if (thumb && u.thumb) await SSP_INV.put(u.thumb, thumb);
        const done = await asset({ ...base, action: 'complete', uploadId: init.body.uploadId });
        if (done.status !== 200) return set('retry', WHY[done.status] || 'Not saved. Retry');
        id = done.body.assetId;
      }
      item.assetId = id; item.on = false;
      if (heic) {   // keep the HEIC file itself too; the photo is already saved if this part fails
        const raw = new Uint8Array(await heic.arrayBuffer());
        const spec = { listingId, assetId: id, sha256: await SSP_INV.sha256(raw), bytes: raw.length };
        const up = await asset({ ...spec, action: 'as_uploaded_init' });
        if (up.status === 200) { await SSP_INV.put(up.body.upload, raw); await asset({ ...spec, action: 'as_uploaded_complete', uploadId: up.body.uploadId }); }
      }
      set(init.body.duplicate && init.body.linked === false ? 'duplicate' : 'saved', init.body.duplicate && init.body.linked === false ? 'Already in this property' : 'Saved');
    } catch (e) { set('retry', 'Interrupted. Retry'); }
  }
  async function saveBatch(l) {
    const box = $('ux-layer');
    const space = segValue(box, 'Type'), label = box.querySelector('[data-room]').value;
    const kind = segValue(box, 'Status') === 'Source photo' ? 'source_original' : 'camera_ready';
    const chosen = batch.filter(b => b.on && (b.state === 'ready' || b.state === 'retry'));
    if (!chosen.length) return;
    ui.busy = true; drawBatch();
    for (const item of chosen) await uploadOne(l.id, item, kind, label);
    const entry = await load(l.id, true);
    const byId = {}; ((entry.data && entry.data.assets) || []).forEach(a => { byId[a.assetId] = a; });
    for (const item of chosen) {
      const a = item.assetId && item.state === 'saved' && byId[item.assetId];
      if (a) await asset({ action: 'relabel', listingId: l.id, associationId: a.associationId, label, space });
    }
    await load(l.id, true);
    ui.busy = false; drawBatch(); host.render();
  }

  // ── Smart Correct ─────────────────────────────────────
  function scSets(l) {
    const d = dataOf(l.id), cards = photos(l), byAsset = {};
    cards.forEach(c => c.versions.forEach(v => { if (v.asset) byAsset[v.asset.assetId] = { card: c, asset: v.asset }; }));
    const latest = {}; d.runs.forEach(r => { latest[r.sourceAssetId] = r; });
    const eligible = cards.filter(c => !isPlan(c) && !c.root.corrected && !c.versions.some(v => v.name === 'Smart Corrected')
      && !['running', 'ready', 'approved'].includes((latest[c.id] || {}).state));
    const pair = r => byAsset[r.sourceAssetId] && { run: r, card: byAsset[r.sourceAssetId].card, source: byAsset[r.sourceAssetId].asset };
    const running = d.runs.filter(r => r.state === 'running').map(pair).filter(Boolean);
    const review = d.runs.filter(r => r.state === 'ready').map(pair).filter(Boolean);
    const approved = d.runs.filter(r => r.state === 'approved').map(pair).filter(Boolean);
    return { cards, latest, eligible, running, review, approved };
  }
  const counterText = l => { const c = dataOf(l.id).counter; return `${Math.max(0, Math.min(5, c.total - c.charged * 5))} of 5`; };
  const images = n => n === 1 ? '1 Image' : `${n} Images`;

  async function refreshQuote(l) {
    const n = ui.scPick.size;
    if (!n) { ui.quote = null; return; }
    const r = await smart({ action: 'quote', count: n });
    if (ui.scPick.size !== n) return;
    ui.quote = r.status === 200 ? { ...r.body, n } : { n, error: true };
    host.render();
  }
  function watchRunning(l, any) {
    stopPoll();
    if (!any) return;
    const at = run;
    poll = setTimeout(async () => {
      poll = null;
      await load(l.id, true);
      if (at === run && host.current() === 'smart:' + l.id) host.render();
    }, 3500);
  }

  function smartView(el, l) {
    if (!ready(el, l, 'smart')) return;
    const s = scSets(l);
    [...ui.scPick].forEach(id => { if (!s.eligible.some(c => c.id === id)) ui.scPick.delete(id); });
    const tab = (k, t, n) => `<button type="button" class="ux-chip" data-lib="sc" data-value="${k}" aria-pressed="${ui.sc === k}">${t} <small>${n}</small></button>`;
    let inner = `<div class="ux-chips ux-scstates" role="group" aria-label="Smart Correct">${tab('eligible', 'Eligible', s.eligible.length)}${tab('review', 'Awaiting review', s.review.length)}${tab('approved', 'Approved', s.approved.length)}</div>`;
    if (s.running.length) inner += `<div class="ux-panel ux-resume" role="status"><div><b>Correcting ${count(s.running.length, 'photo')}</b> <span class="ux-muted">${s.running.map(x => esc(nameOf(x.card))).join(', ')}. You can leave this page. Results are saved as private drafts.</span></div></div>`;
    if (ui.sc === 'eligible') {
      const q = ui.quote, n = ui.scPick.size;
      const failed = c => (s.latest[c.id] || {}).state === 'failed';
      inner += `<div class="ux-sc"><div class="ux-sc-main">${s.eligible.length ? `<div class="ux-photos">${s.eligible.map(c => card(c, { select: 'sc-pick', on: ui.scPick.has(c.id), open: 'sc-pick', plain: true,
          note: failed(c) ? 'Last run did not finish. Not counted.' : 'Not corrected' })).join('')}</div>`
        : `<div class="ux-panel ux-note">${s.cards.length ? 'No photo is waiting for Smart Correct.' : 'No photos saved to this property yet.'}<br><button type="button" class="ux-btn" data-act="photos" data-id="${l.id}">Open Photos</button></div>`}</div>
        <aside class="ux-panel ux-form ux-sc-side"><b>${n ? count(n, 'photo') + ' selected' : 'Select photos to correct'}</b>
          <div>Correction counter: <b>${counterText(l)}</b></div>
          ${n ? `<div>${!q || q.n !== n ? 'Checking the cost…' : q.error ? 'The cost could not be checked.' : `This run uses <b>${images(q.owed)}</b>`}</div>` : ''}
          <span class="ux-muted">Every 5 corrections use 1 Image. The original of each photo is kept.</span>
          <button type="button" class="ux-btn ux-btn-primary" data-lib="review-cost"${n && q && q.n === n && !q.error ? '' : ' disabled'}>Review cost</button>
          ${n ? '<button type="button" class="ux-btn" data-lib="sc-clear">Clear selection</button>' : s.eligible.length > 1 ? '<button type="button" class="ux-btn" data-lib="sc-all">Select all</button>' : ''}</aside></div>`;
    } else {
      const approved = ui.sc === 'approved', list = approved ? s.approved : s.review;
      ui.scAt = Math.max(0, Math.min(ui.scAt, list.length - 1));
      const cur = list[ui.scAt];
      if (!cur) inner += `<div class="ux-panel ux-note">${approved ? 'No approved corrections yet.' : 'Nothing is waiting for review.'}</div>`;
      else {
        const status = x => approved ? 'Approved' : x.run.unchanged ? 'Manual review: unchanged' : 'Waiting for you';
        inner += `<div class="ux-sc ux-review"><div class="ux-queue">${list.map((x, i) => `<div class="ux-qrow${i === ui.scAt ? ' is-on' : ''}">
              ${approved ? `<input type="checkbox" data-pickrun="${x.run.runId}" ${ui.approvedPick.has(x.run.runId) ? 'checked' : ''} aria-label="Select ${esc(nameOf(x.card))} for download">` : ''}
              <button type="button" class="ux-vrow" data-lib="sc-at" data-value="${i}">${img(x.run.thumbUrl || x.source.thumbUrl, '')}<span><b>${esc(nameOf(x.card))}</b><small>${status(x)}</small></span></button></div>`).join('')}</div>
          <div class="ux-compare"><div class="ux-compare-head"><b>${esc(nameOf(cur.card))}, ${ui.scAt + 1} of ${list.length}</b><div class="ux-starts">
              <button type="button" class="ux-btn ux-btn-small" data-lib="sc-prev">Previous</button><button type="button" class="ux-btn ux-btn-small" data-lib="sc-next">Next</button><button type="button" class="ux-btn ux-btn-small" data-lib="sc-large">Large comparison</button></div></div>
            <div class="ux-pair-img"><figure>${img(cur.source.processingUrl, 'Original')}<figcaption><b>Original</b>, kept</figcaption></figure>
              <figure>${img(cur.run.processingUrl, 'Corrected')}<figcaption><b>Corrected</b>, ${approved ? 'approved' : 'private draft'}</figcaption></figure></div>
            <div class="ux-starts">${approved
              ? `<button type="button" class="ux-btn ux-btn-primary" data-lib="dl-approved">Download approved JPG</button>${ui.approvedPick.size ? `<button type="button" class="ux-btn" data-lib="dl-approved-selected">Download selected (${ui.approvedPick.size})</button>` : ''}`
              : `<button type="button" class="ux-btn ux-btn-primary" data-lib="approve" data-value="${cur.run.runId}"${ui.busy ? ' disabled' : ''}>Approve correction</button><button type="button" class="ux-btn" data-lib="keep" data-value="${cur.run.runId}"${ui.busy ? ' disabled' : ''}>Keep original</button>`}</div>
            <p class="ux-muted">${approved ? 'Camera Ready. Available in Photos and in eligible workspaces. Not published.' : cur.run.unchanged ? 'The engine left this photo unchanged. Check it yourself before approving.' : 'Saved as a private draft. You can leave and come back without running it again.'}</p></div></div>`;
      }
    }
    el.innerHTML = shell(l, 'smart', 'Optional preparation that produces a Camera Ready photo.', '', inner);
    watchRunning(l, s.running.length > 0);
  }

  function largeCompare(l) {
    const list = ui.sc === 'approved' ? scSets(l).approved : scSets(l).review, cur = list[ui.scAt];
    if (!cur) return;
    layer('Large comparison', head(esc(nameOf(cur.card)), 'Original and corrected', closeBtn,
      ui.sc === 'approved' ? '<button type="button" class="ux-btn ux-btn-primary" data-lib="dl-approved">Download Image</button>' : '')
      + `<div class="ux-pair-img ux-pair-large"><figure>${img(cur.source.processingUrl, 'Original')}<figcaption>Original</figcaption></figure><figure>${img(cur.run.processingUrl, 'Corrected')}<figcaption>Corrected</figcaption></figure></div>`, true);
  }
  function costReview(l) {
    const q = ui.quote, c = dataOf(l.id).counter, n = q.n;
    const now = Math.max(0, c.total - c.charged * 5), after = c.total + q.inflight + n - (c.charged + q.owed) * 5;
    const row = (a, b) => `<span>${a}</span><b>${b}</b>`;
    layer('Review cost', head('Review cost', 'Nothing runs until you accept', closeBtn)
      + `<div class="ux-panel ux-cost">${row('Photos in this run', n)}${row('Correction counter now', `${Math.min(5, now)} of 5`)}${row('Counter after this run', `${Math.max(0, Math.min(5, after))} of 5`)}${row('Images used', q.owed)}${row('Images remaining after', Math.max(0, q.balance - q.owed))}</div>
      <p class="ux-muted">Every 5 corrections use 1 Image. A run that does not finish is not counted. Results are saved as private drafts.</p>
      ${q.sufficient ? '' : '<p class="ux-error">You do not have enough Images for this run.</p>'}
      <div class="ux-starts"><button type="button" class="ux-btn" data-lib="close">Back</button><button type="button" class="ux-btn ux-btn-primary" data-lib="accept"${q.sufficient ? '' : ' disabled'}>Accept and run</button></div>`);
  }
  async function accept(l, button) {
    button.disabled = true;
    const ids = [...ui.scPick];
    ui.requestKey = ui.requestKey || ('sc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
    const r = await smart({ action: 'start', listingId: l.id, assetIds: ids, requestKey: ui.requestKey });
    if (r.status === 0) { button.disabled = false; return showToast('The connection dropped. Choose Accept and run again; nothing runs twice.', 'error'); }
    ui.requestKey = null;
    closeLayer();
    if (r.status !== 202) showToast(r.body.code === 'NO_CREDITS' || r.body.code === 'NO_SUB' ? 'Not enough Images for this run.' : r.body.error && r.body.error.includes(' ') ? r.body.error : 'Smart Correct could not be started. Nothing was charged.', 'error');
    else { ui.scPick.clear(); ui.quote = null; }
    await load(l.id, true); host.render();
  }
  async function decide(l, runId, decision) {
    ui.busy = true; host.render();
    const r = await smart({ action: 'decide', runId, decision });
    ui.busy = false;
    await load(l.id, true); host.render();
    if (r.status !== 200) showToast('That could not be saved. Please try again.', 'error');
    else showToast(decision === 'approve' ? 'Approved. The photo is now Camera Ready.' : 'Original kept.', 'success');
  }

  // ── Shared photo picker for Staging, Presets and Hero Shots ──
  const PURPOSE = { staging: 'Choose photos to stage', presets: 'Choose photos for Presets', hero: 'Choose photos for Hero Shots' };
  let picking = null;                    // { listingId, purpose, chosen:Map(cardId -> versionKey), show }
  async function openPicker(listingId, purpose, have) {
    const l = host.find(listingId);
    if (!l) return;
    await Promise.all([load(listingId), host.loadVisible(l)]);
    if (!isActive(listingId)) return;
    picking = { listingId, purpose, chosen: new Map(), show: 'all', have: new Set(have || []) };
    drawPicker(true);
  }
  const eligibleVersions = c => c.versions.filter(v => v.asset && (picking.show === 'all' || (picking.show === 'originals' ? v.name === 'Original' : v.name === 'Smart Corrected')));
  function drawPicker(open) {
    const l = host.find(picking.listingId), all = photos(l).filter(c => !isPlan(c) && eligibleVersions(c).length);
    if (open && !photos(l).some(c => !isPlan(c))) return false;
    const chip = (k, t) => `<button type="button" class="ux-chip" data-lib="pick-show" data-value="${k}" aria-pressed="${picking.show === k}">${t}</button>`;
    const scrolled = $('ux-layer')?.querySelector('.ux-picker-list')?.scrollTop || 0;
    const n = picking.chosen.size;
    layer(PURPOSE[picking.purpose], head(PURPOSE[picking.purpose], esc(l.address), '<button type="button" class="ux-btn" data-lib="close">Cancel</button>')
      + `<div class="ux-chips" role="group" aria-label="Show">${chip('all', 'All usable')}${chip('originals', 'Originals')}${chip('approved', 'Approved versions')}</div>
      <div class="ux-picker-list">${all.length ? `<div class="ux-photos">${all.map(c => {
          const list = eligibleVersions(c), v = list.find(x => x.key === picking.chosen.get(c.id)) || list.find(x => x.name === 'Smart Corrected') || list[0];
          const taken = list.some(x => picking.have.has(x.key));
          return card({ ...c, versions: list }, { version: v, open: taken ? 'noop' : 'picker-toggle', plain: true, select: taken ? null : 'picker-toggle', on: picking.chosen.has(c.id),
            note: taken ? 'Already open in this tab' : list.length > 1 ? null : v.name });
        }).join('')}</div>` : '<p class="ux-note">No photos here yet.</p>'}</div>
      <div class="ux-starts ux-picker-foot"><button type="button" class="ux-btn" data-lib="picker-upload">Upload from this device</button><span>${count(n, 'photo')} chosen</span>
        <button type="button" class="ux-btn ux-btn-primary" data-lib="picker-use"${n ? '' : ' disabled'}>Use ${n || ''} ${n === 1 ? 'photo' : 'photos'}</button></div>`, true);
    const list = $('ux-layer').querySelector('.ux-picker-list');
    list.scrollTop = scrolled;
    return true;
  }
  async function usePicked(button) {
    const l = host.find(picking.listingId), purpose = picking.purpose;
    const chosen = photos(l).filter(c => picking.chosen.has(c.id)).map(c => ({ card: c, version: c.versions.find(v => v.key === picking.chosen.get(c.id)) })).filter(x => x.version);
    button.disabled = true; button.textContent = 'Opening…';
    const out = [];
    for (const x of chosen) {
      const r = await asset({ action: 'pick', listingId: l.id, assetId: x.version.key });
      if (r.status === 200) out.push({ assetId: r.body.assetId, name: r.body.filename, mimeType: r.body.mime, base64: r.body.data, room: x.card.root.room, space: x.card.root.space });
    }
    const missed = chosen.length - out.length;
    closeLayer();
    if (out.length) host.useInTool(out, purpose);
    if (missed) showToast(`${count(missed, 'photo')} could not be opened.`, 'error');
  }

  // ── Gallery across listings ───────────────────────────
  async function loadGallery() {
    const at = run, r = await asset({ action: 'gallery' });
    if (at !== run) return;
    gallery = r.status === 200 && Array.isArray(r.body.assets) ? { assets: r.body.assets } : { assets: [], error: true };
    host.render();
  }
  function galleryView(el) {
    if (!gallery) { gallery = { loading: true, assets: [] }; loadGallery(); }
    const q = galleryQuery.toLowerCase();
    const focus = document.activeElement?.id === 'ux-gsearch';
    const sections = host.listings().filter(l => !l.hidden && l.address.toLowerCase().includes(q)).map(l => {
      const ready = galleryKind === 'finished' ? [] : gallery.assets.filter(a => a.listingId === l.id);
      const done = galleryKind === 'ready' ? [] : (l.thumbnails || []).filter(t => t.stagedUrl);
      if (!ready.length && !done.length) return '';
      const hero = window.sspHero;
      const tile = (src, full, name, kind, dl, badge = '') => `<div class="ux-photo"><div class="ux-photo-img"><button type="button" class="ux-photo-open" data-lib="g-open" data-full="${esc(full)}" data-name="${esc(name)}" data-dl="${esc(dl || '')}">${img(src, name)}</button></div>
        <div class="ux-photo-body"><b${kind === 'Hero Shot' ? ' class="ux-wrap"' : ''}>${esc(name)}</b><span class="ux-photo-note">${kind}${badge}</span></div></div>`;
      return `<section class="ux-gsec"><h2 class="ux-h2">${esc(l.address)} <button type="button" class="ux-btn ux-btn-small" data-act="open" data-id="${l.id}">Open property</button></h2>
        <div class="ux-photos">${ready.map(a => tile(a.thumbUrl, a.processingUrl, (hero ? hero.compactRoom(a.room) : a.room) || 'Photo', a.corrected ? 'Camera Ready, Smart Corrected' : 'Camera Ready', a.downloadUrl)).join('')}
        ${done.map(t => tile(t.thumbnailUrl || t.stagedUrl, t.stagedUrl, hero ? (t.heroAsset ? hero.title(t.heroAsset, t.roomName) : hero.compactRoom(t.roomName || 'Room')) : t.roomName || 'Room', t.tier === 'hero_shot' ? 'Hero Shot' : 'Finished', '', hero ? hero.badgeHtml(t.heroAsset) : '')).join('')}</div></section>`;
    }).join('');
    const chip = (k, t) => `<button type="button" class="ux-chip" data-lib="g-kind" data-value="${k}" aria-pressed="${galleryKind === k}">${t}</button>`;
    el.innerHTML = `<div class="ux-head"><div><h1 class="ux-title">My Gallery</h1><p class="ux-muted">Every property, from the same photo library.</p></div>
        <a class="ux-btn" href="/gallery.html" target="_blank" rel="noopener">Open the full Gallery</a></div>
      <div class="ux-toolbar ux-libbar"><div class="ux-chips" role="group" aria-label="Show">${chip('all', 'All')}${chip('ready', 'Camera Ready')}${chip('finished', 'Finished')}</div>
        <input id="ux-gsearch" class="ux-field ux-libsearch" type="search" placeholder="Search by address" aria-label="Search by address" value="${esc(galleryQuery)}" autocomplete="off"></div>
      ${gallery.error ? '<div class="ux-panel ux-note ux-error">Camera Ready photos could not be loaded. <button type="button" class="ux-btn" data-lib="g-reload">Try again</button></div>' : ''}
      ${sections || `<div class="ux-panel ux-note">${gallery.loading ? 'Loading photos…' : 'Nothing to show yet.'}</div>`}`;
    if (focus) { const i = $('ux-gsearch'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  }

  // ── Events ────────────────────────────────────────────
  const listingNow = () => host.find(picking && $('ux-layer') && /^Choose photos/.test($('ux-layer').firstElementChild.getAttribute('aria-label')) ? picking.listingId : ui.listingId);
  function onClick(e) {
    const b = e.target.closest('[data-lib]');
    if (!b) return;
    const act = b.dataset.lib, id = b.dataset.id, value = b.dataset.value, l = listingNow();
    const toggle = (set, key) => set.has(key) ? set.delete(key) : set.add(key);
    switch (act) {
      case 'close': closeLayer(); break;
      case 'reload': load(l.id, true).then(host.render); break;
      case 'filter': ui.filter = value; host.render(); break;
      case 'selecting': ui.selecting = !ui.selecting; ui.selected.clear(); host.render(); break;
      case 'pick': toggle(ui.selected, id); host.render(); break;
      case 'open': openLarge(l, id); break;
      case 'files': openFiles(l, id); break;
      case 'choose-version': ui.version[id] = value; closeLayer(); host.render(); break;
      case 'version': ui.version[id] = value; host.render(); drawLarge(l); break;
      case 'prev': case 'next': viewing.at = (viewing.at + (act === 'next' ? 1 : viewing.ids.length - 1)) % viewing.ids.length; drawLarge(l); break;
      case 'label-one': openLabel(l, [id]); break;
      case 'label-selected': openLabel(l, [...ui.selected]); break;
      case 'save-label': saveLabel(l, b); break;
      case 'seg': {
        b.parentNode.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
        if (b.dataset.seg === 'Type') { const s = $('ux-layer').querySelector('[data-room]'); s.innerHTML = roomOptions(value, ''); }
        break;
      }
      case 'download-one': download([downloadItem(photos(l).find(c => c.id === id))]); break;
      case 'download-selected': download(photos(l).filter(c => ui.selected.has(c.id)).map(downloadItem)); break;
      case 'add': openAdd(l); break;
      case 'batch-pick': { const item = batch.find(x => x.key === value); if (item) { item.on = !item.on; drawBatch(); } break; }
      case 'save-batch': saveBatch(l); break;
      case 'sc': ui.sc = value; ui.scAt = 0; host.render(); break;
      case 'sc-pick': toggle(ui.scPick, id); ui.requestKey = null; host.render(); refreshQuote(l); break;
      case 'sc-all': scSets(l).eligible.forEach(c => ui.scPick.add(c.id)); ui.requestKey = null; host.render(); refreshQuote(l); break;
      case 'sc-clear': ui.scPick.clear(); ui.quote = null; host.render(); break;
      case 'review-cost': costReview(l); break;
      case 'accept': accept(l, b); break;
      case 'sc-at': ui.scAt = Number(value); host.render(); break;
      case 'sc-prev': case 'sc-next': { const n = (ui.sc === 'approved' ? scSets(l).approved : scSets(l).review).length; ui.scAt = (ui.scAt + (act === 'sc-next' ? 1 : n - 1)) % n; host.render(); break; }
      case 'sc-large': largeCompare(l); break;
      case 'approve': decide(l, value, 'approve'); break;
      case 'keep': decide(l, value, 'keep_original'); break;
      case 'dl-approved': { const x = scSets(l).approved[ui.scAt]; if (x) download([{ url: x.run.downloadUrl }]); break; }
      case 'dl-approved-selected': download(scSets(l).approved.filter(x => ui.approvedPick.has(x.run.runId)).map(x => ({ url: x.run.downloadUrl }))); break;
      case 'picker-toggle': {
        if (picking.chosen.has(id)) picking.chosen.delete(id);
        else {
          const c = photos(l).find(x => x.id === id), list = eligibleVersions(c);
          const sel = $('ux-layer').querySelector(`select[data-ver="${id}"]`);
          picking.chosen.set(id, sel ? sel.value : (list.find(x => x.name === 'Smart Corrected') || list[0]).key);
        }
        drawPicker(); break;
      }
      case 'pick-show': picking.show = value; picking.chosen.clear(); drawPicker(); break;
      case 'picker-use': usePicked(b); break;
      case 'picker-upload': closeLayer(); host.uploadFromDevice(); break;
      case 'g-kind': galleryKind = value; host.render(); break;
      case 'g-reload': gallery = null; host.render(); break;
      case 'g-open': layer(b.dataset.name, head(esc(b.dataset.name), '', closeBtn,
          `<button type="button" class="ux-btn ux-btn-primary" data-lib="g-download" data-url="${esc(b.dataset.dl || b.dataset.full)}" data-remote="${b.dataset.dl ? '' : '1'}" data-name="${esc(b.dataset.name)}">Download Image</button>`)
        + `<div class="ux-large"><figure>${img(b.dataset.full, b.dataset.name)}</figure></div>`, true); break;
      case 'g-download': download([{ url: b.dataset.url, remote: !!b.dataset.remote, name: b.dataset.remote ? b.dataset.name.replace(/[^A-Za-z0-9 ._-]+/g, ' ').trim() + '.jpg' : '' }]); break;
    }
  }
  function onChange(e) {
    const t = e.target;
    if (t.dataset.files !== undefined) { addFiles(host.find(ui.listingId), [...t.files]); t.value = ''; }
    else if (t.dataset.ver) {
      if ($('ux-layer') && picking && t.closest('#ux-layer')) { picking.chosen.set(t.dataset.ver, t.value); drawPicker(); }
      else { ui.version[t.dataset.ver] = t.value; host.render(); }
    } else if (t.dataset.pickrun) { if (t.checked) ui.approvedPick.add(t.dataset.pickrun); else ui.approvedPick.delete(t.dataset.pickrun); host.render(); }
  }
  function onInput(e) {
    if (e.target.id === 'ux-libsearch') { ui.query = e.target.value; host.render(); }
    else if (e.target.id === 'ux-gsearch') { galleryQuery = e.target.value; host.render(); }
  }

  root.sspLibrary = {
    attach: h => { host = h; },
    photos: photosView, smart: smartView, gallery: galleryView,
    onClick, onChange, onInput, load, isActive, openPicker, leaveView, reset,
    refresh: () => { gallery = null; Object.keys(libs).forEach(k => { delete libs[k].wait; delete libs[k]; }); },
  };
})(window);

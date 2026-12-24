/* ssp-video.js — UX-001 Phase 4 (Dec 24, 2026). Listing Video in five steps: Photos, Order, Motion, Format & audio, Confirm.
 * Presentation only. Selection, eligibility, motion rules, quoting, charging and rendering are the functions already in
 * build-video-demo.html; this file rearranges their screens. On only where app_metadata.ux001 === true. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SCENE_LIMIT = 30;
  let on = false, sel = null, sub = 'motion', filter = 'all', before = null, orderNote = '', busy = '';
  let plan = null, planSig = '';
  const base = {};

  async function allowed() {
    try {
      const token = reelAccessToken(), cfg = root.sspPublicConfig();
      if (!token) return false;
      const res = await fetch(cfg.supabaseUrl + '/auth/v1/user', { headers: { apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + token } });
      if (!res.ok) return false;
      const u = await res.json();
      return !!(u && u.id === REAL_USER_ID && u.app_metadata && u.app_metadata.ux001 === true);
    } catch (e) { return false; }
  }

  async function start() { if (await allowed()) enable(); }

  function enable() {
    if (on) return;
    on = true;
    MAX_FRAMES = SCENE_LIMIT;
    document.body.classList.add('uxv');
    ['renderGallery', 'renderUpload', 'renderOrderStep', 'renderMotionStep', 'goToStep', 'runAutoSelectAndAdvance', 'closeLightbox', 'updateAudioSelection', 'renderReelPlan', 'renderReelMotion'].forEach(n => { base[n] = root[n]; });
    root.renderGallery = () => { renderPicker(); };
    root.renderUpload = () => { base.renderUpload(); decorateUploads(); summary(); };
    root.renderOrderStep = renderOrder;
    root.renderMotionStep = renderMotion;
    root.goToStep = n => { if (n !== 3) sub = 'motion'; base.goToStep(n); if (n === 1) { renderPicker(); root.renderUpload(); } bar(n); };
    // Leaving Photos no longer runs the AI. It runs when AI Auto Order or AI motion picks is pressed.
    root.runAutoSelectAndAdvance = async () => {
      if (frames.some(f => !f.realUrl)) return alert('Still uploading one or more photos — give it a moment and try again.');
      await Promise.all(frames.map(syncSavedPhoto));
      root.goToStep(2);
    };
    root.closeLightbox = () => { base.closeLightbox(); if (visible('stepUpload')) renderPicker(); };
    // The voice picker on Format & audio is the one narration question; the Yes/No toggle on Photos is gone.
    root.updateAudioSelection = () => {
      const voice = $('narrationSelect') && $('narrationSelect').value;
      window._narrationPreference = !!voice;
      base.updateAudioSelection();
      if (!voice && $('narrationNote')) $('narrationNote').textContent = 'No narration. Pick a voice to add it.';
    };
    root.renderReelPlan = () => { base.renderReelPlan(); reelScenes('reelPlanBoard', 'story'); };
    root.renderReelMotion = () => { base.renderReelMotion(); reelScenes('reelMotionBoard', 'motion'); };
    frame();
    const n = visible('stepOrder') ? 2 : visible('stepMotion') ? 3 : visible('stepConfirm') ? 4 : 1;
    if (!visible('resultPanel') && !visible('stepReelIntake') && !visible('stepReelPhotos')) root.goToStep(n);
    else bar(n);
  }
  const visible = id => !!$(id) && !$(id).classList.contains('hidden');

  // Static additions to the existing panels, made once.
  function frame() {
    // The page keeps updating its own four step markers; they stay in the document, hidden behind these five.
    $('stepsBar').insertAdjacentHTML('afterend', '<div class="steps" id="uxvSteps"></div>');
    $('photoGallery').insertAdjacentHTML('beforebegin', '<div class="uxv-toolbar" id="uxvFilters"></div>');
    $('stepUpload').querySelector('.action-row').insertAdjacentHTML('afterbegin', '<div class="uxv-summary" id="uxvSummary" role="status"></div>');
    const title = $('stepUpload').querySelector('.panel-title'), note = $('stepUpload').querySelector('.panel-sub');
    title.textContent = 'Choose your scenes';
    note.textContent = 'Each card is one scene. A card showing Original and Enhanced is a verified pair and can use Room Reveal.';
    $('stepOrder').querySelector('.panel-title').textContent = 'Order the scenes';
    $('stepOrder').querySelector('.panel-sub').textContent = 'Press AI Auto Order for a suggested sequence, or drag the cards. Motion is chosen on the next step.';
    $('orderStepNotice').insertAdjacentHTML('beforebegin', '<div class="uxv-toolbar" id="uxvOrderTools"></div>');
    const split = document.createElement('div');
    split.className = 'uxv-split';
    split.innerHTML = '<div id="uxvGrid" class="uxv-grid"></div><div class="uxv-backdrop" id="uxvBackdrop"></div><div id="uxvEditor" class="uxv-editor" role="dialog" aria-modal="true" aria-label="Motion editor" tabindex="-1"></div>';
    $('motionList').before(split);
    split.before(Object.assign(document.createElement('div'), { className: 'uxv-toolbar', id: 'uxvMotionTools' }));
    $('motionList').hidden = true;
    $('uxvBackdrop').onclick = closeSheet;
    document.addEventListener('keydown', keys);
  }

  // Escape closes the editor and the arrow keys change scene, unless a field or one of the page's own windows has the keyboard.
  function keys(e) {
    const video = document.body.classList.contains('uxv-sheet'), reel = document.querySelector('.uxv-reel.open');
    if (!video && !reel) return;
    if (['lightboxOverlay', 'previewOverlay'].some(id => visible(id))) return;
    if (e.key === 'Escape') { if (video) closeSheet(); if (reel) closeReel(reel); return; }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target || {}).tagName || '')) return;
    const bar = video ? $('uxvEditor') : reel, step = bar.querySelector(e.key === 'ArrowLeft' ? '[data-step="-1"]' : '[data-step="1"]');
    if (step && !step.disabled) { e.preventDefault(); step.click(); }
  }

  function bar(n) {
    const el = $('uxvSteps');
    const at = n === 4 ? 5 : n === 3 ? (sub === 'format' ? 4 : 3) : n;
    el.innerHTML = ['Photos', 'Order', 'Motion', 'Format & audio', 'Confirm'].map((t, i) =>
      `<button type="button" class="step-pill ${i + 1 === at ? 'active' : i + 1 < at ? 'done' : ''}" data-step="${i + 1}" ${i + 1 < at ? '' : 'disabled'} ${i + 1 === at ? 'aria-current="step"' : ''}>${i + 1}. ${t}</button>`).join('');
    el.querySelectorAll('button[data-step]').forEach(b => { b.onclick = () => go(Number(b.dataset.step)); });
    document.body.dataset.uxvStep = String(at);
  }
  function go(step) {
    if (step <= 2) return root.goToStep(step);
    if (step <= 4) { sub = step === 4 ? 'format' : 'motion'; return root.goToStep(3); }
    return goToConfirmStep();
  }

  // ── 1. Photos: a scene picker ─────────────────────────────────────────────
  function sceneItems() {
    return [
      ...galleryStagedFrames.map(f => ({ ...f, thumb: f.stagedUrl, kind: f.isHeroShot ? 'hero' : (f.isAiRecomposed || f.treatment === 'ai_recomposed') ? 'recomposed' : f.originalUrl ? 'pair' : 'single', source: f.sourceLabel || 'Enhanced' })),
      ...galleryExternalFrames.map(f => ({ ...f, thumb: f.imageUrl, kind: 'single', source: 'Professional photo' })),
      ...galleryInventoryFrames.map(f => ({ ...f, thumb: f.imageUrl, kind: 'single', source: f.sourceLabel || 'Camera Ready' })),
    ];
  }
  const KIND = {
    pair: 'Room Reveal and motion', single: 'Single-image motion', hero: 'Hero Shot: Ken Burns only', recomposed: 'No Room Reveal',
  };
  const frameFor = id => frames.find(f => f.galleryId === id);

  function renderPicker() {
    const items = sceneItems(), box = $('photoGallery');
    const groups = [['all', 'All', () => true], ['pair', 'Pairs', x => x.kind === 'pair'], ['single', 'Single photos', x => x.kind !== 'pair']];
    $('uxvFilters').innerHTML = items.length ? groups.map(([k, t, test]) => `<button type="button" class="uxv-chip" aria-pressed="${filter === k}" data-f="${k}">${t} (${items.filter(test).length})</button>`).join('') : '';
    $('uxvFilters').querySelectorAll('[data-f]').forEach(b => { b.onclick = () => { filter = b.dataset.f; renderPicker(); }; });
    const shown = items.filter(groups.find(g => g[0] === filter)[2]);
    if (!items.length) { box.innerHTML = '<div class="gallery-loading">No photos on this listing yet. Add your own below.</div>'; return summary(); }
    box.innerHTML = shown.map(x => {
      const picked = gallerySelectedIds.has(x.id), f = picked && frameFor(x.id);
      const pics = x.kind === 'pair'
        ? `<span class="uxv-pair"><span><img src="${esc(x.originalUrl)}" alt="" loading="lazy"><i>Original</i></span><span><img src="${esc(x.thumb)}" alt="" loading="lazy"><i>Enhanced</i></span></span>`
        : `<span class="uxv-one"><img src="${esc(x.thumb)}" alt="" loading="lazy"></span>`;
      return `<div class="uxv-scene ${picked ? 'selected' : ''} ${x.kind === 'pair' ? 'pair' : ''}">
        <button type="button" class="uxv-pick" aria-pressed="${picked}" data-pick="${esc(x.id)}" aria-label="${picked ? 'Remove' : 'Add'} ${esc(x.roomLabel)}">${pics}<span class="uxv-check" aria-hidden="true">&#10003;</span></button>
        <div class="uxv-meta"><b>${esc(x.roomLabel)}</b><span>${esc(KIND[x.kind])} &middot; ${esc(x.source)}</span></div>
        ${f ? `<button type="button" class="uxv-link" data-edit="${f.id}">Room and details</button>` : ''}
      </div>`;
    }).join('');
    box.querySelectorAll('[data-pick]').forEach(b => { b.onclick = () => toggleGalleryItem(b.dataset.pick); });
    box.querySelectorAll('[data-edit]').forEach(b => { b.onclick = () => openLightbox(Number(b.dataset.edit)); });
    summary();
  }

  function decorateUploads() {
    $('thumbGrid').querySelectorAll('.thumb-card').forEach(card => {
      const f = frames.find(x => x.id === Number(card.dataset.frameId));
      if (!f) return;
      card.insertAdjacentHTML('beforeend', `<button type="button" class="uxv-link">${f.room ? esc(displayRoomName(f)) + ' &middot; edit' : 'Set room'}</button>`);
      card.lastElementChild.onclick = () => openLightbox(f.id);
    });
  }

  // Scenes, source photos, shots and length are different counts, so each is named.
  function counts() {
    const reveals = frames.filter(f => f.useRevealEffect);
    const sources = frames.reduce((n, f) => n + (f.useRevealEffect ? 2 : 1), 0);
    const shots = frames.reduce((n, f) => n + (f.useRevealEffect ? 2 : 1) + (f.addContinuationMotion ? 1 : 0), 0);
    const seconds = Math.round(frames.reduce((t, f) => t + (f.durationSeconds || 6) + (f.addContinuationMotion ? 3 : 0), 0));
    return { scenes: frames.length, reveals: reveals.length, sources, shots, seconds };
  }
  const length = s => s < 60 ? `${s} sec` : `${Math.floor(s / 60)} min ${s % 60} sec`;
  function summaryText() {
    const c = counts();
    if (!c.scenes) return `0 of ${SCENE_LIMIT} scenes selected`;
    return `${c.scenes} of ${SCENE_LIMIT} scenes &middot; ${c.sources} source photo${c.sources === 1 ? '' : 's'} &middot; ${c.shots} shot${c.shots === 1 ? '' : 's'} &middot; about ${length(c.seconds)} before opening and end cards`;
  }
  function summary() { const el = $('uxvSummary'); if (el) el.innerHTML = summaryText(); }

  // ── The AI's proposal. Order and motion are applied separately ─────────────
  const signature = () => frames.map(f => [f.id, f.room, f.isExterior].join(':')).sort().join(',') + '|' + (window._narrationPreference !== false);
  async function proposal(button) {
    if (frames.some(f => !f.realUrl)) throw new Error('Still uploading one or more photos. Try again in a moment.');
    if (plan && planSig === signature()) return plan;
    const narration = window._narrationPreference !== false, exterior = frames.some(f => f.isExterior && f.isBeforeAfter);
    const sig = signature();
    const p = await requestAutoSelectPlan(narration, exterior, button, button.textContent);
    if (!Array.isArray(p) || !p.length) throw new Error('No suggestion came back.');
    plan = p; planSig = sig;
    return p;
  }
  async function ask(kind, button, apply, redraw) {
    if (busy) return;
    busy = kind;
    button.disabled = true;
    button.textContent = kind === 'order' ? 'Working out the order…' : 'Choosing motion…';
    let message = '';
    try { apply(await proposal(button)); }
    catch (e) { console.error('[uxv] suggestion failed:', e.message); message = 'The suggestion did not finish. Nothing was changed; you can try again.'; }
    busy = '';
    redraw(message);
  }

  function applyOrder(p) {
    before = frames.map(f => ({ f, group: f.roomGroupLabel, order: f.groupOrder }));
    const byId = new Map(frames.map(f => [String(f.id), f])), next = [];
    p.forEach(e => {
      const f = byId.get(String(e.frameId));
      if (!f || next.includes(f)) return;
      f.roomGroupLabel = e.roomGroup || null;
      f.groupOrder = e.groupOrder ?? 0;
      next.push(f);
    });
    frames = next.concat(frames.filter(f => !next.includes(f)));
    enforceBookendRuleClientSide();
    orderNote = 'proposed';
  }

  function applyMotion(p) {
    autoSelectPlan = new Map();
    p.forEach(raw => {
      const f = frames.find(x => String(x.id) === String(raw.frameId));
      if (!f) return;
      const entry = resolvePlanEntry(f, raw), group = f.roomGroupLabel, order = f.groupOrder;
      autoSelectPlan.set(f.id, entry);
      applyPlanEntryToFrame(f, entry);
      f.roomGroupLabel = group || f.roomGroupLabel; f.groupOrder = order ?? f.groupOrder;
    });
    enforceBookendRuleClientSide();
  }

  // ── 2. Order ──────────────────────────────────────────────────────────────
  const thumbOf = f => esc(f.dataUrl);
  const card = (f, i, extra, cls) => `<div class="uxv-card ${cls || ''}" data-id="${f.id}">
    <button type="button" class="uxv-open" data-open="${f.id}" aria-label="Scene ${i + 1}, ${esc(displayRoomName(f))}"><img src="${thumbOf(f)}" alt=""><span class="uxv-num">${i + 1}</span></button>
    <div class="uxv-meta"><b>${esc(displayRoomName(f))}</b><span>${esc(resolveMotionLabel(f))}</span></div>${extra || ''}</div>`;

  function move(id, to) {
    const from = frames.findIndex(f => f.id === id);
    if (from < 0 || to < 0 || to >= frames.length || from === to) return;
    frames.splice(to, 0, frames.splice(from, 1)[0]);
    enforceBookendRuleClientSide();
  }

  function renderOrder(message) {
    const tools = $('uxvOrderTools');
    tools.innerHTML = `<button type="button" class="btn btn-primary uxv-ai" id="uxvAutoOrder" ${frames.length < 2 ? 'disabled' : ''}>&#10024; AI Auto Order</button>`
      + (orderNote === 'proposed' ? '<span class="uxv-state">Suggested order shown. Drag to adjust.</span><button type="button" class="uxv-btn" id="uxvKeep">Accept order</button><button type="button" class="uxv-btn" id="uxvUndo">Restore my order</button>'
        : orderNote === 'accepted' ? '<span class="uxv-state">Order accepted.</span>' : '')
      + `<span class="uxv-summary">${summaryText()}</span>`
      + (message ? `<span class="uxv-error" role="alert">${esc(message)}</span>` : '');
    $('uxvAutoOrder').onclick = e => ask('order', e.currentTarget, applyOrder, m => { orderList(); renderOrder(m); });
    if ($('uxvKeep')) $('uxvKeep').onclick = () => { orderNote = 'accepted'; before = null; renderOrder(); };
    if ($('uxvUndo')) $('uxvUndo').onclick = () => {
      const now = new Set(frames), saved = before.filter(x => now.has(x.f));
      saved.forEach(x => { x.f.roomGroupLabel = x.group; x.f.groupOrder = x.order; });
      frames = saved.map(x => x.f).concat(frames.filter(f => !saved.some(x => x.f === f)));
      enforceBookendRuleClientSide(); orderNote = ''; before = null; renderOrder();
    };
    $('orderStepNotice').style.display = 'none';
    orderList();
  }

  function orderList() {
    const list = $('orderList');
    list.innerHTML = frames.map((f, i) => card(f, i, `<div class="uxv-move">
      <button type="button" class="uxv-btn" data-move="${f.id}" data-to="${i - 1}" ${i ? '' : 'disabled'} aria-label="Move ${esc(displayRoomName(f))} earlier">&#8592;</button>
      <button type="button" class="uxv-btn" data-move="${f.id}" data-to="${i + 1}" ${i < frames.length - 1 ? '' : 'disabled'} aria-label="Move ${esc(displayRoomName(f))} later">&#8594;</button></div>`)).join('');
    list.querySelectorAll('.uxv-card').forEach(el => {
      const id = Number(el.dataset.id);
      el.draggable = true;
      el.ondragstart = () => { draggedId = id; el.classList.add('dragging'); };
      el.ondragend = () => el.classList.remove('dragging');
      el.ondragover = e => e.preventDefault();
      el.ondrop = e => { e.preventDefault(); if (draggedId !== null && draggedId !== id) { move(draggedId, frames.findIndex(f => f.id === id)); draggedId = null; renderOrder(); } };
    });
    list.querySelectorAll('[data-move]').forEach(b => { b.onclick = () => { move(Number(b.dataset.move), Number(b.dataset.to)); renderOrder(); }; });
    list.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => openLightbox(Number(b.dataset.open)); });
  }

  // ── 3 and 4. Motion, then Format & audio (one panel, two views) ─────────────
  function renderMotion(message) {
    const step = $('stepMotion');
    step.dataset.view = sub;
    step.querySelector('.eyebrow').textContent = sub === 'format' ? 'Step 4' : 'Step 3';
    step.querySelector('.panel-title').textContent = sub === 'format' ? 'Format and audio' : 'Choose motion';
    step.querySelector('.panel-sub').textContent = sub === 'format' ? 'Choose the shapes to render, the music and the voice.' : 'Select a scene to preview it and set its movement.';
    const actions = step.querySelector('.action-row').children;
    actions[0].onclick = () => { if (sub === 'format') { sub = 'motion'; renderMotion(); bar(3); } else root.goToStep(2); };
    actions[1].textContent = sub === 'format' ? 'Review Cost' : 'Next: Format and audio';
    actions[1].onclick = () => {
      if (sub === 'format') return goToConfirmStep();
      sub = 'format'; renderMotion(); bar(3); root.scrollTo(0, 0);
    };
    renderFormatRow();
    renderAudioPickers();
    updateKlingCountBar();
    if (sub === 'format') { closeSheet(); return; }
    if (!frames.some(f => f.id === sel)) sel = frames.length ? frames[0].id : null;
    $('uxvMotionTools').innerHTML = `<button type="button" class="btn btn-primary uxv-ai" id="uxvAiMotion" ${frames.length ? '' : 'disabled'}>&#10024; AI motion picks</button>
      <span class="uxv-state">${autoSelectPlan ? 'AI picks applied. Change any scene below.' : 'Sets a movement for every scene. Your order stays as it is.'}</span>
      <span class="uxv-summary">${summaryText()}</span>${message ? `<span class="uxv-error" role="alert">${esc(message)}</span>` : ''}`;
    $('uxvAiMotion').onclick = e => ask('motion', e.currentTarget, applyMotion, m => renderMotion(m));
    motionCards();
    editor();
  }

  const eligibility = f => f.isHeroShot ? KIND.hero : f.beforeUrl && f.isBeforeAfter ? 'Pair: Room Reveal eligible' : f.beforeUrl ? 'Pair: using single photo' : 'Single photo';
  const isAiMove = f => f.motion === 'ltx' || f.motion === 'kling';
  const revealOf = f => !!(f.useRevealEffect && f.beforeUrl);
  // What a scene shows moving: the Room Reveal and its finishing move, a Ken Burns move, or nothing for AI movement (made at render time).
  const moveOf = f => revealOf(f) ? f.endMotion : isAiMove(f) ? null : effectiveKenBurnsPreset(f);
  const pictures = f => `<img class="uxv-after" src="${thumbOf(f)}" alt="">` + (revealOf(f) ? `<img class="uxv-orig" src="${esc(f.beforeUrl)}" alt=""><i>Original</i>` : '')
    + (!revealOf(f) && isAiMove(f) ? '<i>AI movement: shown after render</i>' : '');

  // Cards are kept and only the ones that changed are redrawn, so the other previews keep moving.
  function motionCards() {
    const grid = $('uxvGrid'), have = new Map([...grid.children].map(el => [el.dataset.id, el]));
    frames.forEach((f, i) => {
      const sig = [i, displayRoomName(f), resolveMotionLabel(f), eligibility(f), moveOf(f), revealOf(f), isAiMove(f), frameUsesAiMotion(f), thumbOf(f)].join('|');
      let el = have.get(String(f.id));
      if (!el || el.dataset.sig !== sig) {
        const box = document.createElement('div');
        box.innerHTML = `<div class="uxv-card" data-id="${f.id}">
          <button type="button" class="uxv-open" data-open="${f.id}" aria-label="Edit motion for scene ${i + 1}, ${esc(displayRoomName(f))}"><span class="uxv-live">${pictures(f)}</span><span class="uxv-num">${i + 1}</span></button>
          <div class="uxv-meta"><b>${esc(displayRoomName(f))}</b><span class="uxv-move-name">${esc(resolveMotionLabel(f))}</span><span>${esc(eligibility(f))}${frameUsesAiMotion(f) ? ' &middot; AI Motion' : ''}</span></div>
          <button type="button" class="uxv-btn uxv-edit" data-open="${f.id}">Edit Motion</button></div>`;
        const fresh = box.firstElementChild;
        fresh.dataset.sig = sig;
        if (el) { unwatch(el); el.replaceWith(fresh); }
        el = fresh;
        el.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => openEdit(Number(b.dataset.open)); });
        grid.appendChild(el);
        animate(el.querySelector('.uxv-live'), moveOf(f), revealOf(f));
      }
      have.delete(String(f.id));
      if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] || null);
      el.classList.toggle('current', f.id === sel);
    });
    have.forEach(el => { unwatch(el); el.remove(); });
  }

  function openEdit(id) {
    sel = id;
    document.body.classList.add('uxv-sheet');
    renderMotion();
    $('uxvEditor').focus();
  }

  function editor() {
    const box = $('uxvEditor'), i = frames.findIndex(f => f.id === sel), f = frames[i];
    if (!f || !document.body.classList.contains('uxv-sheet')) { box.innerHTML = ''; return; }
    let controls;
    try { controls = renderMotionFrameCard(f, i); }
    catch (e) { console.error('[uxv] editor:', e.message); controls = '<div class="uxv-error">This scene could not be displayed. The others are unaffected.</div>'; }
    const scroller = box.querySelector('.uxv-controls'), top = scroller ? scroller.scrollTop : 0;
    box.innerHTML = `<div class="uxv-editor-bar"><button type="button" class="uxv-btn" data-step="-1" id="uxvPrev" ${i ? '' : 'disabled'}>&#8592; Previous</button>
        <span>Scene ${i + 1} of ${frames.length}</span>
        <button type="button" class="uxv-btn" data-step="1" id="uxvNext" ${i < frames.length - 1 ? '' : 'disabled'}>Next &#8594;</button>
        <button type="button" class="uxv-btn uxv-close" id="uxvDone">Done</button></div>
      <div class="uxv-body"><div class="uxv-view"><div class="uxv-stage" id="uxvStage"></div><div class="uxv-preview-note" id="uxvPreviewNote"></div></div><div class="uxv-controls">${controls}</div></div>`;
    box.querySelector('.uxv-controls').scrollTop = top;
    $('uxvPrev').onclick = () => { sel = frames[i - 1].id; renderMotion(); $('uxvEditor').focus(); };
    $('uxvNext').onclick = () => { sel = frames[i + 1].id; renderMotion(); $('uxvEditor').focus(); };
    $('uxvDone').onclick = closeSheet;
    preview(f);
  }
  function closeSheet() {
    if (!document.body.classList.contains('uxv-sheet')) return;
    document.body.classList.remove('uxv-sheet');
    $('uxvEditor').innerHTML = '';
    const back = $('uxvGrid').querySelector(`.uxv-edit[data-open="${sel}"]`);
    if (back) back.focus({ preventScroll: true });
  }

  // A browser approximation of the chosen movement on the subscriber's own photo. Nothing is rendered or charged.
  const still = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // Previews off screen are paused, so a long storyboard stays light.
  const watcher = root.IntersectionObserver ? new IntersectionObserver(list => list.forEach(x => {
    x.target.getAnimations({ subtree: true }).forEach(a => x.isIntersecting ? a.play() : a.pause());
  }), { rootMargin: '120px' }) : null;
  const unwatch = el => { const live = el.querySelector('.uxv-live'); if (live && watcher) watcher.unobserve(live); };
  function animate(box, move, reveal) {
    const after = box.querySelector('.uxv-after');
    if (!move || !after || !after.animate || still()) return;
    const points = reelMotionWaypoints(move);
    after.animate(points.map(([s, x, y]) => ({ transform: `translate(${x}%,${y}%) scale(${s})`, easing: 'ease-in-out' })),
      { duration: Math.max(4000, points.length * 1600), iterations: Infinity, direction: 'alternate' });
    if (reveal) {
      const hold = { duration: 6000, iterations: Infinity };
      box.querySelector('.uxv-orig').animate([{ clipPath: 'inset(0 0 0 0)', offset: 0 }, { clipPath: 'inset(0 0 0 0)', offset: .25 }, { clipPath: 'inset(0 100% 0 0)', offset: .32 }, { clipPath: 'inset(0 100% 0 0)', offset: 1 }], hold);
      box.querySelector('i').animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: .25 }, { opacity: 0, offset: .32 }, { opacity: 0, offset: 1 }], hold);
    }
    if (watcher && box.classList.contains('uxv-live')) watcher.observe(box);
  }
  function preview(f) {
    const stage = $('uxvStage'), note = $('uxvPreviewNote');
    stage.innerHTML = pictures(f);
    stage.querySelector('.uxv-after').alt = displayRoomName(f);
    if (!moveOf(f)) { note.textContent = 'AI movement is created when the video renders. Use Preview beside the movement to see a sample clip.'; return; }
    note.textContent = 'Approximate preview in your browser. The rendered video may differ slightly.';
    animate(stage, moveOf(f), revealOf(f));
  }

  // ── Listing Reel: compact scene cards beside one scene editor ──────────────
  // The page's own rows (and everything wired to them) stay where they are; one row shows at a time as the editor.
  const reelSel = {};
  function reelScenes(boardId, kind) {
    const board = $(boardId);
    let split = board.parentNode.classList.contains('uxv-reel') ? board.parentNode : null;
    if (!split) {
      split = document.createElement('div');
      split.className = 'uxv-reel';
      board.before(split);
      split.innerHTML = '<div class="uxv-reel-cards"></div><div class="uxv-backdrop"></div>';
      split.appendChild(board);
      board.setAttribute('role', 'dialog'); board.setAttribute('aria-modal', 'true'); board.setAttribute('aria-label', kind === 'story' ? 'Scene editor' : 'Motion editor'); board.tabIndex = -1;
      split.querySelector('.uxv-backdrop').onclick = () => closeReel(split);
      board.addEventListener('input', () => reelCards(boardId, kind));
      board.addEventListener('change', () => reelCards(boardId, kind));
    }
    reelCards(boardId, kind);
  }
  function reelCards(boardId, kind) {
    const board = $(boardId), split = board.parentNode, cards = split.querySelector('.uxv-reel-cards');
    const rows = [...board.querySelectorAll('.rp-slot')], slots = (reelPlan && reelPlan.slots) || [];
    if (!rows.length || rows.length !== slots.length) return;
    let at = slots.findIndex(s => s.photoId === reelSel[kind]);
    if (at < 0) at = 0;
    reelSel[kind] = slots[at].photoId;
    const all = reelAllPhotos();
    const label = s => kind === 'story' ? (s.captionKey ? (s.caption || 'No caption') : 'Text from your details')
      : ((reelPlan.photoReveal[s.photoId] || 'none') !== 'none' ? 'Room Reveal' : (KEN_BURNS_PRESETS[reelPlan.photoMotion[s.photoId]] || KEN_BURNS_PRESETS.auto).label);
    const motionOf = slot => {
      const p = all.find(x => x.id === slot.photoId) || {};
      const reveal = (reelPlan.photoReveal[slot.photoId] || 'none') !== 'none' && !!p.beforeUrl;
      const chosen = reelPlan.photoMotion[slot.photoId] || 'auto';
      return { p, reveal, move: chosen === 'auto' ? 'push_in' : chosen };
    };
    const have = [...cards.children];
    slots.forEach((s, i) => {
      const m = motionOf(s), pair = !!m.p.beforeUrl;
      const sig = [s.photoId, i, s.role, label(s), m.move, m.reveal, pair, m.p.url].join('|');
      let el = have[i];
      if (!el || el.dataset.sig !== sig) {
        const box = document.createElement('div');
        box.innerHTML = `<div class="uxv-rcard"><button type="button" class="uxv-open" data-i="${i}" aria-label="Edit scene ${i + 1}, ${esc(s.role)}"><span class="uxv-live"><img class="uxv-after" src="${esc(m.p.url || '')}" alt="">${m.reveal ? `<img class="uxv-orig" src="${esc(m.p.beforeUrl)}" alt=""><i>Original</i>` : ''}</span><span class="uxv-num">${i + 1}</span></button>
          <div class="uxv-meta"><b>${esc(s.role)}</b><span class="uxv-move-name">${esc(label(s))}</span><span>${pair ? 'Pair: Room Reveal eligible' : 'Single photo'}</span></div>
          <button type="button" class="uxv-btn uxv-edit" data-i="${i}">${kind === 'story' ? 'Edit Scene' : 'Edit Motion'}</button></div>`;
        const fresh = box.firstElementChild;
        fresh.dataset.sig = sig;
        if (el) { unwatch(el); el.replaceWith(fresh); } else cards.appendChild(fresh);
        el = fresh;
        el.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => { reelSel[kind] = slots[i].photoId; split.classList.add('open'); reelCards(boardId, kind); board.focus(); }; });
        animate(el.querySelector('.uxv-live'), m.move, m.reveal);
      }
      el.classList.toggle('current', i === at);
    });
    have.slice(slots.length).forEach(el => { unwatch(el); el.remove(); });
    rows.forEach((r, i) => r.classList.toggle('uxv-current', i === at));
    let head = board.querySelector('.uxv-reel-head');
    if (!head) { head = document.createElement('div'); head.className = 'uxv-editor-bar uxv-reel-head'; board.prepend(head); }
    const go = i => { reelSel[kind] = slots[i].photoId; reelCards(boardId, kind); board.focus(); };
    head.innerHTML = `<button type="button" class="uxv-btn" data-step="-1" data-go="${at - 1}" ${at ? '' : 'disabled'}>&#8592; Previous</button><span>Scene ${at + 1} of ${slots.length}</span><button type="button" class="uxv-btn" data-step="1" data-go="${at + 1}" ${at < slots.length - 1 ? '' : 'disabled'}>Next &#8594;</button><button type="button" class="uxv-btn uxv-close">Done</button>`;
    head.querySelectorAll('[data-go]').forEach(b => { b.onclick = () => go(Number(b.dataset.go)); });
    head.querySelector('.uxv-close').onclick = () => closeReel(split);
    reelStage(board, head, all, slots[at], kind);
  }
  function closeReel(split) {
    split.classList.remove('open');
    const back = split.querySelector('.uxv-rcard.current .uxv-edit');
    if (back) back.focus({ preventScroll: true });
  }
  // The selected scene's photo in the 9:16 frame, moving as chosen. An approximation; nothing renders.
  function reelStage(board, head, all, slot, kind) {
    const p = all.find(x => x.id === slot.photoId) || {};
    const reveal = (reelPlan.photoReveal[slot.photoId] || 'none') !== 'none' && !!p.beforeUrl;
    const chosen = reelPlan.photoMotion[slot.photoId] || 'auto', move = chosen === 'auto' ? 'push_in' : chosen;
    const sig = [slot.photoId, move, reveal, kind].join('|');
    let stage = board.querySelector('.uxv-reel-stage');
    if (stage && stage.dataset.sig === sig) return;
    if (stage) stage.remove();
    stage = document.createElement('div');
    stage.className = 'uxv-stage uxv-reel-stage';
    stage.dataset.sig = sig;
    stage.innerHTML = `<img src="${esc(p.url || '')}" alt="">` + (reveal ? `<img class="uxv-orig" src="${esc(p.beforeUrl)}" alt="Original"><span>Original</span>` : '');
    head.after(stage);
    const img = stage.querySelector('img');
    if (!img.animate || (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    const points = reelMotionWaypoints(move);
    img.animate(points.map(([s, x, y]) => ({ transform: `translate(${x}%,${y}%) scale(${s})`, easing: 'ease-in-out' })), { duration: Math.max(4000, points.length * 1600), iterations: Infinity, direction: 'alternate' });
    if (reveal) {
      const hold = { duration: 6000, iterations: Infinity };
      stage.querySelector('.uxv-orig').animate([{ clipPath: 'inset(0 0 0 0)', offset: 0 }, { clipPath: 'inset(0 0 0 0)', offset: .25 }, { clipPath: 'inset(0 100% 0 0)', offset: .32 }, { clipPath: 'inset(0 100% 0 0)', offset: 1 }], hold);
      stage.querySelector('span').animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: .25 }, { opacity: 0, offset: .32 }, { opacity: 0, offset: 1 }], hold);
    }
  }

  root.sspVideo = { start, enable, counts, _state: () => ({ on, sel, sub, orderNote }) };
})(window);

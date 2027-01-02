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
  let orderReadFor = '';   // the photos AI Auto Order has read; Next stays off until it matches
  const photoIds = () => frames.map(f => f.id).sort().join(',');
  // How each pair is used: 'pair' (Room Reveal, the default), 'original' or 'enhanced'. Listing Video and Listing Reel keep their own choices.
  const pairUse = new Map(), reelUse = new Map();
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
    ['renderGallery', 'renderUpload', 'renderOrderStep', 'renderMotionStep', 'goToStep', 'runAutoSelectAndAdvance', 'closeLightbox', 'updateAudioSelection', 'renderConfirmStep', 'renderReelPlan', 'renderReelMotion', 'reelAllPhotos'].forEach(n => { base[n] = root[n]; });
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
    // Narration is asked once, on Format & audio (ssp-writer.js); the Yes/No toggle on Photos is gone.
    root.updateAudioSelection = () => {
      const voice = $('narrationSelect') && $('narrationSelect').value;
      window._narrationPreference = !!voice;
      base.updateAudioSelection();
      if (root.uxvWriter) root.uxvWriter.sync();
    };
    root.renderConfirmStep = async () => { await base.renderConfirmStep(); costReview(); };
    root.renderReelPhotos = renderReelPicker;
    root.reelAllPhotos = () => base.reelAllPhotos().map(p => {
      const x = galleryStagedFrames.find(f => f.id === p.id);
      if (!x || !isPair(x)) return p;
      const use = reelUse.get(p.id) || 'pair';
      return use === 'original' ? { ...p, url: x.originalUrl, beforeUrl: '' } : use === 'enhanced' ? { ...p, beforeUrl: '' } : p;
    });
    root.sspReelUse = id => (reelUse.get(id) === 'original' ? 'original' : undefined);
    root.renderReelPlan = () => { base.renderReelPlan(); reelScenes('reelPlanBoard', 'story'); };
    root.renderReelMotion = () => { base.renderReelMotion(); reelScenes('reelMotionBoard', 'motion'); };
    frame();
    const n = visible('stepOrder') ? 2 : visible('stepMotion') ? 3 : visible('stepConfirm') ? 4 : 1;
    if (!visible('resultPanel') && !visible('stepReelIntake') && !visible('stepReelPhotos')) root.goToStep(n);
    else bar(n);
    if (root.sspDraft) root.sspDraft.start();
  }
  // What this file remembers about the video being built, for ssp-draft.js.
  const snapshot = () => ({ step: Number(document.body.dataset.uxvStep) || 1, orderReadFor, orderNote, pairUse: [...pairUse] });
  function restore(s, show) {
    orderReadFor = s.orderReadFor || ''; orderNote = s.orderNote || '';
    pairUse.clear(); (s.pairUse || []).forEach(([id, use]) => pairUse.set(id, use));
    root.renderUpload(); renderPicker();
    if (!show) return;
    const step = Math.min(s.step || 1, 4);                    // a quote is asked for again, never restored
    sub = step === 4 ? 'format' : 'motion';
    root.goToStep(step >= 3 ? 3 : step);
    bar(step >= 3 ? 3 : step);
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
    note.textContent = 'Each card is one scene. For a card marked Pair available, open it to choose Room Reveal, the Original or the Enhanced photo.';
    $('stepOrder').querySelector('.panel-title').textContent = 'Order the scenes';
    $('stepOrder').querySelector('.panel-sub').textContent = 'Press AI Auto Order for a suggested sequence, or drag the cards. Motion is chosen on the next step.';
    $('orderStepNotice').insertAdjacentHTML('beforebegin', '<div class="uxv-toolbar" id="uxvOrderTools"></div>');
    // Order footer reads Back, AI Auto Order, Next.
    $('stepOrder').querySelector('.action-row').lastElementChild.id = 'uxvOrderNext';
    $('uxvOrderNext').insertAdjacentHTML('beforebegin', '<button type="button" class="btn btn-primary" id="uxvAutoOrder">&#10024; AI Auto Order</button>');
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
    if ($('uxvPairBox')) { if (e.key === 'Escape') closePairBox(); return; }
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

  // ── 1. Photos: a scene picker, shared by Listing Video and Listing Reel ────
  const isRecomposed = f => !!(f.isAiRecomposed || f.treatment === 'ai_recomposed');
  const isPair = f => !!f.originalUrl && !f.isHeroShot && !isRecomposed(f);
  function sceneItems() {
    const inventory = galleryInventoryFrames;
    // A Smart Corrected photo stands in for its original, which stays private.
    const replaced = new Set(inventory.filter(f => f.corrected).map(f => f.parentAssetId));
    return [
      ...galleryStagedFrames.map(f => ({ ...f, thumb: f.stagedUrl, kind: f.isHeroShot ? 'hero' : isRecomposed(f) ? 'recomposed' : f.originalUrl ? 'pair' : 'single', source: f.sourceLabel || 'Enhanced' })),
      ...galleryExternalFrames.map(f => ({ ...f, thumb: f.imageUrl, kind: 'original', source: 'Professional photo' })),
      ...inventory.filter(f => !replaced.has(f.assetId)).map(f => ({ ...f, thumb: f.thumbUrl || f.imageUrl, kind: f.corrected ? 'smart' : 'original', source: f.corrected ? 'Smart Corrected' : f.sourceLabel || 'Camera Ready' })),
    ];
  }
  const KIND = {
    pair: 'Pair available', original: 'Original', smart: 'Smart Corrected', single: 'Enhanced', hero: 'Hero Shot: Ken Burns only', recomposed: 'No Room Reveal',
  };
  const USE = { pair: 'Room Reveal', original: 'Original only', enhanced: 'Enhanced only' };
  const frameFor = id => frames.find(f => f.galleryId === id);
  const sameRoom = v => String(v || '').replace(/_/g, ' ').replace(/\s*\(exterior\)$/i, '').trim().toLowerCase();

  // Each Hero Shot goes right after the photo it was made from. Without a recorded source, the room name is used only when one photo has it.
  function heroAnchor(hero, others) {
    const only = list => (list.length === 1 ? list[0] : null);
    const src = hero.sourceAssetId;
    return others.find(x => x.source && x.stagedUrl && x.stagedUrl === hero.originalUrl)
      || (src && (others.find(x => x.stagedUrl && x.sourceAssetId === src) || others.find(x => x.assetId === src || x.parentAssetId === src)))
      || (!src && only(others.filter(x => sameRoom(hero.parentRoomLabel) && [x.roomType, x.roomLabel].some(v => sameRoom(v) === sameRoom(hero.parentRoomLabel)))))
      || null;
  }
  function allItems(items, isPicked) {
    const rank = { pair: 0, original: 1, smart: 2, single: 3, recomposed: 3 };
    // A photo that is a pair's "before" is shown inside that pair, unless it was picked on its own.
    const inPair = new Set(items.filter(x => x.kind === 'pair' && x.sourceAssetId).map(x => x.sourceAssetId));
    const main = items.filter(x => x.kind !== 'hero' && !(x.assetId && inPair.has(x.assetId) && !isPicked(x.id))).sort((a, b) => rank[a.kind] - rank[b.kind]);
    const after = new Map(), loose = [];
    items.filter(x => x.kind === 'hero').forEach(h => {
      let at = heroAnchor(h, main);
      // its source is hidden inside a pair
      if (!at && h.sourceAssetId) at = main.find(x => x.kind === 'pair' && x.sourceAssetId === h.sourceAssetId);
      if (at) after.set(at.id, [...(after.get(at.id) || []), h]); else loose.push(h);
    });
    return main.flatMap(x => [x, ...(after.get(x.id) || [])]).concat(loose);
  }
  function viewsOf(items, isPicked) {
    const uploads = items.filter(x => x.kind === 'original');
    // a pair's Original that is not already one of the uploads (and was not Smart Corrected) is offered here too
    const held = new Set(galleryInventoryFrames.map(f => f.assetId));
    const vacants = items.filter(x => x.kind === 'pair' && !(x.sourceAssetId && held.has(x.sourceAssetId))).map(x => ({ ...x, asOriginal: true }));
    return [['all', 'All', allItems(items, isPicked)], ['pair', 'Pairs', items.filter(x => x.kind === 'pair')],
      ['original', 'Original', uploads.concat(vacants)], ['smart', 'Smart Correct', items.filter(x => x.kind === 'smart')]];
  }

  // view: { box, bar, uses, isPicked(id), toggle(id), choose(item, use), extra(item), wire(box), redraw() }
  function drawPicker(view) {
    const items = sceneItems(), views = viewsOf(items, view.isPicked);
    view.bar.innerHTML = items.length ? views.map(([k, t, list]) => `<button type="button" class="uxv-chip" aria-pressed="${filter === k}" data-f="${k}">${t} (${list.length})</button>`).join('') : '';
    view.bar.querySelectorAll('[data-f]').forEach(b => { b.onclick = () => { filter = b.dataset.f; view.redraw(); }; });
    const shown = (views.find(v => v[0] === filter) || views[0])[2];
    if (!items.length) { view.box.innerHTML = '<div class="gallery-loading">No photos on this listing yet. Add your own below.</div>'; return; }
    if (!shown.length) { view.box.innerHTML = '<div class="gallery-loading">Nothing in this view yet.</div>'; return; }
    view.box.innerHTML = shown.map(x => {
      const chosen = view.isPicked(x.id), use = view.uses.get(x.id) || 'pair';
      const picked = chosen && (!x.asOriginal || use === 'original');
      const pair = x.kind === 'pair' && !x.asOriginal;
      const img = x.asOriginal || (pair && chosen && use === 'original') ? x.originalUrl : x.thumb;
      const tag = x.asOriginal ? '' : pair ? `<span class="uxv-badge">${chosen ? USE[use] : KIND.pair}</span>` : x.kind === 'hero' || x.kind === 'smart' ? `<span class="uxv-badge">${x.kind === 'hero' ? 'Hero Shot' : KIND.smart}</span>` : '';
      const note = x.asOriginal ? 'Original &middot; from a pair' : `${esc(pair ? 'Room Reveal, Original or Enhanced' : KIND[x.kind])}${x.kind === 'original' || x.kind === 'single' ? ` &middot; ${esc(x.source)}` : ''}`;
      const hl = window.sspHero;   // card text only; roomLabel itself is what the video receives, unchanged
      const shownName = !hl ? x.roomLabel : x.heroAsset ? hl.title(x.heroAsset, x.roomLabel) : hl.compactRoom(x.roomLabel);
      return `<div class="uxv-scene ${picked ? 'selected' : ''}">
        <button type="button" class="uxv-pick" aria-pressed="${picked}" ${pair ? `data-open-pair="${esc(x.id)}"` : x.asOriginal ? `data-original="${esc(x.id)}"` : `data-pick="${esc(x.id)}"`} aria-label="${pair ? 'Choose how to use' : picked ? 'Remove' : 'Add'} ${esc(shownName)}"><span class="uxv-one"><img src="${esc(img)}" alt="" loading="lazy"></span>${tag}<span class="uxv-check" aria-hidden="true">&#10003;</span></button>
        <div class="uxv-meta"><b>${esc(shownName)}</b><span>${note}${hl ? hl.badgeHtml(x.heroAsset) : ''}</span></div>
        ${view.extra(x)}
      </div>`;
    }).join('');
    view.box.querySelectorAll('[data-pick]').forEach(b => { b.onclick = () => view.toggle(b.dataset.pick); });
    view.box.querySelectorAll('[data-open-pair]').forEach(b => { b.onclick = () => pairBox(view, items.find(x => x.id === b.dataset.openPair)); });
    view.box.querySelectorAll('[data-original]').forEach(b => {
      b.onclick = () => {
        const x = items.find(i => i.id === b.dataset.original);
        if (view.isPicked(x.id) && view.uses.get(x.id) === 'original') view.toggle(x.id); else view.choose(x, 'original');
      };
    });
    view.wire(view.box);
  }

  // The pair's lightbox: choose Pair, Original or Enhanced.
  function pairBox(view, item) {
    closePairBox();
    const chosen = view.isPicked(item.id), use = view.uses.get(item.id) || 'pair';
    const el = document.createElement('div');
    el.id = 'uxvPairBox';
    el.className = 'uxv-pairbox';
    el.innerHTML = `<div class="uxv-backdrop"></div><div class="uxv-sheetbox" role="dialog" aria-modal="true" aria-label="Choose how to use ${esc(item.roomLabel)}" tabindex="-1">
      <div class="uxv-editor-bar"><span>${esc(item.roomLabel)}</span><button type="button" class="uxv-btn uxv-close" data-close>Close</button></div>
      <div class="uxv-both"><figure><img src="${esc(item.originalUrl)}" alt="Original"><figcaption>Original</figcaption></figure><figure><img src="${esc(item.thumb)}" alt="Enhanced"><figcaption>Enhanced</figcaption></figure></div>
      <div class="uxv-choices">${[['pair', 'Pair', 'Room Reveal: Original, then Enhanced'], ['original', 'Original only', 'One photo, camera movement'], ['enhanced', 'Enhanced only', 'One photo, camera movement']]
        .map(([k, t, d]) => `<button type="button" class="uxv-choice" data-use="${k}" aria-pressed="${chosen && use === k}"><b>${t}</b><span>${d}</span></button>`).join('')}
        ${chosen ? '<button type="button" class="uxv-btn" data-remove>Remove this scene</button>' : ''}</div></div>`;
    document.body.appendChild(el);
    el.querySelector('.uxv-backdrop').onclick = el.querySelector('[data-close]').onclick = closePairBox;
    el.querySelectorAll('[data-use]').forEach(b => { b.onclick = () => { closePairBox(); view.choose(item, b.dataset.use); }; });
    if (chosen) el.querySelector('[data-remove]').onclick = () => { closePairBox(); view.toggle(item.id); };
    el.querySelector('.uxv-sheetbox').focus();
  }
  function closePairBox() { const el = $('uxvPairBox'); if (el) el.remove(); }

  // ── Listing Video: what the choice means for the scene ──
  function applyUse(f, x, use) {
    f.pairUse = use;
    f.dataUrl = f.realUrl = use === 'original' ? x.originalUrl : x.stagedUrl;
    f.isBeforeAfter = use === 'pair';
    f.beforeUrl = use === 'pair' ? x.originalUrl : null;
    f.nativeVerticalReady = use === 'original' ? true : !!x.nativeVerticalReady;
    if (use === 'pair') revealOn(f);
    else { f.useRevealEffect = false; if (f.motion === 'kling') { f.motion = 'kenburns'; f.preset = null; } }
  }
  function revealOn(f) {
    f.useRevealEffect = true;
    f.motion = 'kenburns';
    f.preset = null;
    f.revealPreset = f.revealPreset || root.nextRevealPreset(f);
    f.endMotion = defaultEndMotionForEngine(f.revealPreset, 'kenburns');
  }
  const videoView = () => ({
    box: $('photoGallery'), bar: $('uxvFilters'), uses: pairUse, redraw: renderPicker,
    isPicked: id => gallerySelectedIds.has(id),
    toggle: id => { toggleGalleryItem(id); const f = frameFor(id), x = galleryStagedFrames.find(i => i.id === id); if (f && x && isPair(x)) { applyUse(f, x, 'pair'); pairUse.set(id, 'pair'); root.renderUpload(); renderPicker(); } else if (!f) pairUse.delete(id); },
    choose: (x, use) => {
      if (!gallerySelectedIds.has(x.id)) toggleGalleryItem(x.id);
      const f = frameFor(x.id);
      if (!f) return;
      pairUse.set(x.id, use); applyUse(f, x, use); root.renderUpload(); renderPicker();
    },
    extra: x => { const f = gallerySelectedIds.has(x.id) && !x.asOriginal && frameFor(x.id); return f ? `<button type="button" class="uxv-link" data-edit="${f.id}">Room and details</button>` : ''; },
    wire: box => box.querySelectorAll('[data-edit]').forEach(b => { b.onclick = () => openLightbox(Number(b.dataset.edit)); }),
  });
  function renderPicker() { drawPicker(videoView()); summary(); }

  // ── Listing Reel: the same views and lightbox over the Reel's own selection ──
  function reelChanged() {
    reelPlan = null;
    $('reelPlanBox').classList.add('hidden');
    $('reelNextBtn').classList.add('hidden');
    const b = $('reelPlanBtn'); b.textContent = 'Build storyboard'; b.classList.add('btn-primary'); b.classList.remove('btn-ghost');
  }
  function renderReelPicker() {
    const grid = $('reelPhotoGrid');
    if (!$('uxvReelFilters')) grid.insertAdjacentHTML('beforebegin', '<div class="uxv-toolbar" id="uxvReelFilters"></div>');
    grid.classList.add('uxv-reel-pick');
    drawPicker({
      box: grid, bar: $('uxvReelFilters'), uses: reelUse, redraw: renderReelPicker,
      isPicked: id => reelPicked.includes(id),
      toggle: id => { if (!reelPicked.includes(id)) reelUse.delete(id); toggleReelPhoto(id); },
      choose: (x, use) => {
        reelUse.set(x.id, use);
        if (!reelPicked.includes(x.id)) return toggleReelPhoto(x.id);
        reelChanged(); renderReelPicker();
      },
      extra: x => {
        const k = x.asOriginal ? -1 : reelPicked.indexOf(x.id);
        return (k >= 0 ? `<span class="uxv-order">Photo ${k + 1}</span>` : '')
          + (galleryExternalFrames.some(f => f.id === x.id) ? `<button type="button" class="uxv-link" data-remove="${esc(x.id)}">Remove from listing</button>` : '');
      },
      wire: box => box.querySelectorAll('[data-remove]').forEach(b => { b.onclick = ev => removeProPhoto(b.dataset.remove, ev); }),
    });
    const r = reelRange(), n = reelPicked.length, ok = n >= r.min && n <= r.max, cnt = $('reelPhotoCount');
    cnt.className = 'rp-count' + (ok ? ' ok' : '');
    cnt.textContent = n + ' selected \u00b7 need ' + root.ReelIntake.photoRangeText(r) + (n > r.max ? ' (too many)' : n < r.min ? ' (pick ' + (r.min - n) + ' more)' : ' \u2713');
    $('reelPlanBtn').disabled = !ok;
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
  const signature = () => frames.map(f => [f.id, f.room, f.isExterior, f.pairUse || ''].join(':')).sort().join(',') + '|' + (window._narrationPreference !== false);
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
    const wait = Object.assign(document.createElement('div'), { className: 'uxv-wait', textContent: 'We are arranging your photos and planning motions. This can take 1–2 minutes.' });
    wait.setAttribute('role', 'status');
    wait.insertAdjacentHTML('afterbegin', '<span class="uxv-spin" aria-hidden="true"></span>');
    document.body.appendChild(wait);
    let message = '';
    try { apply(await proposal(button)); }
    catch (e) { console.error('[uxv] suggestion failed:', e.message); message = 'The suggestion did not finish. Nothing was changed; you can try again.'; }
    busy = '';
    wait.remove();
    redraw(message);
  }

  function applyOrder(p) {
    before = frames.map(f => ({ f, group: f.roomGroupLabel, order: f.groupOrder, tour: f.openPlanTour }));
    const byId = new Map(frames.map(f => [String(f.id), f])), next = [];
    p.forEach(e => {
      const f = byId.get(String(e.frameId));
      if (!f || next.includes(f)) return;
      f.roomGroupLabel = e.roomGroup || null;
      f.groupOrder = e.groupOrder ?? 0;
      f.openPlanTour = !!e.openPlanTour;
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
      if (f.pairUse === 'pair' && !f.useRevealEffect) revealOn(f);   // chosen as a Room Reveal before the AI ran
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
    const auto = $('uxvAutoOrder'), next = $('uxvOrderNext');
    const ready = frames.length < 2 || orderReadFor === photoIds();
    auto.disabled = frames.length < 2 || !!busy;
    auto.innerHTML = busy === 'order' ? 'Working out the order…' : '&#10024; AI Auto Order';
    next.disabled = !ready || !!busy;
    next.className = `btn ${ready && !busy ? 'btn-primary' : 'btn-ghost'}`;
    tools.innerHTML = (orderNote === 'proposed' ? '<span class="uxv-state">Suggested order shown. Drag to adjust.</span><button type="button" class="uxv-btn" id="uxvKeep">Accept order</button><button type="button" class="uxv-btn" id="uxvUndo">Restore my order</button>'
        : orderNote === 'accepted' ? '<span class="uxv-state">Order accepted.</span>' : '')
      + `<span class="uxv-summary">${summaryText()}</span>`
      + (message ? `<span class="uxv-error" role="alert">${esc(message)}</span>` : '');
    auto.onclick = () => {
      const run = ask('order', auto, applyOrder, m => { orderReadFor = photoIds(); orderList(); renderOrder(m); });   // a failed read still lets the subscriber go on
      next.disabled = true; next.className = 'btn btn-ghost';
      return run;
    };
    if ($('uxvKeep')) $('uxvKeep').onclick = () => { orderNote = 'accepted'; before = null; renderOrder(); };
    if ($('uxvUndo')) $('uxvUndo').onclick = () => {
      const now = new Set(frames), saved = before.filter(x => now.has(x.f));
      saved.forEach(x => { x.f.roomGroupLabel = x.group; x.f.groupOrder = x.order; x.f.openPlanTour = x.tour; });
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
    step.querySelector('.panel-sub').textContent = sub === 'format' ? 'Tell us about the home, choose narration and music, then the shapes to render.' : 'Select a scene to preview it and set its movement.';
    const actions = step.querySelector('.action-row').children;
    actions[0].onclick = () => { if (sub === 'format') { sub = 'motion'; renderMotion(); bar(3); } else root.goToStep(2); };
    actions[1].textContent = sub === 'format' ? 'Review Cost' : 'Next: Format and audio';
    actions[1].onclick = () => {
      if (sub === 'format') return goToConfirmStep();
      sub = 'format'; renderMotion(); bar(3);
      if (step.dataset.writer) step.scrollIntoView({ block: 'start' }); else root.scrollTo(0, 0);
    };
    renderFormatRow();
    renderAudioPickers();
    updateKlingCountBar();
    if (root.uxvWriter) root.uxvWriter.sync();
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
  const revealKind = f => revealOf(f) && (f.revealPreset || 'classic_reveal');
  // What a scene shows moving: the Room Reveal and its finishing move, a Ken Burns move, or nothing for AI movement (made at render time).
  const moveOf = f => revealOf(f) ? f.endMotion : isAiMove(f) ? null : effectiveKenBurnsPreset(f);
  const pictures = f => `<img class="uxv-after" src="${thumbOf(f)}" alt="">` + (revealOf(f) ? `<img class="uxv-orig" src="${esc(f.beforeUrl)}" alt=""><i>Original</i>` : '')
    + (!revealOf(f) && isAiMove(f) ? '<i>AI movement: shown after render</i>' : '');

  // Cards are kept and only the ones that changed are redrawn, so the other previews keep moving.
  function motionCards() {
    const grid = $('uxvGrid'), have = new Map([...grid.children].map(el => [el.dataset.id, el]));
    frames.forEach((f, i) => {
      const sig = [i, displayRoomName(f), resolveMotionLabel(f), eligibility(f), moveOf(f), revealKind(f), isAiMove(f), frameUsesAiMotion(f), thumbOf(f)].join('|');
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
        animate(el.querySelector('.uxv-live'), moveOf(f), revealKind(f));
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
      if (typeof reveal === 'string' && root.isDemoViewer && root.isDemoViewer()) root.animateReveal(box.querySelector('.uxv-orig'), box.querySelector('i'), reveal);
      else {
        box.querySelector('.uxv-orig').animate([{ clipPath: 'inset(0 0 0 0)', offset: 0 }, { clipPath: 'inset(0 0 0 0)', offset: .25 }, { clipPath: 'inset(0 100% 0 0)', offset: .32 }, { clipPath: 'inset(0 100% 0 0)', offset: 1 }], hold);
        box.querySelector('i').animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: .25 }, { opacity: 0, offset: .32 }, { opacity: 0, offset: 1 }], hold);
      }
    }
    if (watcher && box.classList.contains('uxv-live')) watcher.observe(box);
  }
  // Demo: every preview in the edit window plays once in the main picture, then the scene's photo comes back.
  let run = 0;
  const demo = () => !!(root.isDemoViewer && root.isDemoViewer());
  function rest(f) {
    const stage = $('uxvStage');
    stage.innerHTML = `<img class="uxv-after" src="${thumbOf(f)}" alt="">`;
    stage.querySelector('img').alt = displayRoomName(f);
    $('uxvPreviewNote').textContent = 'Press Preview to watch it again.';
  }
  function playClip(f, src, ai, mine) {
    const stage = $('uxvStage');
    stage.innerHTML = `<video src="${esc(src)}" autoplay muted playsinline disablepictureinpicture></video><i>Sample clip, not your photo</i>`;
    $('uxvPreviewNote').textContent = ai ? 'A sample of this AI movement. Yours is created from your photo when the video renders.' : 'A sample of this Scene Style. The rendered video uses your photo.';
    const video = stage.querySelector('video'), current = () => mine === run && video.isConnected;
    video.addEventListener('ended', () => { if (current()) rest(f); });
    video.addEventListener('error', () => { if (!current()) return; rest(f); $('uxvPreviewNote').textContent = 'The sample clip is not available right now.'; });
  }
  // The browser animations repeat on the cards; in the edit window they run through once.
  function once(box, done) {
    const list = box.getAnimations({ subtree: true });
    if (!list.length) return;
    list.forEach(a => { a.effect.updateTiming({ iterations: 1, fill: 'forwards' }); if (a.effect.getTiming().direction === 'alternate') a.effect.updateTiming({ direction: 'normal' }); });
    Promise.all(list.map(a => a.finished)).then(done, () => {});
  }
  function preview(f) {
    const stage = $('uxvStage'), note = $('uxvPreviewNote'), mine = ++run;
    const current = () => mine === run && stage.isConnected;
    const clip = demo() && root.scenePreviewClip ? root.scenePreviewClip(f) : null;
    if (clip && clip.url && !(clip.ai && revealOf(f))) { playClip(f, clip.url, clip.ai, mine); return; }
    stage.innerHTML = pictures(f);
    stage.querySelector('.uxv-after').alt = displayRoomName(f);
    if (clip && clip.url) {
      // A pair with AI Motion: the chosen reveal on their photo first, then the sample of the movement.
      note.textContent = 'Your Room Reveal, followed by a sample of the AI movement.';
      if (still()) { playClip(f, clip.url, true, mine); return; }
      root.animateReveal(stage.querySelector('.uxv-orig'), stage.querySelector('i'), revealKind(f));
      once(stage, () => {});
      setTimeout(() => { if (current()) playClip(f, clip.url, true, mine); }, 2600);
      return;
    }
    if (!moveOf(f)) { note.textContent = 'AI movement is created when the video renders. Tap a movement to watch its sample clip.'; return; }
    note.textContent = 'Approximate preview in your browser. The rendered video may differ slightly.';
    animate(stage, moveOf(f), revealKind(f));
    if (demo() && !still()) once(stage, () => { if (current()) rest(f); });
  }
  // The page's own Preview buttons land here while the edit window is open, so nothing opens in a popup.
  root.uxvReplay = () => {
    const f = document.body.classList.contains('uxv-sheet') && $('uxvStage') && demo() && frames.find(x => x.id === sel);
    if (f) preview(f);
    return !!f;
  };

  // ── 5. Review cost & confirm. The page's own quote, charges and buttons; this adds the scene order, lengths and the way back. ──
  function toScript(view, group) { root.uxvWriter.open(view, group); sub = 'format'; root.goToStep(3); bar(4); $('stepMotion').scrollIntoView({ block: 'start' }); }
  async function costReview() {
    const list = $('frameList'), rows = list.querySelectorAll('.frame-row');
    if (!rows.length) return;                                    // no quote: the page's message stands
    let times = null;
    try { times = root.uxvWriter ? await root.uxvWriter.timing() : null; } catch (e) { /* rows show without seconds */ }
    list.classList.add('uxv-costlist');
    list.tabIndex = 0;
    rows.forEach((row, i) => {
      const f = frames[i], seconds = times && times[i], tag = row.querySelector('.frame-tag'), name = row.querySelector('.frame-name');
      if (name) name.textContent = `${i + 1}. ${name.textContent}`;
      if (tag && seconds) tag.textContent += ` · ${seconds} s${f.isHeroShot ? ' · Hero Shot' : ''}`;
    });
    $('stepConfirm').querySelector('.panel-title').textContent = 'Review cost & confirm';
    const info = (root.uxvWriter && root.uxvWriter.summary()) || {};
    $('panelSub').textContent = [`${frames.length} scene${frames.length === 1 ? '' : 's'} in order`, (window._selectedFormats || ['16x9']).map(x => x.replace('x', ':')).join(' + '),
      info.script ? `${info.voice} narration` : window._voiceKey ? 'with narration' : 'no narration'].join(' · ') + '. No render charge until you accept.';
    const actions = $('actionRow'), back = actions.querySelector('.btn-ghost');
    if (info.script && back) {
      back.textContent = '← Back to script';
      back.onclick = () => toScript('read');
      back.insertAdjacentHTML('afterend', '<button type="button" class="btn btn-ghost" id="uxvToBoard">Edit in storyboard</button>');
      $('uxvToBoard').onclick = () => toScript('board');
    }
    const go = actions.querySelector('.btn-primary');
    if (go) go.textContent = 'Accept & render';
    $('stepConfirm').querySelectorAll('span, div').forEach(el => { if (!el.children.length && el.textContent === 'Charged now, on Generate') el.textContent = 'Charged now, on Accept & render'; });
    if (info.stale) {
      if (go) go.disabled = true;
      $('consentSlot').innerHTML = '';
      $('warnSlot').innerHTML = '<div class="warn-box"><strong>The photos changed since this script was written</strong>Regenerate the script, or put the photos back in their order. <button type="button" class="uxv-btn" id="uxvFix">Go to the script</button></div>';
      $('uxvFix').onclick = () => toScript('read');
    } else if (info.over) {
      if (go) go.disabled = true;
      $('consentSlot').innerHTML = '';
      $('warnSlot').innerHTML = `<div class="warn-box"><strong>The script is too long for ${esc(info.over.name)}</strong>Reduce that group by ${info.over.words} word${info.over.words === 1 ? '' : 's'} before rendering. <button type="button" class="uxv-btn" id="uxvFix">Fix in storyboard</button></div>`;
      $('uxvFix').onclick = () => toScript('board', info.over.group);
    }
    // The buttons stay at the bottom of a phone screen and would cover the total, so it is repeated with them.
    const total = document.querySelector('#costTable .cost-total .val'), held = document.querySelectorAll('#costTable .balance-line span');
    const old = $('uxvTotal');
    if (old) old.remove();
    if (total && held.length === 2) actions.insertAdjacentHTML('afterbegin', `<p class="uxv-total" id="uxvTotal"><b>Total: ${esc(total.textContent)} Images</b><span>${esc(held[0].textContent.replace('Current balance:', 'Balance'))} · ${esc(held[1].textContent)}</span></p>`);
    if (demo() && info.script && !info.stale && !info.over && window._voiceKey) narrationCheck();
    $('stepConfirm').classList.add('uxv-cost');
    $('stepConfirm').scrollIntoView({ block: 'start' });
  }

  // Stage one of the demo test: hear from the video engine whether the recorded voice fits, before paying for a video.
  function narrationCheck() {
    $('costTable').insertAdjacentHTML('beforeend', '<div class="uxv-voicecheck"><button type="button" class="uxv-btn" id="uxvCheck">Check narration</button><span>Records the voice only. No video, no AI Motion, no Images.</span><div id="uxvCheckOut" role="status"></div></div>');
    $('uxvCheck').onclick = async () => {
      const button = $('uxvCheck'), out = $('uxvCheckOut');
      const say = html => { if (out.isConnected) out.innerHTML = html; };
      const send = async (action, body) => {
        const res = await fetch(`${API_BASE}?action=${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + reelAccessToken() }, body: JSON.stringify({ userId: REAL_USER_ID, ...body }) });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data) throw new Error((data && (data.message || data.error)) || 'The check did not answer. Try again.');
        return data;
      };
      button.disabled = true; say('Recording the voice…');
      try {
        const sent = await send('narration-check', { listingId: REAL_LISTING_ID, frames: frames.map(buildRealFrame), voiceKey: window._voiceKey, approvedScript: root.uxvWriter.approval() });
        let result = { status: 'processing' };
        for (let i = 0; i < 60 && result.status === 'processing' && out.isConnected; i++) {
          await new Promise(r => setTimeout(r, 3000));
          result = await send('narration-check-status', { checkId: sent.checkId });
        }
        if (result.status !== 'done') throw new Error(result.error || 'The check is taking too long. Try again.');
        const rows = (result.groups || []).map(g => `<li class="${g.needed > g.window ? 'uxv-over' : 'uxv-fits'}">${esc(g.name)}: ${g.needed} s of voice, ${g.window} s available</li>`).join('');
        say((result.fits ? `<b class="uxv-fits">The voice fits.</b>${result.measured ? '' : ' Sentence timing is estimated.'}` : `<b class="uxv-over">The voice does not fit.</b> ${esc(result.message)}`) + `<ul>${rows}</ul>`);
      } catch (e) { say(`<span class="uxv-over">${esc(e.message)}</span>`); }
      button.disabled = false;
    };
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
      const sig = [s.photoId, i, s.role, label(s), m.move, m.reveal && reelPlan.photoReveal[s.photoId], pair, m.p.url].join('|');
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
        animate(el.querySelector('.uxv-live'), m.move, m.reveal && reelPlan.photoReveal[s.photoId]);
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
    const sig = [slot.photoId, move, reveal && reelPlan.photoReveal[slot.photoId], kind].join('|');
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
    if (reveal && root.isDemoViewer && root.isDemoViewer()) root.animateReveal(stage.querySelector('.uxv-orig'), stage.querySelector('span'), reelPlan.photoReveal[slot.photoId]);
    else if (reveal) {
      const hold = { duration: 6000, iterations: Infinity };
      stage.querySelector('.uxv-orig').animate([{ clipPath: 'inset(0 0 0 0)', offset: 0 }, { clipPath: 'inset(0 0 0 0)', offset: .25 }, { clipPath: 'inset(0 100% 0 0)', offset: .32 }, { clipPath: 'inset(0 100% 0 0)', offset: 1 }], hold);
      stage.querySelector('span').animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: .25 }, { opacity: 0, offset: .32 }, { opacity: 0, offset: 1 }], hold);
    }
  }

  root.sspVideo = { start, enable, counts, snapshot, restore, _state: () => ({ on, sel, sub, orderNote }) };
})(window);

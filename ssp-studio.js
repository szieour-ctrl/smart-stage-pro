/* ssp-studio.js — UX-001 Phase 3 (Dec 24, 2026). Staging, Presets and Hero Shots workspaces, one active room at a time.
 * Presentation and version choice only. Every action calls the function the page already uses (stageRoom, iterateRoom, runExtOne,
 * applyPreset, generateFinal, openHeroShotMapModal and so on), so engines, prompts, locks, charges and compliance are unchanged.
 * Active only where the UX switch is on (body.ux-on); otherwise the existing room queue renders as before. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const src = b64 => `data:image/jpeg;base64,${b64}`;
  const fp = b64 => (b64 ? `${b64.length}:${b64.slice(-32)}` : '');
  const MAX_RESULTS = 12;
  let tab = 'staging', sel = null, show = null, lastSig = '';
  const notes = {}; // textarea id -> what the subscriber has typed, kept across redraws

  const active = () => !!(root.document && document.body && document.body.classList.contains('ux-on'));
  const roomOf = id => SESSION.rooms.find(r => r.id === id);
  const origOf = r => SESSION.originals.find(o => o.id === r.originalId);
  const modeOf = r => r.roomMode || 'stage';
  const enhOf = id => EXT_ENHANCEMENTS.find(e => e.id === id);
  const extId = r => (r.isExterior ? extActiveId(r) : null);
  const holderOf = r => (r.isExterior ? (extId(r) ? r.extSelections[extId(r)] : null) : r);

  // ── Versions ─────────────────────────────────────────────────────────────
  // The clean (never branded) working draft of a room, before any preset.
  function workingDraft(r, enhId) {
    if (enhId) { const es = r.extSelections[enhId]; return es ? (es.cleanBase64 || es.base64 || null) : null; }
    return r.stagedCleanBase64 || r.declutteredCleanBase64 || null;
  }
  function draftLabel(r, enhId) {
    if (enhId) return `${(enhOf(enhId) || {}).label || 'Exterior'} draft`;
    if (r.correctedOnly) return 'Camera Ready photo';
    if (modeOf(r) === 'declutter') return 'Current decluttered draft';
    return 'Current staged draft';
  }
  // Source versions a preset or Hero Shot may start from: the current clean draft and earlier drafts of this room.
  function versionsOf(r, enhId) {
    const out = [], target = enhId ? r.extSelections[enhId] : r;
    const cur = workingDraft(r, enhId);
    if (cur) out.push({ ref: 'current', label: draftLabel(r, enhId), base64: cur });
    ((target && target.drafts) || []).forEach((d, i) => {
      if (!d || i === target.draftPos) return;
      const b = enhId ? (d.cleanBase64 || d.base64) : (d.stagedCleanBase64 || d.declutteredCleanBase64);
      if (b && !out.some(v => fp(v.base64) === fp(b))) out.push({ ref: fp(b), label: `Earlier draft ${i + 1}`, base64: b });
    });
    return out;
  }
  function chosenVersion(r, enhId) {
    const target = enhId ? r.extSelections[enhId] : r;
    const list = versionsOf(r, enhId);
    return list.find(v => v.ref === (target && target.presetSourceRef)) || list[0] || null;
  }
  // applyPreset() asks which version to start from. null keeps its own choice.
  function presetSource(room, enhId) {
    if (!active() || !room) return null;
    const v = chosenVersion(room, enhId || null);
    return v ? { base64: v.base64, label: v.label } : null;
  }
  // Results are kept, never overwritten.
  function keep(r, enhId, key, b64, sourceLabel) {
    const target = enhId ? r.extSelections[enhId] : r;
    if (!target || !b64) return;
    const list = target.presetResults || (target.presetResults = []);
    if (list.some(x => x.key === key && fp(x.base64) === fp(b64))) return;
    list.push({ id: `p${Date.now().toString(36)}${list.length}`, key, base64: b64, mode: modeOf(r), sourceLabel: sourceLabel || draftLabel(r, enhId), at: new Date().toISOString() });
    if (list.length > MAX_RESULTS) list.shift();
  }
  function presetApplied(room, enhId, key, chosen) {
    const target = enhId ? room.extSelections[enhId] : room;
    keep(room, enhId || null, key, target && target.presetCleanBase64, chosen && chosen.label);
  }
  function resultsOf(r, enhId) {
    const target = enhId ? r.extSelections[enhId] : r;
    if (target && target.presetCleanBase64 && target.presetKey) keep(r, enhId, target.presetKey, target.presetCleanBase64);
    return ((target && target.presetResults) || []).filter(x => x.mode === modeOf(r));
  }

  // ── Hero Shot source ─────────────────────────────────────────────────────
  function heroOptions(r) {
    const out = [], o = origOf(r), preset = r.presetCleanBase64 ? { key: r.presetKey || null, label: (PHOTOGRAPHIC_PRESETS[r.presetKey] || {}).label || null } : null;
    const base = r.correctedOnly ? 'camera_ready' : 'staged_draft';
    resultsOf(r, null).forEach(x => out.push({ ref: x.id, label: `${(PHOTOGRAPHIC_PRESETS[x.key] || {}).label || 'Preset'} preset`, base64: x.base64, tier: 'preset_clean',
      type: r.correctedOnly ? 'camera_ready_preset' : 'staged_preset', preset: { key: x.key, label: (PHOTOGRAPHIC_PRESETS[x.key] || {}).label || null } }));
    if (!r.correctedOnly) versionsOf(r, null).forEach(v => out.push({ ref: fp(v.base64), label: v.label, base64: v.base64,
      tier: modeOf(r) === 'declutter' ? 'decluttered_clean' : 'staged_clean', type: base, preset: null }));
    if (o && o.base64) out.push({ ref: 'original', label: 'Original photo', base64: o.base64, tier: 'original_upload', type: 'camera_ready', preset: null });
    return { list: out, preset };
  }
  // resolveHeroSource() asks first. null keeps the existing rule (preset draft, then staged draft, then Camera Ready original).
  function heroSource(room) {
    if (!active() || !room || !room.heroSource || room.heroSource.mode !== modeOf(room)) return null;
    const { base64, tier, type, preset } = room.heroSource;
    return { base64, tier, type, preset };
  }
  function setHeroSource(id, ref) {
    const r = roomOf(id);
    if (!r) return;
    const v = heroOptions(r).list.find(x => x.ref === ref);
    r.heroSource = v ? { ...v, mode: modeOf(r) } : null;
    renderRoomQueue();
  }

  // ── Room status ──────────────────────────────────────────────────────────
  function statusOf(r) {
    if (r.isReference) return 'Reference only';
    const b = getStageBadgeInfo(r);
    if (b && b.label === 'Pending') return r.isExterior ? 'Choose enhancements' : 'Ready to stage';
    return b ? b.label : '';
  }
  const hasDraft = r => (r.isExterior ? Object.values(r.extSelections || {}).some(s => s.base64) : !!(r.stagedCleanBase64 || r.declutteredCleanBase64));
  const eligible = r => !r.isReference && (tab === 'staging' || hasDraft(r));
  function visibleRooms() { return SESSION.rooms.filter(r => origOf(r)); }
  function current() {
    const list = visibleRooms();
    let r = list.find(x => x.id === sel);
    if (!r || (tab !== 'staging' && !eligible(r))) r = list.find(eligible) || (tab === 'staging' ? list[0] : null);
    if (r && r.id !== sel) { sel = r.id; show = null; }
    return r || null;
  }
  const neighbours = () => visibleRooms().filter(eligible);

  // ── Pieces ───────────────────────────────────────────────────────────────
  const btn = (label, call, cls, extra) => `<button type="button" class="ux-btn ${cls || ''}" onclick="${call}" ${extra || ''}>${label}</button>`;
  const lab = t => `<p class="st-lab">${t}</p>`;
  function queue(r) {
    const items = visibleRooms().map(x => {
      const o = origOf(x), dim = tab !== 'staging' && !eligible(x);
      return `<button type="button" class="st-room" ${x.id === (r && r.id) ? 'aria-current="true"' : ''} ${dim ? 'disabled' : ''} onclick="sspStudio.select('${x.id}')">
        <img src="${x.isReference ? o.dataUrl : roomThumbSrc(x, o)}" alt=""><span><b>${esc(x.roomName)}</b><small>${dim ? (x.isReference ? 'Reference only' : 'Stage first') : esc(statusOf(x))}</small></span></button>`;
    }).join('');
    return `<aside class="st-queue" aria-label="Rooms">${sessionDetails()}<div class="st-rooms">${items}</div>
      <div class="st-queue-foot">${document.querySelector('.ux-pickbtn') ? btn('Choose from this property', "document.querySelector('.ux-pickbtn').click()") : ''}${btn('Add More Rooms', 'continueProject()')}<div class="st-pair">${btn('New Session', 'sspStudio.newSession()')}${$('create-video-btn') && $('create-video-btn').style.display !== 'none' ? btn('Create Video', 'openVideoBuilder()') : ''}</div></div></aside>`;
  }
  function sessionDetails() {
    const grid = $('summary-grid'), dna = SESSION.stagingDNA;
    const dnaText = dna ? `<p><b>Design DNA locked</b> ${esc(dna.overallStyle || '')}</p><p>Sofa: ${esc(dna.sofa || '—')}<br>Dining: ${esc(dna.diningTable || '—')}<br>Wood: ${esc(dna.woodTones || '—')}<br>Metals: ${esc(dna.metalFinishes || '—')}<br>Palette: ${esc(Array.isArray(dna.colorPalette) ? dna.colorPalette.join(', ') : dna.colorPalette || '—')}</p>` : '';
    return `<details class="st-session"><summary class="ux-btn">${dna ? 'Design DNA locked' : 'Session details'}</summary><div class="st-session-body">${dnaText}<div class="summary-grid">${grid ? grid.innerHTML : ''}</div></div></details>`;
  }
  function head(r, label) {
    const list = neighbours(), i = list.findIndex(x => x.id === r.id);
    return `<div class="st-head"><h2>${esc(r.roomName)}</h2>${label ? `<span class="st-chip">${esc(label)}</span>` : ''}${SESSION.anchorRoomId === r.id ? '<span class="st-chip">Design Anchor</span>' : ''}
      <span class="st-head-nav">${btn('Previous', 'sspStudio.step(-1)', '', i > 0 ? '' : 'disabled')}${btn('Next', 'sspStudio.step(1)', '', i >= 0 && i < list.length - 1 ? '' : 'disabled')}</span></div>`;
  }
  function figure(url, caption, open) {
    return `<figure class="st-fig"><button type="button" onclick="${open}" aria-label="Open ${esc(caption)}"><img src="${url}" alt="${esc(caption)}"></button><figcaption>${esc(caption)}</figcaption></figure>`;
  }
  const busy = text => `<div class="st-busy" role="status"><span class="spinner spinner-green"></span>${esc(text)}</div>`;

  // ── Staging ──────────────────────────────────────────────────────────────
  function draftOf(r) { return r.isExterior ? null : (modeOf(r) === 'declutter' ? r.declutteredBase64 : r.stagedBase64); }
  function stagingViews(r) {
    const o = origOf(r), out = [{ key: 'original', label: r.correctedOnly ? 'Camera Ready' : 'Original', url: o.dataUrl }];
    if (r.isExterior) {
      const es = holderOf(r);
      if (es && es.base64 && !(enhOf(extId(r)) || {}).skyOnly) out.push({ key: 'draft', label: 'Draft', url: src(es.base64) });
      if (es && es.presetCleanBase64) out.push({ key: 'preset', label: (PHOTOGRAPHIC_PRESETS[es.presetKey] || {}).label || 'Preset', url: src(es.presetCleanBase64) });
      if (es && es.finalBase64) out.push({ key: 'final', label: 'Final', url: src(es.finalBase64) });
    } else {
      const d = draftOf(r);
      if (d && !r.correctedOnly) out.push({ key: 'draft', label: r.drafts ? `Draft ${r.draftPos + 1} of ${r.drafts.length}` : 'Draft', url: src(d) });
      if (r.presetCleanBase64) out.push({ key: 'preset', label: (PHOTOGRAPHIC_PRESETS[r.presetKey] || {}).label || 'Preset', url: src(r.presetCleanBase64) });
      if (r.finalBase64) out.push({ key: 'final', label: 'Final', url: src(r.finalBase64) });
    }
    return out;
  }
  function stagingStage(r) {
    const o = origOf(r), views = stagingViews(r), es = holderOf(r);
    const working = r.status === 'processing' || (es && (es.status === 'processing' || es.presetStatus === 'processing' || es.finalStatus === 'generating'));
    const pick = views.find(v => v.key === show) || views[views.length - 1];
    const both = show === 'both' && views.length > 1;
    const media = both
      ? `<div class="st-two">${figure(o.dataUrl, 'Original', `sspStudio.zoom('${r.id}')`)}${figure(views[views.length - 1].url, views[views.length - 1].label, `sspStudio.zoom('${r.id}')`)}</div>`
      : figure(pick.url, pick.label, `sspStudio.zoom('${r.id}')`);
    const strip = views.length > 1 ? `<div class="st-strip" role="group" aria-label="Versions">${views.map(v =>
      `<button type="button" aria-pressed="${!both && v.key === pick.key}" onclick="sspStudio.view('${v.key}')"><img src="${v.url}" alt=""><span>${esc(v.label)}</span></button>`).join('')}
      <button type="button" class="st-strip-both" aria-pressed="${both}" onclick="sspStudio.view('both')">Side by side</button></div>` : '';
    const tabs = r.isExterior ? extTabs(r) : '';
    const info = [r.adjacentRooms && r.adjacentRooms.length ? `Adjacent: ${r.adjacentRooms.join(', ')}` : '', r.spatialAnalysis && r.spatialAnalysis.focalPoint ? `Spatial: ${r.spatialAnalysis.focalPoint}` : '',
      r.spatialStatus === 'analyzing' ? 'Analyzing room geometry…' : ''].filter(Boolean).join('. ');
    return `${head(r, statusOf(r))}${tabs}${working ? busy(r.promptStatus || 'Working on this image…') : ''}${media}${strip}${info ? `<p class="st-info">${esc(info)}</p>` : ''}`;
  }
  function extTabs(r) {
    const list = EXT_ENHANCEMENTS.filter(e => r.extSelections[e.id] && r.extSelections[e.id].status !== 'pending');
    if (list.length < 2) return '';
    return `<div class="st-tabs" role="group" aria-label="Enhancement results">${list.map(e => `<button type="button" class="ux-btn" aria-pressed="${e.id === extId(r)}" onclick="sspStudio.ext('${r.id}','${e.id}')">${esc(e.label)}</button>`).join('')}</div>`;
  }
  const MODES = [['stage', 'Stage Vacant'], ['declutter', 'Declutter Only'], ['cns', 'Clean + Stage'], ['exterior', 'Exterior']];
  function modes(r) {
    if (r.correctedOnly) return '';
    return `${lab('Room mode')}<div class="st-pair st-modes">${MODES.map(([k, t]) => `<button type="button" class="ux-btn" aria-pressed="${modeOf(r) === k}" onclick="sspStudio.mode('${r.id}','${k}')">${t}</button>`).join('')}</div>`;
  }
  const note = (id, label, placeholder, value) => `<label class="st-lab" for="${id}">${label}</label><textarea class="st-note" id="${id}" rows="3" placeholder="${placeholder}">${esc(notes[id] != null ? notes[id] : value || '')}</textarea>`;
  const dl = (label, call) => btn(label, call);
  function draftNavFor(r, enhId) { const html = draftNav(r, enhId); return html ? `<div class="st-draftnav">${html}</div>` : ''; }
  // A Final made from an earlier version stays as it is; this offers a Final of what is selected now.
  function newFinal(r, enhId) {
    const t = enhId ? r.extSelections[enhId] : r;
    if (!t || t.finalStatus !== 'done' || !t.finalSourceFp) return '';
    const now = enhId ? (t.presetCleanBase64 || t.cleanBase64 || t.base64) : resolveCleanDraft(r).base64;
    return now && fp(now) !== t.finalSourceFp ? `<p class="st-info">The Final below was made from an earlier version.</p>${btn('Make a Final of the current version', `resetFinal('${r.id}','${enhId || ''}')`)}` : '';
  }
  const finalBlock = (r, enhId) => `${newFinal(r, enhId)}<div class="st-final">${modeOf(r) === 'declutter' && !r.isExterior ? renderFinalPanelForDeclutter(r.id) : renderFinalPanel(r.id, enhId)}</div>`;
  const disclosure = r => `<p class="st-info"><b>MLS upload:</b> original first, ${r.correctedOnly ? 'enhanced' : 'staged'} second. Label "${isSkyPhoto(r) || r.correctedOnly ? 'Digitally Enhanced' : 'Virtually Staged'}" in Matrix.</p>`;

  function stagingRail(r) {
    if (r.isReference) return `<p class="st-info">Reference only. This photo informs spatial layout and is not staged.</p>`;
    const id = r.id, mode = modeOf(r), a = `'${id}'`;
    if (r.isExterior) return exteriorRail(r);
    const done = r.status === 'done', processing = r.status === 'processing';
    const strategy = r.isOpenPlan ? `${lab('Open Plan strategy')}<button type="button" class="ux-btn" aria-pressed="${SESSION.openPlanStrategy === 'full'}" onclick="setOpenPlanStrategy('full')">Full Placement</button>` : '';
    const tier = !r.isOpenPlan && SESSION.stagingDNA ? getDNATier(r) : '';
    const dna = tier === 'full' ? '<p class="st-info">Uses the full Design DNA.</p>' : tier === 'style' ? '<p class="st-info">Uses the Design DNA style.</p>' : '';
    const dnaState = r.isOpenPlan && r.dnaStatus === 'extracting' ? busy('Reading the staged image to lock Design DNA…')
      : r.isOpenPlan && r.dnaStatus === 'failed' ? '<p class="st-warn">Design DNA could not be read. Other rooms use style defaults. Re-stage this room to retry.</p>' : '';
    if (r.correctedOnly) return `<p class="st-info">Camera Ready. Add a preset or create Hero Shots, then generate a final.</p>
      ${btn('Interior Presets', `sspStudio.go('presets','${id}','interior')`)}${btn('Exterior Presets', `sspStudio.go('presets','${id}','exterior')`)}${btn('Hero Shots', `sspStudio.go('hero','${id}')`)}
      ${dl('Download Original', `downloadOriginal(${a})`)}${r.presetCleanBase64 || r.finalBase64 ? finalBlock(r, null) + disclosure(r) : ''}`;
    if (!done) {
      const blocked = tier === 'full' && !isOpenPlanStaged();
      const warn = blocked ? '<p class="st-warn">Open Plan is not staged yet, so Design DNA consistency is not available.</p>' : '';
      const action = processing ? btn('Working…', '', 'ux-btn-primary', 'disabled')
        : r.status === 'prompt-review' ? btn('Review Prompt', `sspStudio.review()`, 'ux-btn-primary st-action')
        : mode === 'declutter' ? btn('Declutter This Room', `runDeclutterOnly(${a})`, 'ux-btn-primary st-action')
        : mode === 'cns' ? btn('Clean + Stage', `runCleanAndStage(${a})`, 'ux-btn-primary st-action')
        : btn('Stage This Room', `stageRoom(${a})`, 'ux-btn-primary st-action');
      const cost = mode === 'declutter' ? 'Remove clutter · 1 Credit' : mode === 'cns' ? 'Remove clutter then restage · 2 Credits' : 'Review opens before anything runs.';
      return `${modes(r)}${strategy}${dna}${warn}${action}<p class="st-info">${r.status === 'error' ? 'That run did not finish. You can try again.' : cost}</p>`;
    }
    if (mode === 'declutter') return `${modes(r)}${note(`iter-dcl-${id}`, 'Revision, only what should change', 'e.g. brighter, remove the rug mark on the floor')}
      <div class="st-pair">${btn('Re-Declutter', `iterateDeclutter(${a})`)}${btn('Make Revision', `openLightboxRefine(${a},'revise')`)}</div>${btn('AI Enhance', `openLightboxRefine(${a},'enhance')`)}
      ${lab('Download')}<div class="st-pair">${dl('Original', `downloadOriginal(${a})`)}${dl('Cleaned', `sspStudio.download('${id}','cleaned')`)}${dl('Side-by-Side', `downloadSideBySide(${a},null,'declutter')`)}${btn('Re-Run', `resetRoom(${a})`)}</div>${finalBlock(r, null)}`;
    const revise = mode === 'cns'
      ? `${note(`iter-${id}`, 'Revision, only what should change', 'e.g. warmer tones, lighter rug', r.iterationNote)}<div class="st-pair">${btn('Re-Stage Draft', `reStageRoom(${a})`)}${btn('Make Revision', `openLightboxRefine(${a},'revise')`)}</div>`
      : `${note(`iter-${id}`, 'Revision, only what should change', 'e.g. warmer lighting, less furniture')}<div class="st-pair">${btn('Re-Stage Draft', `iterateRoom(${a})`)}${btn('Make Revision', `openLightboxRefine(${a},'revise')`)}</div>`;
    const restart = mode === 'cns' || SESSION.anchorRoomId !== id ? btn('Re-Stage from start', `resetRoom(${a})`) : '';
    return `${modes(r)}${strategy}${dnaState}${revise}${draftNavFor(r)}
      ${btn(r.presetCleanBase64 ? 'Change Preset' : 'Add a Preset', `sspStudio.go('presets','${id}')`)}${btn('Hero Shots', `sspStudio.go('hero','${id}')`)}
      ${lab('Download')}<div class="st-pair">${dl('Original', `downloadOriginal(${a})`)}${dl('Draft', `sspStudio.download('${id}','draft')`)}${dl('Side-by-Side', `downloadSideBySide(${a},null,'${mode === 'cns' ? 'cns' : 'draft'}')`)}${r.presetCleanBase64 ? dl('Preset Draft', `downloadPresetDraft(${a})`) + dl('Preset Side-by-Side', `downloadSideBySide(${a},null,'preset')`) : ''}</div>
      ${finalBlock(r, null)}${disclosure(r)}${restart}`;
  }
  function exteriorRail(r) {
    const id = r.id, enhId = extId(r), es = holderOf(r), enh = enhId && enhOf(enhId);
    const selected = Object.keys(r.extSelections);
    let result = '';
    if (es && es.status === 'done' && es.base64) {
      if (enh.skyOnly) result = `${btn(es.presetCleanBase64 ? 'Change Sky Preset' : 'Choose Sky Preset', `sspStudio.go('presets','${id}')`)}${finalBlock(r, enhId)}`;
      else result = `${note(`iter-ext-${id}-${enhId}`, `${esc(enh.label)}: revision`, 'e.g. more dramatic lighting, add potted plants at entry')}
        <div class="st-pair">${btn('Re-Stage', `iterateExtEnhancement('${id}','${enhId}')`)}${btn('Make Revision', `openLightboxRefine('${id}','revise','${enhId}')`)}</div>${draftNavFor(r, enhId)}
        ${btn('Sky Presets', `sspStudio.go('presets','${id}')`)}${lab('Download')}<div class="st-pair">${dl('Original', `downloadOriginal('${id}')`)}${dl('Draft', `sspStudio.download('${id}','ext')`)}${dl('Side-by-Side', `downloadSideBySide('${id}','${enhId}','draft')`)}${btn('Restage', `runExtOne('${id}','${enhId}')`)}</div>${finalBlock(r, enhId)}`;
    }
    const waiting = selected.find(k => r.extSelections[k].status === 'pending');
    const run = waiting ? btn(`Run ${esc(enhOf(waiting).label)}`, `runExtOne('${id}','${waiting}')`, 'ux-btn-primary st-action') : '';
    return `${modes(r)}${lab('Exterior enhancements, choose any')}<div class="st-ext">${extOptionsHtml(r)}</div>${run}${result}`;
  }

  // ── Presets ──────────────────────────────────────────────────────────────
  function presetStage(r) {
    const enhId = extId(r), t = holderOf(r), v = chosenVersion(r, enhId), o = origOf(r);
    const results = resultsOf(r, enhId), now = t && t.presetCleanBase64;
    const label = now ? (PHOTOGRAPHIC_PRESETS[t.presetKey] || {}).label || 'Preset' : 'No preset applied';
    const left = figure(v ? src(v.base64) : o.dataUrl, `Source: ${v ? v.label : 'Original'}`, `sspStudio.large('source')`);
    const right = now ? figure(src(now), label, `sspStudio.large('result')`) : `<div class="st-empty">Choose a preset and apply it. The result appears here beside its source.</div>`;
    const strip = results.length ? `<div class="st-strip" role="group" aria-label="Preset results">${results.map(x =>
      `<button type="button" aria-pressed="${fp(now) === fp(x.base64)}" onclick="sspStudio.useResult('${x.id}')"><img src="${src(x.base64)}" alt=""><span>${esc((PHOTOGRAPHIC_PRESETS[x.key] || {}).label || 'Preset')}<small>${esc(x.sourceLabel)}</small></span></button>`).join('')}</div>` : '';
    return `${head(r, now ? 'Preset draft' : statusOf(r))}${r.isExterior ? extTabs(r) : ''}${t && t.presetStatus === 'processing' ? busy(r.promptStatus || 'Applying the preset…') : ''}<div class="st-two">${left}${right}</div>${strip}`;
  }
  let picked = null; // preset chosen but not yet applied
  function presetRail(r) {
    const enhId = extId(r), t = holderOf(r);
    if (!t) return '<p class="st-info">Run an exterior enhancement in Staging first.</p>';
    const sky = isSkyPhoto(r), versions = versionsOf(r, enhId), v = chosenVersion(r, enhId);
    const list = Object.values(PHOTOGRAPHIC_PRESETS).filter(p => !!p.isSky === sky);
    const chosen = list.some(p => p.key === picked) ? picked : t.presetKey;
    const select = `<label class="st-lab" for="st-source">Source version</label><select id="st-source" class="ux-field" onchange="sspStudio.source(this.value)">${versions.map(x => `<option value="${esc(x.ref)}" ${v && x.ref === v.ref ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>`;
    const original = !r.correctedOnly && !r.isExterior ? btn('Use the original photo as Camera Ready', `sspStudio.asCameraReady('${r.id}')`) : '';
    const working = t.presetStatus === 'processing';
    const download = t.presetCleanBase64 && !enhId ? `${lab('Download')}<div class="st-pair">${dl('Preset Draft', `downloadPresetDraft('${r.id}')`)}${dl('Side-by-Side', `downloadSideBySide('${r.id}',null,'preset')`)}</div>` : '';
    return `${select}${original}${lab(sky ? 'Sky presets' : 'Interior presets')}<div class="st-pair st-presets">${list.map(p => `<button type="button" class="ux-btn" aria-pressed="${p.key === chosen}" title="${esc(p.shortDescription || '')}" onclick="sspStudio.pick('${p.key}')">${esc(p.label)}</button>`).join('')}</div>
      ${btn(working ? 'Applying…' : 'Apply preset', 'sspStudio.apply()', t.presetCleanBase64 ? '' : 'ux-btn-primary st-action', !working && chosen ? '' : 'disabled')}
      ${t.presetCleanBase64 ? btn('Revert to source', 'sspStudio.revert()') + lab('Use this result') + `<div class="st-pair">${btn('Hero Shots', `sspStudio.go('hero','${r.id}')`)}${$('create-video-btn') && $('create-video-btn').style.display !== 'none' ? btn('Videos & Reels', 'openVideoBuilder()') : ''}</div>` : ''}
      ${download}${t.presetCleanBase64 || t.finalBase64 ? finalBlock(r, enhId) : ''}`;
  }

  // ── Hero Shots ───────────────────────────────────────────────────────────
  function heroCurrent(r) {
    const pickedSource = heroSource(r);
    if (pickedSource) return { base64: pickedSource.base64, label: r.heroSource.label };
    const auto = resolveHeroSource(r);
    return { base64: auto.base64, label: auto.tier === 'preset_clean' ? `${(PHOTOGRAPHIC_PRESETS[r.presetKey] || {}).label || 'Preset'} preset` : auto.tier === 'original_upload' ? 'Camera Ready photo' : auto.base64 ? draftLabel(r, null) : 'Not available', reason: auto.reason };
  }
  function heroStage(r) {
    const c = heroCurrent(r), o = origOf(r);
    return `${head(r, `Source: ${c.label}`)}${figure(c.base64 ? src(c.base64) : o.dataUrl, `Source photo: ${c.label}`, `sspStudio.large('hero')`)}
      ${c.base64 ? '' : `<p class="st-warn">${esc(heroSourceGuide(c))}</p>`}`;
  }
  function heroRail(r) {
    if (r.isExterior) return '<p class="st-info">Hero Shots for exterior rooms start from the Camera Ready photo.</p>';
    const { list } = heroOptions(r);
    const chosen = r.heroSource && r.heroSource.mode === modeOf(r) ? r.heroSource.ref : '';
    return `<label class="st-lab" for="st-hero-source">Source version</label><select id="st-hero-source" class="ux-field" onchange="sspStudio.heroPick('${r.id}',this.value)">
      <option value="">Current version (${esc(chosen ? 'automatic' : heroCurrent(r).label)})</option>${list.map(x => `<option value="${esc(x.ref)}" ${x.ref === chosen ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
      <p class="st-info">Choose up to four compositions. Each costs 1 credit and is tried in three styles; each finished photograph is 1 more credit.</p>
      <div class="st-hero">${renderCinematicAssetPanel(r.id)}</div>`;
  }

  // ── Render ───────────────────────────────────────────────────────────────
  function render() {
    const el = $('room-queue');
    if (!active() || !el) { if (el) el.classList.remove('st-host'); document.body && document.body.classList.remove('ux-studio'); return false; }
    document.body.classList.add('ux-studio');
    el.classList.add('st-host');
    const focus = document.activeElement, focusId = focus && el.contains(focus) ? focus.id : '', caret = focusId && focus.selectionStart;
    el.querySelectorAll('textarea.st-note').forEach(t => { const r = roomOf(sel); if (r && r.status === 'processing') delete notes[t.id]; else notes[t.id] = t.value; });
    const wasOpen = !!el.querySelector('.st-session[open]');
    const scroll = el.querySelector('.st-rail')?.scrollTop || 0;
    const r = current();
    if (!r) {
      el.innerHTML = SESSION.rooms.length ? `${queue(null)}<section class="st-main"><div class="st-empty">Nothing is ready for ${tab === 'hero' ? 'Hero Shots' : 'presets'} yet. Stage a room, or add a Camera Ready photo.</div></section>` : '';
    } else {
      const stage = tab === 'presets' ? presetStage(r) : tab === 'hero' ? heroStage(r) : stagingStage(r);
      const rail = tab === 'presets' ? presetRail(r) : tab === 'hero' ? heroRail(r) : stagingRail(r);
      el.innerHTML = `${queue(r)}<section class="st-main" aria-label="Active image">${stage}</section><aside class="st-rail" aria-label="Controls">${rail}</aside>`;
    }
    if (wasOpen) el.querySelector('.st-session')?.setAttribute('open', '');
    const railNow = el.querySelector('.st-rail'); if (railNow) railNow.scrollTop = scroll;
    if (focusId) { const again = $(focusId); if (again) { again.focus({ preventScroll: true }); if (caret != null && again.setSelectionRange) again.setSelectionRange(caret, caret); } }
    updateCreateVideoButton();
    root.sspUX && root.sspUX.redraw && root.sspUX.redraw();
    root.sspDrafts && root.sspDrafts.changed();
    return true;
  }

  // ── Actions ──────────────────────────────────────────────────────────────
  const redraw = () => renderRoomQueue();
  function select(id) { sel = id; show = null; picked = null; redraw(); }
  function step(d) { const list = neighbours(), i = list.findIndex(x => x.id === sel); if (list[i + d]) select(list[i + d].id); }
  function setTab(t) {
    const next = t === 'presets' || t === 'hero' ? t : 'staging';
    if (next !== tab) { tab = next; show = null; picked = null; }
    if (active() && SESSION.rooms.length) redraw();
  }
  function go(where, id, kind) {
    const r = roomOf(id);
    if (where === 'presets' && kind && r) { // Camera Ready: the existing choice between interior and exterior presets
      const ext = EXTERIOR_DECOR8_TYPES.includes(r.decor8Type);
      if (kind === 'exterior' && !ext) r.decor8Type = 'back_patio';
      if (kind === 'interior' && ext) r.decor8Type = 'livingroom';
    }
    sel = id; tab = where; show = null; picked = null;
    root.sspUX && root.sspUX.setTool && root.sspUX.setTool(where);
    redraw();
  }
  function mode(id, m) {
    const r = roomOf(id);
    if (!r || modeOf(r) === m) return;
    if (hasDraft(r) && !root.confirm('Changing the room mode clears this room\'s current draft. Continue?')) return;
    show = null; toggleRoomMode(id, m);
  }
  function ext(id, enhId) { const r = roomOf(id); if (r) { r.activeExt = enhId; show = null; redraw(); } }
  function view(k) { show = k; redraw(); }
  function review() { $('prompt-modal').classList.remove('hidden'); setTimeout(() => $('pm-prompt').focus(), 60); }
  function zoom(id) {
    const r = roomOf(id), es = r && holderOf(r);
    if (!r) return;
    if (r.isExterior) return es && es.base64 ? openLightboxRefine(id, 'revise', extId(r)) : openLightbox(id);
    return r.stagedCleanBase64 || r.declutteredCleanBase64 ? openLightboxRefine(id, 'revise') : openLightbox(id);
  }
  // A plain full-size look at one picture; nothing is submitted.
  function large(which) {
    const r = current();
    if (!r) return;
    const t = holderOf(r), v = chosenVersion(r, extId(r));
    const b = which === 'result' ? t && t.presetCleanBase64 : which === 'hero' ? heroCurrent(r).base64 : v && v.base64;
    const box = document.createElement('div');
    box.className = 'st-large'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Full size image');
    box.innerHTML = `<button type="button" class="ux-btn">Close</button><img alt="${esc(r.roomName)}" src="${b ? src(b) : origOf(r).dataUrl}">`;
    const back = document.activeElement, close = () => { box.remove(); back && back.focus && back.focus(); };
    box.addEventListener('click', close);
    box.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    document.body.appendChild(box);
    box.querySelector('button').focus();
  }
  function download(id, what) {
    const r = roomOf(id), name = bName(getOrigName(id));
    if (!r) return;
    if (what === 'cleaned') return downloadWatermarked(id, src(r.declutteredBase64), `CLEAN_${name}.jpg`, 'DECLUTTERED — OBJECTS REMOVED');
    if (what === 'ext') return downloadWatermarked(id, src(getExtB64(id, extId(r), 'draft')), `EXT_${extId(r)}_Draft_${name}.jpg`, 'VIRTUALLY STAGED · DRAFT');
    return downloadWatermarked(id, src(getRoomB64(id, 'draft')), `DRAFT_${name}.jpg`, modeOf(r) === 'cns' ? 'CLEANED + STAGED · DRAFT' : 'VIRTUALLY STAGED · DRAFT');
  }
  function source(ref) { const r = current(); if (!r) return; const t = holderOf(r); if (t) t.presetSourceRef = ref; redraw(); }
  function pick(key) { picked = key; redraw(); }
  function apply() {
    const r = current(); if (!r) return;
    const t = holderOf(r), key = picked || (t && t.presetKey);
    if (key) applyPreset(r.id, key, extId(r) || undefined);
  }
  function useResult(resultId) {
    const r = current(); if (!r) return;
    const t = holderOf(r), x = t && (t.presetResults || []).find(y => y.id === resultId);
    if (!x) return;
    if (t.finalStatus === 'generating') return showToast('Wait for the Final to finish.', 'error');
    t.presetCleanBase64 = x.base64; t.presetKey = x.key; t.presetStatus = 'done'; picked = null;
    redraw();
  }
  function revert() {
    const r = current(); if (!r) return;
    const t = holderOf(r); if (!t) return;
    resultsOf(r, extId(r)); // keep what is showing before it is put away
    t.presetCleanBase64 = null; t.presetKey = null; t.presetStatus = null; picked = null;
    redraw();
  }
  // The original photo as a preset source goes through the existing Camera Ready flow, which carries its own disclosure.
  function asCameraReady(id) {
    const r = roomOf(id); if (!r) return;
    const same = SESSION.rooms.find(x => x.originalId === r.originalId && x.correctedOnly);
    if (same) return go('presets', same.id);
    openUseAsIsPicker();
    const box = document.querySelector(`#use-as-is-modal .uai-check[data-id="${r.originalId}"]`);
    if (box) box.checked = true;
  }
  function newSession() {
    if (!root.confirm('Start a new session? The work shown here is cleared, including its saved draft. Finals and published images stay.')) return;
    const done = () => startNewSession();
    root.sspDrafts ? root.sspDrafts.discard().then(done, done) : done();
  }
  // The step bar's main action presses the button the workspace already shows.
  function primary() {
    const el = $('room-queue');
    if (!el || !el.classList.contains('st-host')) return null;
    const b = el.querySelector('.st-action:not([disabled])') || el.querySelector('.st-final .btn-success:not([disabled])');
    if (b) return ['tool-studio', b.textContent.replace('→', '').trim()];
    const list = neighbours(), i = list.findIndex(x => x.id === sel);
    return list[i + 1] ? ['tool-next', 'Next room'] : null;
  }
  function runPrimary() {
    const el = $('room-queue');
    (el.querySelector('.st-action:not([disabled])') || el.querySelector('.st-final .btn-success:not([disabled])'))?.click();
  }
  function reset() { tab = 'staging'; sel = null; show = null; picked = null; lastSig = ''; Object.keys(notes).forEach(k => delete notes[k]); }

  root.sspStudio = { active, render, setTab, tab: () => tab, selected: () => sel, select, step, go, mode, ext, view, review, zoom, large, download, source, pick, apply, useResult, revert,
    asCameraReady, newSession, primary, runPrimary, reset, heroPick: setHeroSource, heroSource, presetSource, presetApplied, versionsOf, heroOptions, fingerprint: fp };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.sspStudio;
})(typeof window !== 'undefined' ? window : globalThis);

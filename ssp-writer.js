/* ssp-writer.js — listing video script (demo account): Property details & narration, Review your narration, Edit your storyboard.
 * All on Format & audio. The script is read in full, edited a sentence at a time (free) against each group's word limit, and
 * regenerated only after a 3-Image confirmation. It reads the video as it stands and changes nothing in it.
 * The server repeats the account check, works out the word limits and holds the writer prompt. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FIELDS = ['mls', 'notes', 'beds', 'baths', 'sqft', 'yearBuilt'];
  let intake = null, groups = null, script = null, jobId = '', busy = false, message = '', listing = null, rewriteImages = 3, editing = null;   // editing: { id, text, note }
  let narrate = '', voice = '', music = '', seen = '';   // the subscriber's answers; nothing is chosen for them
  let asking = false, started = 0, ticker = 0;        // the regenerate confirmation, and when this run began
  let view = 'intake', at = 0;                               // intake, read or board, and the group the storyboard is on

  const words = s => (String(s).match(/[A-Za-z0-9’'$]+(?:[-.,][A-Za-z0-9’']+)*\+?/g) || []).length;
  const pathOf = u => String(u || '').split('?')[0];
  const draftKey = () => 'ssp-writer-intake:' + REAL_LISTING_ID;

  function scenes() {
    return frames.map(f => {
      const reveal = !!(f.useRevealEffect && f.beforeUrl), ai = f.motion === 'ltx';
      const scene = ai || !!aiStyleKey(f) || (reveal ? isStyleReveal(f) : f.motion !== 'kling' && !!SCENE_STYLES[effectiveKenBurnsPreset(f)]);
      return { url: f.realUrl, seconds: demoSceneSeconds(f) || 7, cut: scene, hero: !!f.isHeroShot, exterior: !!f.isExterior,
        room: (f.room === 'Other' ? f.roomOther : f.room) || '', group: f.roomGroupLabel || '', parent: f.isHeroShot ? f.parentRoomLabel || '' : '' };
    });
  }

  async function call(body) {
    const res = await fetch('/.netlify/functions/writer', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + reelAccessToken() }, body: JSON.stringify(body) });
    let data = null;
    try { data = await res.json(); } catch (e) { /* reported below */ }
    if (!res.ok || !data) throw new Error((data && data.error) || 'The script writer did not answer. Try again.');
    return data;
  }

  function readDraft() { try { return JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch (e) { return null; } }
  function keepDraft() { try { localStorage.setItem(draftKey(), JSON.stringify(intake)); } catch (e) { /* the fields stay on screen */ } }

  async function loadListing() {
    if (listing) return listing;
    try {
      const data = await (await fetch(`${API_BASE}?action=frames&listingId=${encodeURIComponent(REAL_LISTING_ID)}`)).json();
      const d = data.listingDetails || {};
      listing = { address: data.listingAddress || '', beds: d.beds, baths: d.baths, sqft: d.sqft, yearBuilt: d.year_built };
    } catch (e) { return {}; }
    return listing;
  }

  async function load() {
    const saved = readDraft() || {};
    intake = { mls: saved.mls || '', notes: saved.notes || '', address: '', beds: saved.beds || '', baths: saved.baths || '', sqft: saved.sqft || '', yearBuilt: saved.yearBuilt || '' };
    const found = await loadListing();
    intake.address = found.address || '';
    ['beds', 'baths', 'sqft', 'yearBuilt'].forEach(k => { if (!intake[k] && found[k] != null) intake[k] = String(found[k]); });
    fill();
    try {
      const last = await call({ action: 'latest', listingId: REAL_LISTING_ID });
      rewriteImages = last.rewriteImages || rewriteImages;
      if (last.status === 'done' && !script) {
        script = last;
        ['mls', 'notes'].forEach(k => { if (!intake[k]) intake[k] = (last.intake || {})[k] || ''; });
        fill();
      }
    } catch (e) { message = e.message; }
    gate(); draw();
  }

  // Ask how the video groups as it stands, again whenever the photos or motions have changed.
  async function replan() {
    const now = JSON.stringify(scenes());
    if (busy || now === seen || !frames.length || frames.some(f => !f.realUrl)) return;
    seen = now;
    try { groups = (await call({ action: 'plan', listingId: REAL_LISTING_ID, scenes: scenes() })).groups; } catch (e) { seen = ''; message = e.message; }
    draw();
  }

  async function write() {
    if (busy || !intake) return;
    if (!voice || !music) { message = 'Choose a voice and music first.'; return draw(); }
    if (!intake.mls.trim() && !intake.notes.trim()) { message = 'Paste the MLS remarks or add your notes first.'; return draw(); }
    if (frames.some(f => !f.realUrl)) { message = 'A photo is still uploading. Try again in a moment.'; return draw(); }
    busy = true; message = ''; editing = null; asking = false; started = Date.now(); ticker = setInterval(tick, 1000); draw();
    try {
      const started = await call({ action: 'write', listingId: REAL_LISTING_ID, scenes: scenes(), intake, acceptCharge: script ? rewriteImages : 0 });
      jobId = started.jobId; groups = started.groups; draw();
      const until = Date.now() + 13 * 60 * 1000;
      for (;;) {
        if (Date.now() > until) throw new Error('The writer is taking too long. Open this screen again in a few minutes.');
        await new Promise(r => setTimeout(r, 5000));
        let job;
        try { job = await call({ action: 'status', jobId }); } catch (e) { continue; }   // a dropped check is not a failed script
        if (job.status === 'done') { script = job; editing = null; view = 'read'; at = 0; break; }
        if (job.status === 'error') throw new Error((job.error || 'The writer could not finish.') + (job.refunded ? ` Your ${rewriteImages} Images were returned.` : ''));
      }
    } catch (e) {
      message = e.message;
      // If a script exists that this screen had not loaded, show it, so the button shows the price.
      if (!script) { try { const last = await call({ action: 'latest', listingId: REAL_LISTING_ID }); if (last.status === 'done') script = last; } catch (x) { /* the message stands */ } }
    }
    busy = false; jobId = ''; clearInterval(ticker); gate(); draw();
  }

  // Any wording with at least one word can be saved. The limit belongs to the group, and is checked at Review cost.
  const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const said = g => g.images.reduce((a, i) => a + words(script.passages[i.n] || ''), 0);
  const over = () => (script && script.groups ? script.groups.findIndex(g => said(g) > g.maxWords) : -1);
  const dirty = () => !!(editing && script && editing.text !== script.sentences[editing.id].text);
  // An unsaved change is never thrown away by moving somewhere else.
  function held() {
    if (!dirty()) return false;
    editing.note = 'Save or Cancel this edit first.';
    draw();
    return true;
  }
  async function save(text) {
    if (!editing || editing.saving) return;
    editing.saving = true;
    try {
      script = await call({ action: 'edit', listingId: REAL_LISTING_ID, id: editing.id, text });
      editing = null; message = '';
    } catch (e) { editing.saving = false; editing.note = e.message; }
    draw();
  }

  // Words left, or exact excess, for the group as it would read with what is in the edit box.
  function budget(g) {
    const here = editing && editing.id.split('.')[0] === String(g.number);
    const total = said(g) + (here ? words(editing.text) - words(script.sentences[editing.id].text) : 0);
    const left = g.maxWords - total, pace = g.closing ? 115 : 130;
    return { total, left, about: Math.round(total * 60 / pace),
      text: left < 0 ? `Reduce by ${plural(-left, 'word')}` : `${plural(left, 'word')} available`,
      status: left < 0 ? `Over the word budget by ${plural(-left, 'word')}` : 'Within word budget' };
  }
  function meter(g) {
    const b = budget(g);
    return `<span><b>${g.seconds} s</b> available · <b>${b.total} / ${g.maxWords}</b> words</span><span class="${b.left < 0 ? 'uxv-over' : 'uxv-fits'}">${b.status}</span><span class="uxv-state">About ${b.about} s spoken at planning pace${b.left >= 8 ? ' · room for a detail, or leave it to the music' : ''}</span>`;
  }

  function editor(g) {
    if (!editing || !script.sentences[editing.id] || editing.id.split('.')[0] !== String(g.number)) return '';
    const s = script.sentences[editing.id], b = budget(g), empty = !words(editing.text);
    const across = g.images.filter(i => (script.parts[i.n] || []).some(x => x.id === editing.id)).map(i => i.n);
    return `<div class="uxv-edit"><label for="uxvSentence">Edit selected sentence · Image${across.length > 1 ? `s ${across[0]}–${across[across.length - 1]}` : ` ${across[0]}`} · free</label>
      <textarea id="uxvSentence" rows="${root.matchMedia('(max-width:700px)').matches ? 4 : 2}">${esc(editing.text)}</textarea>
      <div><p class="uxv-count${b.left < 0 || editing.note ? ' uxv-over' : ''}" id="uxvCount" role="status">${esc(editing.note || `${plural(words(editing.text), 'word')} in this sentence · ${b.text} in this group`)}</p>
        <span>${s.edited ? '<button type="button" class="uxv-btn" id="uxvRestore">Restore original</button>' : ''}<button type="button" class="uxv-btn" id="uxvCancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="uxvSave" ${empty ? 'disabled' : ''}>Save changes</button></span></div></div>`;
  }

  const title = key => key.replace(/^exterior /, 'Exterior ').replace(/^./, c => c.toUpperCase());
  const shape = list => JSON.stringify((list || []).map(g => [g.maxWords, g.images.map(i => i.n)]));
  // The photo a saved script's image number was written for, even if the video has been reordered since.
  function photo(n) {
    const wanted = script && script.photos && script.photos[n - 1];
    return (wanted && frames.find(f => pathOf(f.realUrl) === wanted)) || frames[n - 1];
  }

  const groupName = (g, i) => (g.closing ? 'Closing' : i === 0 && /^exterior/i.test(g.key || '') ? 'Opening' : title(g.key || `Group ${g.number}`));

  function board() {
    const list = script.groups;
    at = Math.min(at, list.length - 1);
    const g = list[at], one = g.images.length === 1;
    let clock = 0;
    const tiles = g.images.map(i => {
      const f = photo(i.n), line = script.passages[i.n], from = clock;
      clock += i.seconds;
      const name = f && root.displayRoomName ? root.displayRoomName(f) : '';
      return `<figure class="uxv-shot">${f ? `<img src="${esc(f.dataUrl || f.realUrl)}" alt="">` : ''}
        <figcaption><b>Image ${i.n}${name ? ` · ${esc(name)}` : ''}</b><span>${one ? `${i.seconds} s` : `${from}–${clock} s · ${i.seconds} s`}${i.hero ? ' · Hero Shot' : ''}</span></figcaption>
        <p>${line ? (script.parts[i.n] || []).map(s => `<span class="uxv-sentence${editing && editing.id === s.id ? ' is-on' : ''}" data-s="${esc(s.id)}" role="button" tabindex="0">${esc(s.text)}</span>`).join(' ') : '<em>No words over this photo</em>'}</p></figure>`;
    }).join('');
    return `<p class="uxv-how">Select any sentence to edit it. Your changes are free.</p>
      <div class="uxv-nav"><span><b>Group ${at + 1} of ${list.length}</b></span>
        <div class="uxv-groups" role="tablist">${list.map((x, i) => `<button type="button" role="tab" class="uxv-btn${i === at ? ' is-on' : ''}${said(x) > x.maxWords ? ' is-over' : ''}" data-g="${i}" aria-selected="${i === at}">${esc(groupName(x, i))}</button>`).join('')}</div>
        <span><button type="button" class="uxv-btn" data-g="${at - 1}" ${at ? '' : 'disabled'}>← Previous group</button><button type="button" class="uxv-btn" data-g="${at + 1}" ${at < list.length - 1 ? '' : 'disabled'}>Next group →</button></span></div>
      <section class="uxv-group"><h3 id="uxvMeter">${meter(g)}</h3><div class="uxv-shots${one ? ' is-one' : ''}">${tiles}</div>${editor(g)}</section>`;
  }

  function field(key, label, rows, hint) {
    return `<label class="uxv-field${rows ? ' uxv-wide' : ''}"><span>${label}</span>${rows
      ? `<textarea data-k="${key}" rows="${rows}" placeholder="${hint}"></textarea>`
      : `<input data-k="${key}" inputmode="decimal">`}</label>`;
  }

  // The whole script, in the order it is spoken. A sentence can run across photos, so the words are joined per group.
  function reading() {
    return script.groups.map(g => {
      const text = g.images.map(i => script.passages[i.n] || '').filter(Boolean).join(' ');
      return text ? `<p>${esc(text)}</p>` : '';
    }).join('');
  }

  const pickedName = id => { const el = $(id); return el && el.selectedIndex >= 0 ? el.options[el.selectedIndex].text : ''; };
  const formats = () => (root._selectedFormats || ['16x9']).map(f => f.replace('x', ':')).join(' + ');
  const runtime = list => { const t = Math.round(list.reduce((a, g) => a + g.seconds, 0)); return t < 60 ? `${t} s` : `${Math.floor(t / 60)} m ${t % 60} s`; };
  const changed = () => !!(script && groups && shape(groups) !== shape(script.groups));

  // What is on the plan today, for the side of the full script.
  function facts() {
    const o = over();
    const rows = [['Scenes', frames.length], ['Narrative groups', script.groups.length], changed() ? null : ['Narrated length', `about ${runtime(script.groups)}`], ['Voice', pickedName('narrationSelect')], ['Music', pickedName('musicSelect')], ['Output', formats()]].filter(Boolean);
    return `<aside class="uxv-facts"><h3>Your video</h3><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      ${o < 0 ? '<p class="uxv-fits">Every group is within its word budget.</p>' : `<p class="uxv-over">${esc(groupName(script.groups[o], o))} is over by ${plural(said(script.groups[o]) - script.groups[o].maxWords, 'word')}.</p><button type="button" class="uxv-btn" data-fix="${o}">Fix in storyboard</button>`}
      <p class="uxv-state">Edits are free. Review cost does not render or charge.</p></aside>`;
  }

  // Made once. The voice and music pickers, and the format choice, are the page's own, moved into place.
  function build() {
    const box = document.createElement('div');
    box.id = 'uxvNarration'; box.className = 'uxv-narration';
    box.innerHTML = `<div id="uxvIntake"><p class="uxv-address" id="uxvAddress"></p><div class="uxv-cols">
        <div><div class="eyebrow">Property details</div>
          <div class="uxv-intake">${field('beds', 'Beds')}${field('baths', 'Baths')}${field('sqft', 'Sq ft')}${field('yearBuilt', 'Year built')}
            ${field('mls', 'MLS public remarks', 6, 'Paste the listing remarks here.')}${field('notes', 'Agent notes (optional)', 6, 'Upgrades, amenities or priorities that are not in the listing.')}</div></div>
        <div><fieldset class="uxv-yesno"><legend>Would you like voice narration?</legend>
            <label><input type="radio" name="uxvNarrate" data-narrate="yes"> Yes</label><label><input type="radio" name="uxvNarrate" data-narrate="no"> No</label></fieldset>
          <div class="uxv-picks"><div id="uxvVoice" class="uxv-audio-pick"><div class="eyebrow">Voice</div></div>
            <div id="uxvMusic" class="uxv-audio-pick"><div class="eyebrow">Background music</div></div></div>
          <div id="uxvPrice"></div>
          <div id="uxvFormat" class="uxv-format"><div class="eyebrow">Output format</div></div></div></div>
        <div id="uxvGo" class="uxv-foot"></div></div>
      <div id="uxvScriptView" hidden></div>`;
    const step = $('stepMotion'), audio = $('musicSelect').parentElement, heading = step.querySelector('.divider-label');
    step.insertBefore(box, heading);
    const voiceSelect = $('narrationSelect'), musicSelect = $('musicSelect');
    $('uxvVoice').append(voiceSelect);
    $('uxvPrice').append($('narrationNote'));
    $('uxvMusic').append(musicSelect);
    $('uxvFormat').append($('formatRow'), $('formatNote'));
    heading.classList.add('uxv-gone');                        // "Output format" and "Audio" headings, and the emptied block
    audio.previousElementSibling.classList.add('uxv-gone');
    audio.classList.add('uxv-gone');
    // "input" fires ahead of the page's own "change" handler, so the answer is held before anything reads it.
    voiceSelect.addEventListener('input', () => { voice = voiceSelect.value; message = ''; });
    musicSelect.addEventListener('input', () => { music = musicSelect.value; message = ''; });
    box.querySelectorAll('[data-k]').forEach(el => { el.oninput = () => { if (intake && FIELDS.includes(el.dataset.k)) { intake[el.dataset.k] = el.value; keepDraft(); if (message) { message = ''; draw(); } } }; });
    box.querySelectorAll('[data-narrate]').forEach(el => { el.onchange = () => { narrate = el.dataset.narrate; message = ''; editing = null; view = 'intake'; root.updateAudioSelection(); }; });
    load();
    return box;
  }

  function fill() {
    const box = $('uxvNarration');
    if (box && intake) box.querySelectorAll('[data-k]').forEach(el => { if (el !== document.activeElement) el.value = intake[el.dataset.k] || ''; });
    if ($('uxvAddress') && intake) $('uxvAddress').textContent = intake.address;
  }

  // Hold the page's audio settings to what the subscriber answered.
  function gate() {
    const box = $('uxvNarration');
    if (!box) return;
    const voiceSelect = $('narrationSelect'), musicSelect = $('musicSelect');
    const none = voiceSelect.querySelector('option[value=""]');
    if (none) none.textContent = 'Choose a voice';
    if (!musicSelect.querySelector('option[value=""]')) musicSelect.insertAdjacentHTML('afterbegin', '<option value="">Choose music</option>');
    voiceSelect.value = voice; musicSelect.value = music;
    window._musicStyle = music;
    window._voiceKey = narrate === 'yes' ? voice : narrate === 'no' ? '' : undefined;
    window._narrationPreference = narrate ? narrate === 'yes' : undefined;
    $('narrationNote').textContent = `First script included. Edits are free. A whole new script is ${rewriteImages} Images. Voice in the video: free the first time, then ${NARRATION_IMAGE_COST} Images.`;
    box.querySelectorAll('[data-narrate]').forEach(el => { el.checked = el.dataset.narrate === narrate; });
    $('uxvVoice').hidden = narrate !== 'yes';
    $('uxvMusic').hidden = !narrate;
    $('uxvPrice').hidden = narrate !== 'yes';
  }

  const HEADINGS = { intake: ['Property details & narration', 'Confirm the listing facts and add anything a buyer should know.'],
    read: ['Review your narration', 'Read the whole script. To change wording, edit it in the storyboard for free, or go on to Review cost.'],
    board: ['Edit your storyboard', 'Each group shows its photos and the words spoken over them.'] };

  function show(next) { if (held()) return; view = next; editing = null; asking = false; message = ''; gate(); draw(); top(); }
  // Bring the screen to the top of the card, so it fits without scrolling past the page header.
  const top = () => $('stepMotion').scrollIntoView({ block: 'start' });

  function review() {
    if (held()) return;
    message = !music || (narrate === 'yes' && !voice) ? 'Choose a voice and music first.' : '';
    if (message) return draw();
    goToConfirmStep();
  }

  const progress = () => { const t = Math.round((Date.now() - started) / 1000); return `Writing the script… ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} so far. It usually takes 3 to 4 minutes. Your details are kept.`; };
  function tick() { const el = $('uxvProgress'); if (el) el.textContent = progress(); }
  const status = () => (busy ? `<span class="uxv-state uxv-busy" role="status"><span class="uxv-spin" aria-hidden="true"></span><span id="uxvProgress">${progress()}</span></span>`
    : message ? `<span class="uxv-error" role="alert">${esc(message)}</span>` : '');

  function draw() {
    const box = $('uxvNarration');
    if (!box) return;
    const step = $('stepMotion'), on = narrate === 'yes';
    if (!on || !script) view = 'intake';
    step.dataset.writer = '1';
    if (step.dataset.view === 'format') {
      step.querySelector('.panel-title').textContent = HEADINGS[view][0];
      step.querySelector('.panel-sub').textContent = HEADINGS[view][1];
    }
    $('uxvIntake').hidden = view !== 'intake';
    $('uxvScriptView').hidden = view === 'intake';
    const cost = primary => `<button type="button" class="btn ${primary ? 'btn-primary' : 'btn-ghost'}" data-cost ${busy ? 'disabled' : ''}>Review cost →</button>`;
    const again = `<div class="uxv-again"><button type="button" data-regen ${busy || !voice || !music ? 'disabled' : ''}>Regenerate script · ${rewriteImages} Images</button></div>`;
    const note = changed() ? '<p class="uxv-note">The photos or motions changed since this script was written, so its groups and timings are out of date. Regenerate the script to match.</p>' : '';
    const unspoken = '<span class="uxv-state">Demo: the finished video does not speak this script yet.</span>';

    let body = '';
    if (view === 'read') {
      body = `${note}<div class="uxv-readwrap"><div class="uxv-read" tabindex="0">${reading()}</div>${facts()}</div>
        <div class="uxv-foot"><button type="button" class="btn btn-ghost" data-view="intake">← Details &amp; audio</button><span><button type="button" class="btn btn-ghost" data-view="board">Edit in storyboard · free</button>${cost(true)}</span></div>
        <div class="uxv-under">${again}${unspoken}${status()}</div>`;
    } else if (view === 'board') {
      body = `${note}${board()}<div class="uxv-foot"><button type="button" class="btn btn-ghost" data-view="read">← Back to full script</button><span>${cost(true)}</span></div>
        <div class="uxv-under">${again}${unspoken}${status()}</div>`;
    }
    if (asking) body += `<div class="uxv-pairbox"><div class="uxv-backdrop" data-no></div><div class="uxv-sheetbox uxv-confirm" role="dialog" aria-modal="true" aria-labelledby="uxvAsk">
      <h3 id="uxvAsk">Regenerate the script?</h3><p>This writes a new script for the whole video for <b>${rewriteImages} Images</b>. It replaces your current draft and any edits.</p><p class="uxv-state">You can edit sentences for free instead. Your current script stays until the new one is ready.</p>
      <div><button type="button" class="btn btn-ghost" data-no>Cancel</button><button type="button" class="btn btn-primary" data-yes>Regenerate script · ${rewriteImages} Images</button></div></div></div>`;
    const focused = document.activeElement && document.activeElement.id === 'uxvSentence';
    $('uxvScriptView').innerHTML = view === 'intake' ? '' : body;

    const ready = !!voice && !!music;
    const primary = !narrate ? '<span class="uxv-state">Choose Yes or No for narration.</span>'
      : !on ? cost(true)
      : script ? `<button type="button" class="btn btn-primary" data-view="read" ${ready ? '' : 'disabled'}>Read the script →</button>`
      : `<button type="button" class="btn btn-primary" id="uxvScriptWrite" ${busy || !ready ? 'disabled' : ''}>${busy ? 'Writing…' : 'Generate script →'}</button>`;
    const next = on && !script && !busy ? `<span class="uxv-state">${ready ? 'Next: read the narration.' : 'Choose a voice and music to go on.'}</span>` : '';
    $('uxvGo').innerHTML = view !== 'intake' ? '' : `<button type="button" class="btn btn-ghost" data-motion>← Back to motion</button><span>${status() || next}${primary}</span>`;

    box.querySelectorAll('[data-view]').forEach(b => { b.onclick = () => show(b.dataset.view); });
    box.querySelectorAll('[data-g]').forEach(b => { b.onclick = () => { if (held()) return; at = Number(b.dataset.g); editing = null; draw(); }; });
    box.querySelectorAll('[data-fix]').forEach(b => { b.onclick = () => { at = Number(b.dataset.fix); show('board'); }; });
    box.querySelectorAll('[data-cost]').forEach(b => { b.onclick = review; });
    box.querySelectorAll('[data-motion]').forEach(b => { b.onclick = () => step.querySelector('.action-row button').click(); });
    box.querySelectorAll('[data-regen]').forEach(b => { b.onclick = () => { if (held()) return; asking = true; editing = null; draw(); box.querySelector('[data-no].btn').focus(); }; });
    box.querySelectorAll('[data-no]').forEach(b => { b.onclick = () => { asking = false; draw(); }; });
    box.querySelectorAll('[data-yes]').forEach(b => { b.onclick = write; });
    const on_tab = box.querySelector('.uxv-groups .is-on');
    if (on_tab) on_tab.parentNode.scrollLeft = on_tab.offsetLeft - on_tab.parentNode.offsetLeft - 40;
    if ($('uxvScriptWrite')) $('uxvScriptWrite').onclick = write;
    box.querySelectorAll('[data-s]').forEach(el => {
      const pick = () => {
        if (busy || (editing && editing.id !== el.dataset.s && held())) return;
        const s = script.sentences[el.dataset.s];
        if (!editing || editing.id !== el.dataset.s) editing = { id: el.dataset.s, text: s.text, note: '' };
        draw();
        const t = $('uxvSentence'); if (t) { top(); t.focus({ preventScroll: true }); t.scrollIntoView({ block: 'nearest' }); }
      };
      el.onclick = pick;
      el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
    });
    if ($('uxvSentence')) {
      if (focused) $('uxvSentence').focus();
      $('uxvSentence').oninput = e => {
        editing.text = e.target.value; editing.note = '';
        const g = script.groups[at], b = budget(g), count = $('uxvCount');
        count.textContent = `${plural(words(editing.text), 'word')} in this sentence · ${b.text} in this group`;
        count.classList.toggle('uxv-over', b.left < 0);
        $('uxvMeter').innerHTML = meter(g);
        $('uxvSave').disabled = !words(editing.text);
      };
      $('uxvSave').onclick = () => save(editing.text);
      $('uxvCancel').onclick = () => { editing = null; draw(); };
      if ($('uxvRestore')) $('uxvRestore').onclick = () => save(null);
    }
  }

  // What the cost screen needs to know about the script, and the way back to it.
  function summary() {
    if (narrate !== 'yes' || !script) return { narration: narrate === 'yes', script: false };
    const o = over();
    return { narration: true, script: true, voice: pickedName('narrationSelect'), over: o < 0 ? null : { group: o, name: groupName(script.groups[o], o), words: said(script.groups[o]) - script.groups[o].maxWords } };
  }
  function open(next, group) { view = next; if (group !== undefined) at = group; editing = null; asking = false; message = ''; }

  // Called whenever Format & audio is drawn or a picker changes. Only the demo layer shows any of this.
  function sync() {
    if (!document.body.classList.contains('uxv') || !$('narrationSelect') || !$('musicSelect')) return;
    const step = $('stepMotion');
    if (!$('uxvNarration')) { if (step.dataset.view !== 'format') return; build(); }
    gate(); draw();
    if (step.dataset.view === 'format' && narrate === 'yes') replan();
  }

  root.uxvWriter = { sync, scenes, summary, open };
})(window);

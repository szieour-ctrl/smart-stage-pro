/* ssp-writer.js — listing video script, stage 1 (demo account): intake, then the script laid out scene by scene.
 * All on Format & audio, one screen at a time so nothing scrolls on a computer: the intake alone, then the whole script
 * to read, then the storyboard a room group at a time. Format and Review Cost stay in view once there is a script. Narration off needs no script. It reads the video as it stands and changes nothing in it.
 * The server repeats the account check, works out the word limits and holds the writer prompt. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FIELDS = ['mls', 'notes', 'beds', 'baths', 'sqft', 'yearBuilt'];
  let intake = null, groups = null, script = null, jobId = '', busy = false, message = '', listing = null, rewriteImages = 3, editing = null;   // editing: { id, text, note }
  let narrate = '', voice = '', music = '', seen = '';   // the subscriber's answers; nothing is chosen for them
  let view = 'intake', at = 0;                           // intake, read or board, and the group the storyboard is on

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
    busy = true; message = ''; editing = null; draw();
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
    busy = false; jobId = ''; gate(); draw();
  }

  // The same rule the server applies: the writer's word count, or up to two fewer.
  function problem(original, text) {
    const had = words(original), has = words(text), w = n => (n === 1 ? 'word' : 'words');
    if (has > had) return `Reduce by ${has - had} ${w(has - had)}.`;
    const least = Math.max(1, had - 2);
    return has < least ? `Add ${least - has} ${w(least - has)}.` : '';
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

  function editor(g) {
    if (!editing || !script.sentences[editing.id] || editing.id.split('.')[0] !== String(g.number)) return '';
    const s = script.sentences[editing.id], bad = problem(s.original, editing.text), had = words(s.original);
    return `<div class="uxv-edit"><textarea id="uxvSentence" rows="4" aria-label="Edit this sentence">${esc(editing.text)}</textarea>
      <p class="uxv-count${bad ? ' uxv-over' : ''}" id="uxvCount" role="status">${esc(editing.note || bad || `${words(editing.text)} words (written with ${had})`)}</p>
      <div><button type="button" class="btn btn-primary" id="uxvSave" ${bad ? 'disabled' : ''}>Save</button>
        <button type="button" class="uxv-btn" id="uxvCancel">Cancel</button>
        ${s.edited ? '<button type="button" class="uxv-btn" id="uxvRestore">Restore original</button>' : ''}</div></div>`;
  }

  const title = key => key.replace(/^exterior /, 'Exterior ').replace(/^./, c => c.toUpperCase());
  const shape = list => JSON.stringify((list || []).map(g => [g.maxWords, g.images.map(i => i.n)]));
  // The photo a saved script's image number was written for, even if the video has been reordered since.
  function photo(n) {
    const wanted = script && script.photos && script.photos[n - 1];
    return (wanted && frames.find(f => pathOf(f.realUrl) === wanted)) || frames[n - 1];
  }

  function board() {
    const list = script && script.groups;
    if (!list) return '';
    // On a phone the photos stack, so the editor sits right under the sentence instead of under the whole group.
    const stacked = root.matchMedia('(max-width: 700px)').matches;
    const lastPhotoOf = id => Math.max(...Object.keys(script.parts).filter(n => script.parts[n].some(s => s.id === id)).map(Number));
    at = Math.min(at, list.length - 1);
    return [list[at]].map(g => {
      const after = stacked && editing ? lastPhotoOf(editing.id) : null;
      const said = script ? g.images.reduce((a, i) => a + words(script.passages[i.n] || ''), 0) : null;
      const tiles = g.images.map(i => {
        const f = photo(i.n), line = script ? script.passages[i.n] : '';
        return `<figure class="uxv-shot">${f ? `<img src="${esc(f.dataUrl || f.realUrl)}" alt="">` : ''}
          <figcaption><b>Image ${i.n}</b> · ${i.seconds} s${i.hero ? ' · Hero Shot' : ''}${g.images.length > 1 ? ` · from word ${i.startWord}` : ''}</figcaption>
          ${script ? `<p>${line ? (script.parts[i.n] || []).map(s => `<span class="uxv-sentence${editing && editing.id === s.id ? ' is-on' : ''}" data-s="${esc(s.id)}" role="button" tabindex="0">${esc(s.text)}</span>`).join(' ') : '<em>No words over this photo</em>'}</p>` : ''}</figure>${after === i.n ? editor(g) : ''}`;
      }).join('');
      return `<section class="uxv-group"><h3>${g.closing ? 'Closing' : `Group ${g.number}`} · ${esc(title(g.key || ''))}
        <span class="${said > g.maxWords ? 'uxv-over' : ''}">${g.seconds} s · ${script ? `${said} of ` : 'up to '}${g.maxWords} words</span></h3><div class="uxv-shots">${tiles}</div>${script && !stacked ? editor(g) : ''}</section>`;
    }).join('');
  }

  function field(key, label, rows) {
    return `<label class="uxv-field${rows ? ' uxv-wide' : ''}"><span>${label}</span>${rows
      ? `<textarea data-k="${key}" rows="${rows}"></textarea>`
      : `<input data-k="${key}" inputmode="decimal">`}</label>`;
  }

  // The whole script, in the order it is spoken. A sentence can run across photos, so the words are joined per group.
  function reading() {
    return script.groups.map(g => {
      const text = g.images.map(i => script.passages[i.n] || '').filter(Boolean).join(' ');
      return text ? `<p>${esc(text)}</p>` : '';
    }).join('');
  }

  // Made once. The voice and music pickers, and the format choice, are the page's own, moved into place.
  function build() {
    const box = document.createElement('div');
    box.id = 'uxvNarration'; box.className = 'uxv-narration';
    box.innerHTML = `<div id="uxvIntake" class="uxv-cols">
        <div><p class="uxv-how">Paste the MLS public remarks and your agent notes, and check the property details. Details from your listing are filled in; add any that are blank.</p>
          <div class="uxv-intake">${field('mls', 'MLS public remarks', 7)}${field('notes', 'Agent notes', 7)}
            ${field('beds', 'Beds')}${field('baths', 'Baths')}${field('sqft', 'Square feet')}${field('yearBuilt', 'Year built')}</div></div>
        <div><fieldset class="uxv-yesno"><legend>Narration</legend>
            <label><input type="checkbox" data-narrate="yes"> Yes</label><label><input type="checkbox" data-narrate="no"> No</label></fieldset>
          <div id="uxvVoice" class="uxv-audio-pick"><div class="eyebrow">Voice narration</div></div>
          <div id="uxvMusic" class="uxv-audio-pick"><div class="eyebrow">Background music</div></div>
          <div id="uxvGo" class="uxv-go"></div></div></div>
      <div id="uxvScriptView" hidden></div>
      <div id="uxvFormat" class="uxv-format"><div class="eyebrow">Output format</div></div>`;
    const step = $('stepMotion'), audio = $('musicSelect').parentElement, heading = step.querySelector('.divider-label');
    step.insertBefore(box, heading);
    const voiceSelect = $('narrationSelect'), musicSelect = $('musicSelect');
    $('uxvVoice').append(voiceSelect, $('narrationNote'));
    $('uxvMusic').append(musicSelect);
    $('uxvFormat').append($('formatRow'), $('formatNote'));
    heading.classList.add('uxv-gone');                        // "Output format" and "Audio" headings, and the emptied block
    audio.previousElementSibling.classList.add('uxv-gone');
    audio.classList.add('uxv-gone');
    // "input" fires ahead of the page's own "change" handler, so the answer is held before anything reads it.
    voiceSelect.addEventListener('input', () => { voice = voiceSelect.value; message = ''; });
    musicSelect.addEventListener('input', () => { music = musicSelect.value; message = ''; });
    box.querySelectorAll('[data-k]').forEach(el => { el.oninput = () => { if (intake && FIELDS.includes(el.dataset.k)) { intake[el.dataset.k] = el.value; keepDraft(); if (message) { message = ''; draw(); } } }; });
    box.querySelectorAll('[data-narrate]').forEach(el => { el.onchange = () => { narrate = el.checked ? el.dataset.narrate : ''; message = ''; editing = null; view = 'intake'; root.updateAudioSelection(); }; });
    load();
    return box;
  }

  function fill() {
    const box = $('uxvNarration');
    if (box && intake) box.querySelectorAll('[data-k]').forEach(el => { if (el !== document.activeElement) el.value = intake[el.dataset.k] || ''; });
  }

  // Hold the page's audio settings to what the subscriber answered, and open format and Review Cost when ready.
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
    $('narrationNote').textContent = `First script included; a new one is ${rewriteImages} Images. Narration: free the first time, then ${NARRATION_IMAGE_COST} Images per video.`;
    box.querySelectorAll('[data-narrate]').forEach(el => { el.checked = el.dataset.narrate === narrate; });
    $('uxvVoice').hidden = narrate !== 'yes';
    $('uxvMusic').hidden = !narrate;
    const ready = !!music && (narrate === 'no' || (narrate === 'yes' && !!voice && !!script && !busy && view !== 'intake'));
    $('stepMotion').dataset.audio = ready ? 'ready' : 'open';
  }

  function show(next) { view = next; editing = null; message = ''; gate(); draw(); root.scrollTo(0, 0); }

  function draw() {
    const box = $('uxvNarration');
    if (!box) return;
    const on = narrate === 'yes';
    if (!on || !script) view = 'intake';
    const changed = script && groups && shape(groups) !== shape(script.groups);
    const again = `<div class="uxv-again"><button type="button" id="uxvScriptWrite" ${busy || !voice || !music ? 'disabled' : ''}>${busy ? 'Writing…' : `Write it again · ${rewriteImages} Images`}</button><small>Last resort. Replaces the script and your edits.</small></div>`;
    const note = message ? `<span class="uxv-error" role="alert">${esc(message)}</span>` : '';
    $('stepMotion').dataset.script = view === 'intake' ? '' : '1';
    $('uxvIntake').hidden = view !== 'intake';
    $('uxvScriptView').hidden = view === 'intake';
    let head = '';
    if (view === 'read') {
      head = `<div class="uxv-viewbar"><b>Your script</b><span><button type="button" class="uxv-btn" data-view="intake">← Details &amp; audio</button><button type="button" class="btn btn-primary" data-view="board">Storyboard →</button></span></div>
        <div class="uxv-read">${reading()}</div>`;
    } else if (view === 'board') {
      head = `<div class="uxv-viewbar"><div class="uxv-groups">${script.groups.map((g, i) => `<button type="button" class="uxv-btn${i === at ? ' is-on' : ''}" data-g="${i}" aria-pressed="${i === at}">${esc(g.closing ? 'Closing' : title(g.key || `Group ${g.number}`))}</button>`).join('')}</div><span><button type="button" class="uxv-btn" data-view="read">← Full script</button></span></div>${board()}`;
    }
    $('uxvScriptView').innerHTML = view === 'intake' ? '' : `${changed ? '<p class="uxv-note">The photos or motions changed since this script was written. Write it again to match.</p>' : ''}${head}
      <div class="uxv-viewfoot">${again}<span class="uxv-state">${busy ? 'Writing the script. This takes 3 to 4 minutes.' : `${view === 'board' ? 'Tap any sentence to edit it, free. ' : ''}The finished video does not speak this script yet.`}</span>${note}</div>`;
    const status = message || (!on ? '' : busy ? 'Writing the script. This takes 3 to 4 minutes.' : 'The finished video does not speak this script yet.');
    $('uxvGo').innerHTML = view !== 'intake' ? '' : `${status ? `<span class="${message ? 'uxv-error' : 'uxv-state'}" role="${message ? 'alert' : 'status'}">${esc(status)}</span>` : ''}${!on ? '' : script
      ? `<button type="button" class="btn btn-primary" data-view="read" ${!voice || !music ? 'disabled' : ''}>Open the script →</button>`
      : `<button type="button" class="btn btn-primary" id="uxvScriptWrite" ${busy || !voice || !music ? 'disabled' : ''}>${busy ? 'Writing…' : 'Generate script'}</button>`}`;
    box.querySelectorAll('[data-view]').forEach(b => { b.onclick = () => show(b.dataset.view); });
    box.querySelectorAll('[data-g]').forEach(b => { b.onclick = () => { at = Number(b.dataset.g); editing = null; draw(); }; });
    if ($('uxvScriptWrite')) $('uxvScriptWrite').onclick = write;
    box.querySelectorAll('[data-s]').forEach(el => {
      const pick = () => { if (busy) return; const s = script.sentences[el.dataset.s]; editing = { id: el.dataset.s, text: s.text, note: '' }; draw(); const t = $('uxvSentence'); if (t) { t.focus(); t.scrollIntoView({ block: 'nearest' }); } };
      el.onclick = pick;
      el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
    });
    if ($('uxvSentence')) {
      $('uxvSentence').oninput = e => {
        editing.text = e.target.value; editing.note = '';
        const s = script.sentences[editing.id], bad = problem(s.original, editing.text), count = $('uxvCount');
        count.textContent = bad || `${words(editing.text)} words (written with ${words(s.original)})`;
        count.classList.toggle('uxv-over', !!bad);
        $('uxvSave').disabled = !!bad;
      };
      $('uxvSave').onclick = () => save(editing.text);
      $('uxvCancel').onclick = () => { editing = null; draw(); };
      if ($('uxvRestore')) $('uxvRestore').onclick = () => save(null);
    }
  }

  // Called whenever Format & audio is drawn or a picker changes. Only the demo layer shows any of this.
  function sync() {
    if (!document.body.classList.contains('uxv') || !$('narrationSelect') || !$('musicSelect')) return;
    const step = $('stepMotion');
    if (!$('uxvNarration')) { if (step.dataset.view !== 'format') return; build(); }
    gate(); draw();
    if (step.dataset.view === 'format' && narrate === 'yes') replan();
  }

  root.uxvWriter = { sync, scenes };
})(window);

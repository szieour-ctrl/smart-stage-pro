/* ssp-writer.js — listing video script, stage 1 (demo account): intake, then the script laid out scene by scene.
 * Opened from Format & audio when a narration voice is chosen. It reads the video as it stands and changes nothing in it.
 * The server repeats the account check, works out the word limits and holds the writer prompt. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FIELDS = ['mls', 'notes', 'beds', 'baths', 'sqft', 'yearBuilt'];
  let intake = null, groups = null, script = null, jobId = '', busy = false, message = '', listing = null, rewriteImages = 3;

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

  async function open() {
    if ($('uxvScript')) return;
    const box = document.createElement('div');
    box.id = 'uxvScript'; box.className = 'uxv-script';
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Narration script');
    document.body.appendChild(box);
    document.body.classList.add('uxv-writing');
    message = ''; groups = null;
    const saved = readDraft() || {};
    intake = { mls: saved.mls || '', notes: saved.notes || '', address: '', beds: saved.beds || '', baths: saved.baths || '', sqft: saved.sqft || '', yearBuilt: saved.yearBuilt || '' };
    draw();
    const found = await loadListing();
    intake.address = found.address || '';
    ['beds', 'baths', 'sqft', 'yearBuilt'].forEach(k => { if (!intake[k] && found[k] != null) intake[k] = String(found[k]); });
    try {
      if (!jobId) {
        const last = await call({ action: 'latest', listingId: REAL_LISTING_ID });
        rewriteImages = last.rewriteImages || rewriteImages;
        if (last.status === 'done') {
          script = last;
          ['mls', 'notes'].forEach(k => { if (!intake[k]) intake[k] = (last.intake || {})[k] || ''; });
        }
      }
      groups = (await call({ action: 'plan', listingId: REAL_LISTING_ID, scenes: scenes() })).groups;
    } catch (e) { message = e.message; }
    draw();
  }

  function close() {
    const box = $('uxvScript');
    if (box) box.remove();
    document.body.classList.remove('uxv-writing');
  }

  async function write() {
    if (busy) return;
    if (!intake.mls.trim() && !intake.notes.trim()) { message = 'Paste the MLS remarks or add your notes first.'; return draw(); }
    if (frames.some(f => !f.realUrl)) { message = 'A photo is still uploading. Try again in a moment.'; return draw(); }
    busy = true; message = ''; draw();
    try {
      const started = await call({ action: 'write', listingId: REAL_LISTING_ID, scenes: scenes(), intake, acceptCharge: script ? rewriteImages : 0 });
      jobId = started.jobId; groups = started.groups; draw();
      const until = Date.now() + 13 * 60 * 1000;
      for (;;) {
        if (Date.now() > until) throw new Error('The writer is taking too long. Open this screen again in a few minutes.');
        await new Promise(r => setTimeout(r, 5000));
        let job;
        try { job = await call({ action: 'status', jobId }); } catch (e) { continue; }   // a dropped check is not a failed script
        if (job.status === 'done') { script = job; break; }
        if (job.status === 'error') throw new Error((job.error || 'The writer could not finish.') + (job.refunded ? ` Your ${rewriteImages} Images were returned.` : ''));
      }
    } catch (e) {
      message = e.message;
      // If a script exists that this screen had not loaded, show it, so the button shows the price.
      if (!script) { try { const last = await call({ action: 'latest', listingId: REAL_LISTING_ID }); if (last.status === 'done') script = last; } catch (x) { /* the message stands */ } }
    }
    busy = false; jobId = ''; draw();
  }

  const title = key => key.replace(/^exterior /, 'Exterior ').replace(/^./, c => c.toUpperCase());
  const shape = list => JSON.stringify((list || []).map(g => [g.maxWords, g.images.map(i => i.n)]));
  // The photo a saved script's image number was written for, even if the video has been reordered since.
  function photo(n) {
    const wanted = script && script.photos && script.photos[n - 1];
    return (wanted && frames.find(f => pathOf(f.realUrl) === wanted)) || frames[n - 1];
  }

  function board() {
    const list = script ? script.groups : groups;
    if (!list) return '<p class="uxv-state">Reading the video…</p>';
    return list.map(g => {
      const said = script ? g.images.reduce((a, i) => a + words(script.passages[i.n] || ''), 0) : null;
      const tiles = g.images.map(i => {
        const f = photo(i.n), line = script ? script.passages[i.n] : '';
        return `<figure class="uxv-shot">${f ? `<img src="${esc(f.dataUrl || f.realUrl)}" alt="">` : ''}
          <figcaption><b>Image ${i.n}</b> · ${i.seconds} s${i.hero ? ' · Hero Shot' : ''}${g.images.length > 1 ? ` · from word ${i.startWord}` : ''}</figcaption>
          ${script ? `<p>${line ? esc(line) : '<em>No words over this photo</em>'}</p>` : ''}</figure>`;
      }).join('');
      return `<section class="uxv-group"><h3>${g.closing ? 'Closing' : `Group ${g.number}`} · ${esc(title(g.key || ''))}
        <span class="${said > g.maxWords ? 'uxv-over' : ''}">${g.seconds} s · ${script ? `${said} of ` : 'up to '}${g.maxWords} words</span></h3><div class="uxv-shots">${tiles}</div></section>`;
    }).join('');
  }

  function field(key, label, rows) {
    return `<label class="uxv-field${rows ? ' uxv-wide' : ''}"><span>${label}</span>${rows
      ? `<textarea data-k="${key}" rows="${rows}">${esc(intake[key])}</textarea>`
      : `<input data-k="${key}" inputmode="decimal" value="${esc(intake[key])}">`}</label>`;
  }

  function draw() {
    const box = $('uxvScript');
    if (!box) return;
    const top = box.querySelector('.uxv-script-body'), at = top ? top.scrollTop : 0;
    const changed = script && groups && shape(groups) !== shape(script.groups);
    box.innerHTML = `<div class="uxv-script-panel">
      <header><div><b>Narration script</b><span>${esc(intake.address)}</span></div><button type="button" class="uxv-btn" id="uxvScriptClose">Done</button></header>
      <div class="uxv-script-body">
        <div class="uxv-intake">${field('mls', 'MLS public remarks', 7)}${field('notes', 'Your notes', 7)}
          ${field('beds', 'Beds')}${field('baths', 'Baths')}${field('sqft', 'Square feet')}${field('yearBuilt', 'Year built')}</div>
        ${changed ? '<p class="uxv-note">The photos or motions changed since this script was written. Write it again to match.</p>' : ''}
        ${board()}
        ${script && script.answer ? `<details class="uxv-answer"><summary>Writer's full notes: strategy and editorial audit</summary><pre>${esc(script.answer)}</pre></details>` : ''}
      </div>
      <footer><span class="${message ? 'uxv-error' : 'uxv-state'}" role="${message ? 'alert' : 'status'}">${esc(message || (busy
        ? 'Writing the script. This takes 3 to 4 minutes.' : `${script ? '' : `A rewrite later costs ${rewriteImages} Images. `}The finished video does not speak this script yet.`))}</span>
        <button type="button" class="btn btn-primary" id="uxvScriptWrite" ${busy || !groups ? 'disabled' : ''}>${busy ? 'Writing…' : script ? `Write it again · ${rewriteImages} Images` : 'Write the script'}</button></footer></div>`;
    box.querySelector('.uxv-script-body').scrollTop = at;
    $('uxvScriptClose').onclick = close;
    $('uxvScriptWrite').onclick = write;
    box.querySelectorAll('[data-k]').forEach(el => { el.oninput = () => { if (FIELDS.includes(el.dataset.k)) { intake[el.dataset.k] = el.value; keepDraft(); } }; });
  }

  // The button on Format & audio, present only with the demo layer and a voice chosen.
  function sync() {
    const note = $('narrationNote');
    if (!note) return;
    let button = $('uxvScriptOpen');
    if (!button) {
      button = document.createElement('button');
      button.type = 'button'; button.id = 'uxvScriptOpen'; button.className = 'uxv-btn uxv-script-open';
      button.textContent = 'Narration script: open the storyboard';
      button.onclick = open;
      note.insertAdjacentElement('afterend', button);
    }
    button.hidden = !(document.body.classList.contains('uxv') && $('narrationSelect') && $('narrationSelect').value);
  }

  root.uxvWriter = { open, close, sync, scenes };
})(window);

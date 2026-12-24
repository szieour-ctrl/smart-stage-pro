/* ssp-drafts.js — UX-001 Phase 3. Keeps the unfinished work of a listing for seven days, so leaving and coming back loses nothing.
 * Saves after each completed step; never starts a generation or a charge. Images go straight to private storage, addressed by content.
 * Active only where the UX switch is on. If the server is not ready it does nothing. */
(function (root) {
  'use strict';
  const FIELDS = ['originals', 'rooms', 'intake', 'anchorRoomId', 'stagingDNA', 'anchorImageUrl', 'openPlanRoomId', 'openPlanStrategy', 'floorplanRoomMap', 'photoRoomMap', 'complianceUrl'];
  const BIG = 2000;
  let version = {}, lastSig = {}, timer = null, saving = null, stopped = {}, ready = true, dirty = false, restoring = false;
  const hashes = new Map(); // payload fingerprint -> {sha, bytes}

  const active = () => !!(root.document && document.body && document.body.classList.contains('ux-on'));
  const listingId = () => (!SESSION.isProspecting && SESSION.listingId) || null;
  const hasWork = () => !!(SESSION.originals.length || SESSION.rooms.length);
  // A step in flight is saved when it finishes, never half-way.
  function idle() {
    return !SESSION.rooms.some(r => r.status === 'processing' || r.status === 'prompt-review' || r.presetStatus === 'processing' || r.finalStatus === 'generating'
      || Object.values(r.extSelections || {}).some(e => e.status === 'processing' || e.presetStatus === 'processing' || e.finalStatus === 'generating')
      || Object.values(r.heroDetailShots || {}).some(h => /processing/.test(h.status || '')));
  }
  const dataUrl = /^data:[a-z]+\/[a-z0-9.+-]+;base64,/i;
  function payload(s) {
    if (s.length <= BIG) return null;
    const m = s.match(dataUrl), body = m ? s.slice(m[0].length) : s;
    return /^[A-Za-z0-9+/]+={0,2}$/.test(body) ? { prefix: m ? m[0] : '', body } : null;
  }
  const fingerprint = b => `${b.length}:${b.slice(0, 48)}:${b.slice(b.length >> 1, (b.length >> 1) + 48)}:${b.slice(-48)}`;
  const bytesOf = b => { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const hex = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');

  // Replaces every image in the state with a reference and returns the images separately.
  async function pack(state) {
    const files = new Map();
    async function walk(v) {
      if (typeof v === 'string') {
        const p = payload(v);
        if (!p) return v;
        const f = fingerprint(p.body);
        let h = hashes.get(f);
        if (!h) { const u = bytesOf(p.body); h = { sha: hex(await crypto.subtle.digest('SHA-256', u)), bytes: u.length }; hashes.set(f, h); }
        files.set(h.sha, { sha: h.sha, bytes: h.bytes, body: p.body });
        return p.prefix ? { $blob: h.sha, p: p.prefix } : { $blob: h.sha };
      }
      if (Array.isArray(v)) { const out = []; for (const x of v) out.push(await walk(x)); return out; }
      if (v && typeof v === 'object') { const out = {}; for (const k of Object.keys(v)) if (typeof v[k] !== 'function') out[k] = await walk(v[k]); return out; }
      return v;
    }
    return { state: await walk(state), files };
  }
  function unpack(v, images) {
    if (Array.isArray(v)) return v.map(x => unpack(x, images));
    if (v && typeof v === 'object') {
      if (typeof v.$blob === 'string') { const b = images[v.$blob]; if (b == null) throw new Error('missing image'); return (v.p || '') + b; }
      const out = {}; for (const k of Object.keys(v)) out[k] = unpack(v[k], images); return out;
    }
    return v;
  }
  // Anything that was still running when it was saved comes back as its last finished state.
  function settle(state) {
    (state.rooms || []).forEach(r => {
      if (r.status === 'processing' || r.status === 'prompt-review') r.status = r.stagedBase64 || r.declutteredBase64 ? 'done' : 'pending';
      [r, ...Object.values(r.extSelections || {})].forEach(t => {
        if (t.presetStatus === 'processing') t.presetStatus = t.presetCleanBase64 ? 'done' : null;
        if (t.finalStatus === 'generating') t.finalStatus = null;
        if (t.complianceAttachStatus === 'pending') t.complianceAttachStatus = 'unconfirmed'; // no Retry: it could add a second entry
      });
      r.promptStatus = null;
    });
    return state;
  }
  const snapshot = () => Object.fromEntries(FIELDS.map(f => [f, SESSION[f]]));
  function signature() {
    return JSON.stringify(snapshot(), (k, v) => (typeof v === 'string' && v.length > BIG ? `${v.length}:${v.slice(-24)}` : v));
  }

  async function call(body) {
    const token = readStoredSessionDirect()?.access_token;
    const res = await fetch('/.netlify/functions/session-draft', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 501 || res.status === 403) ready = false;
    return { ok: res.ok, status: res.status, data };
  }

  async function save() {
    if (saving) return saving;
    const id = listingId();
    if (!active() || !ready || restoring || !id || stopped[id] || !hasWork()) return;
    if (!idle()) return;
    const sig = signature();
    if (sig === lastSig[id]) { dirty = false; return; }
    saving = (async () => {
      try {
        if (version[id] === undefined) { // never overwrite a draft this tab has not seen
          const r = await call({ action: 'load', listingId: id });
          if (!r.ok) return;
          if (r.data.draft) { stopped[id] = true; showToast('This listing already has a saved session. Reopen the listing to continue from it.', ''); return; }
          version[id] = r.data.version || 0;
        }
        const { state, files } = await pack(snapshot());
        const list = [...files.values()];
        const begun = await call({ action: 'begin', listingId: id, files: list.map(f => ({ sha: f.sha, bytes: f.bytes })) });
        if (!begun.ok) return;
        for (const u of begun.data.uploads) {
          const f = files.get(u.sha);
          const put = await fetch(u.url, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'x-amz-checksum-sha256': btoa(String.fromCharCode(...u.sha.match(/../g).map(h => parseInt(h, 16)))) }, body: bytesOf(f.body) });
          if (!put.ok) return;
        }
        if (listingId() !== id) return;
        const r = await call({ action: 'save', listingId: id, state, files: list.map(f => f.sha), version: version[id] });
        if (r.ok) { version[id] = r.data.version; lastSig[id] = sig; dirty = false; }
        else if (r.data.code === 'stale') { stopped[id] = true; showToast('This listing was saved from another tab or device. Reload to continue from that copy.', 'error'); }
      } catch (e) { console.warn('[drafts] not saved:', e.message); }
    })().finally(() => { saving = null; });
    return saving;
  }
  function changed() {
    if (!active() || !ready || restoring) return;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(save, 2500);
  }

  // Called when a listing is opened with nothing in the tab. Returns true when a session was restored.
  async function resume() {
    const id = listingId();
    if (!active() || !ready || !id || hasWork()) return false;
    restoring = true;
    try {
      const r = await call({ action: 'load', listingId: id });
      if (!r.ok) return false;
      version[id] = r.data.version || 0; stopped[id] = false;
      if (!r.data.draft) return false;
      showToast('Restoring your saved session…', '');
      const images = {};
      await Promise.all(Object.entries(r.data.files).map(async ([sha, url]) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error('image ' + res.status);
        const u = new Uint8Array(await res.arrayBuffer());
        let s = '';
        for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        images[sha] = btoa(s);
      }));
      const state = settle(unpack(r.data.draft, images));
      if (listingId() !== id || hasWork()) return false; // the subscriber moved on while it loaded
      FIELDS.forEach(f => { if (state[f] !== undefined) SESSION[f] = state[f]; });
      SESSION.originals.forEach(o => renderThumb(o));
      updateUploadUI();
      lastSig[id] = signature();
      const when = new Date(r.data.updatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      showToast(`Your session saved ${when} is back. Unfinished drafts are kept for 7 days.`, 'success');
      return true;
    } catch (e) {
      console.warn('[drafts] not restored:', e.message);
      stopped[id] = true; // keep the saved copy rather than writing over it
      showToast('Your saved session could not be loaded. It has been kept; reload to try again.', 'error');
      return false;
    } finally { restoring = false; }
  }
  async function discard() {
    const id = listingId();
    clearTimeout(timer);
    if (saving) await saving;
    if (!active() || !ready || !id) return;
    await call({ action: 'discard', listingId: id }).catch(() => {});
    delete version[id]; delete lastSig[id]; delete stopped[id]; dirty = false;
  }
  function reset() { clearTimeout(timer); version = {}; lastSig = {}; stopped = {}; ready = true; dirty = false; hashes.clear(); }

  if (root.addEventListener && root.document) {
    root.setInterval(() => { if (active() && hasWork() && typeof SESSION !== 'undefined') save(); }, 15000);
    root.addEventListener('beforeunload', e => { if (active() && ready && dirty && listingId() && hasWork()) { e.preventDefault(); e.returnValue = ''; } });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
  }
  root.sspDrafts = { changed, save, resume, discard, reset, pack, unpack, settle };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.sspDrafts;
})(typeof window !== 'undefined' ? window : globalThis);

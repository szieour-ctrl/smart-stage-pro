/* ssp-draft.js — keeps the video being built (demo account): photos and their order, groups, motions, lengths, choices and
 * the step. Saved to the listing as it changes and put back after a reload, so the saved script still matches its photos.
 * It starts only with the new video screens (ssp-video.js) and saves nothing until the saved copy has been read. */
(function (root) {
  'use strict';
  const LEFT_OUT = ['syncChain', 'uploadStatus'];
  let started = false, ready = false, last = '', sending = false;

  const inline = v => typeof v === 'string' && v.startsWith('data:');
  const pathOf = u => String(u || '').split('?')[0];
  const signature = s => JSON.stringify(s, (k, v) => (typeof v === 'string' && /^https?:/.test(v) ? pathOf(v) : v));

  function snapshot() {
    // A photo still uploading has no address to come back to; it is saved once it has one.
    const kept = frames.filter(f => f.realUrl).map(f => Object.fromEntries(Object.entries(f).filter(([k, v]) => !LEFT_OUT.includes(k) && !inline(v))));
    return { v: 1, frames: kept, frameIdCounter, plan: autoSelectPlan ? [...autoSelectPlan] : null, planSig: lastAutoSelectFrameSig,
      planFailed: !!root._autoSelectFailed, formats: root._selectedFormats || null,
      screens: root.sspVideo.snapshot(), choices: root.uxvWriter ? root.uxvWriter.choices() : null };
  }

  const galleryLoaded = () => (document.getElementById('galleryLoading') || {}).style?.display === 'none';
  function untilGallery() {
    return new Promise(done => {
      const until = Date.now() + 30000;
      (function look() { if (galleryLoaded()) return done(true); if (Date.now() > until) return done(false); setTimeout(look, 200); })();
    });
  }

  // Photo addresses are signed and expire, so each one is taken again from the listing's photos as they load today.
  function current(f) {
    const id = f.galleryId || f.externalPhotoId;
    if (!id) return f;
    const item = [...galleryStagedFrames, ...galleryExternalFrames, ...galleryInventoryFrames].find(x => x.id === id);
    if (!item) return null;                                      // the photo is no longer on the listing
    const urls = [item.stagedUrl, item.imageUrl, item.originalUrl].filter(Boolean);
    const fresh = old => (old ? urls.find(u => pathOf(u) === pathOf(old)) || old : old);
    const shown = fresh(f.realUrl);
    return { ...f, realUrl: shown, dataUrl: shown, beforeUrl: fresh(f.beforeUrl) };
  }

  function restore(saved) {
    if (!saved || saved.v !== 1 || !Array.isArray(saved.frames) || !saved.frames.length || frames.length) return;
    const back = saved.frames.map(f => current({ ...f, dataUrl: f.dataUrl || f.realUrl })).filter(Boolean);
    const lost = saved.frames.length - back.length;
    frames = back;
    frameIdCounter = Math.max(frameIdCounter, saved.frameIdCounter || 0, ...back.map(f => f.id));
    back.forEach(f => { if (f.galleryId) gallerySelectedIds.add(f.galleryId); });
    autoSelectPlan = saved.plan ? new Map(saved.plan) : null;
    lastAutoSelectFrameSig = saved.planSig || null;
    root._autoSelectFailed = !!saved.planFailed;
    if (saved.formats && !root._currentJobId) root._selectedFormats = saved.formats;
    if (root.uxvWriter && saved.choices) root.uxvWriter.choices(saved.choices);
    const onResult = !document.getElementById('resultPanel').classList.contains('hidden');
    root.sspVideo.restore(saved.screens || {}, !onResult);
    if (lost) alert(`${lost} photo${lost === 1 ? ' is' : 's are'} no longer on this listing and ${lost === 1 ? 'was' : 'were'} left out.`);
    if (root.uxvWriter) root.uxvWriter.sync();
  }

  async function call(body, keepalive) {
    const res = await fetch('/.netlify/functions/writer', { method: 'POST', keepalive: !!keepalive,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + reelAccessToken() }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error('builder state ' + res.status);
    return res.json();
  }

  async function save(leaving) {
    if (!ready || (sending && !leaving)) return;
    const state = snapshot(), now = signature(state);
    if (now === last) return;
    sending = true;
    try { await call({ action: 'builder_save', listingId: REAL_LISTING_ID, state }, leaving); last = now; }
    catch (e) { console.warn(e.message); }
    sending = false;
  }

  async function start() {
    if (started || !REAL_LISTING_ID) return;
    started = true;
    // If the saved copy or the photos cannot be read, nothing is written over it.
    let saved;
    try { saved = (await call({ action: 'builder_load', listingId: REAL_LISTING_ID })).state; } catch (e) { console.warn(e.message); return; }
    if (!(await untilGallery())) return;
    restore(saved);
    last = signature(snapshot());
    ready = true;
    root.setInterval(() => save(false), 1500);
    root.addEventListener('pagehide', () => save(true));
  }

  root.sspDraft = { start, save, snapshot, restore };
})(window);

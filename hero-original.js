// hero-original.js — keeps the originating photograph with every new Hero Shot composition (forward-looking; Dec 26, 2026).
// The root original is the camera photograph. Smart Correct overwrites the working photo used for staging, so a copy of the
// camera original is kept beside it and Hero Shots always refer to that one. The crop source stays the immediate source.
(function (root) {
  const ready = new WeakMap();   // uploads in flight in this page; never saved with a session
  const urls = new Map();        // originalRef -> published original URL, for recovered purchases
  const thenable = (p) => !!p && typeof p.then === 'function';
  const bytesOf = (b64) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const mimeOf = (b64, mime) => b64.startsWith('/9j/') ? 'image/jpeg' : b64.startsWith('iVBOR') ? 'image/png' : b64.startsWith('UklGR') ? 'image/webp' : (mime || 'image/jpeg');
  const later = (ms) => new Promise((r) => setTimeout(r, ms));

  const rootOf = (orig) => (orig && (orig.rootPhoto || orig)) || null;
  // Call before the working photo is replaced. The first copy wins: it is the camera original.
  function keepRoot(orig) {
    if (!orig || orig.rootPhoto || !orig.base64) return;
    orig.rootPhoto = { base64: orig.base64, mimeType: orig.mimeType || null, name: orig.name, savedAssetId: orig.savedAssetId || null,
      sourceSha: orig.sourceSha || null, originalUrl: orig.originalUrl || null, savePromise: orig.savePromise || null };
  }

  async function publish(base64, mimeType, projectId, roomName) {
    const c = await root.compressImageForUpload(base64, mimeOf(base64, mimeType), 3000, 4000);
    const r = await fetch('/.netlify/functions/upload-original', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: c.base64, mimeType: c.mimeType, projectId, roomName }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.publicUrl) throw new Error(d.error || 'original upload failed (' + r.status + ')');
    return d.publicUrl;
  }
  // The public copy shown on the compliance page, uploaded once. Returns null on failure; the caller then leaves compliance incomplete.
  async function ensureUrl(photo, projectId, roomName) {
    if (!photo) return null;
    if (photo.originalUrl) return photo.originalUrl;
    if (!photo.base64 || !projectId) return null;
    try { photo.originalUrl = await publish(photo.base64, photo.mimeType, projectId, roomName); }
    catch (e) { console.error('Hero Shot original not uploaded:', e.message); return null; }
    return photo.originalUrl;
  }

  // Before a composition is ordered: a private copy of the original, so a purchase made after the page is closed can still show it.
  async function privateCopy(photo) {
    const c = await root.compressImageForUpload(photo.base64, mimeOf(photo.base64, photo.mimeType), 3000, 4000);
    const data = bytesOf(c.base64);
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const r = await root.HeroSub.post('original_upload', { sha, bytes: data.length });
    if (!r.ok) throw new Error('original copy refused');
    if (!r.data.exists) { const put = await fetch(r.data.url, { method: 'PUT', headers: r.data.headers, body: data }); if (!put.ok) throw new Error('original copy not stored'); }
    photo.originalRef = sha;
  }
  async function prepare(orig) {
    const photo = rootOf(orig); if (!photo) return;
    // A listing save that has only just started records its reference within moments; the upload itself is not waited for.
    for (let i = 0; i < 25 && thenable(photo.savePromise) && !photo.savedAssetId && !photo.sourceSha; i++) await later(200);
    if (photo.savedAssetId || photo.originalUrl || photo.originalRef || !photo.base64) return;
    let run = ready.get(photo);
    if (!run) { run = privateCopy(photo).catch((e) => { console.warn('Hero Shot original copy:', e.message); ready.delete(photo); }); ready.set(photo, run); }
    await Promise.race([run, later(20000)]);
  }

  // Recorded with each new composition. sourceClean is the exact image being cropped (the immediate source).
  function context(orig, sourceClean) {
    const photo = rootOf(orig); if (!photo) return {};
    return { lineage: 1, originalUrl: photo.originalUrl || null, originalAssetId: photo.savedAssetId || null, originalSha: photo.sourceSha || null,
      originalRef: photo.originalRef || null, parentIsOriginal: !!sourceClean && sourceClean === photo.base64 };
  }

  // A recovered purchase: publish the private copy recorded with the composition. Only the recorded original can be fetched.
  async function recoveredUrl(ctx, cropId, projectId, roomName) {
    if (!ctx || !ctx.lineage || !ctx.originalRef || !cropId || !projectId) return null;
    if (urls.has(ctx.originalRef)) return urls.get(ctx.originalRef);
    try {
      const r = await root.HeroSub.post('original', { cropId });
      if (!r.ok) return null;
      const got = await fetch(r.data.url); if (!got.ok) return null;
      const u = new Uint8Array(await got.arrayBuffer()); let bin = '';
      for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      const url = await publish(btoa(bin), null, projectId, roomName);
      urls.set(ctx.originalRef, url); return url;
    } catch (e) { console.error('Recovered Hero Shot original not published:', e.message); return null; }
  }

  root.HeroOriginal = { rootOf, keepRoot, prepare, context, ensureUrl, recoveredUrl };
})(typeof window !== 'undefined' ? window : globalThis);

// hero-sub.js — the subscriber Hero Shots experience (Dec 17, 2026 UX release).
//   Select up to four compositions (crops) -> one credit per crop, reserved by the server -> Standard, Editorial Depth of Field and
//   Macro Depth of Field are rendered from identical crop bytes -> each crop settles on its own (charged, or the credit is restored)
//   -> the subscriber compares drafts per composition and buys a finished photograph per draft (1 credit each).
// Pricing, authorisation, settlement and refunds are decided by the server (hero-order.js, Postgres functions). This file never
// computes what is owed; it shows what the server says. Administrators keep the older tools in index.html.
(function (root) {
  'use strict';
  const PRICING_VERSION = '2026-12-17c';
  const MAX_SEL = 4;
  const STYLES = ['standard', 'editorial_dof', 'fixture_macro'];
  const LABEL = { standard: 'Standard', editorial_dof: 'Editorial Depth of Field', fixture_macro: 'Macro Depth of Field' };
  const BLURB = { standard: 'Clarity throughout', editorial_dof: 'Soft background', fixture_macro: 'Strong subject separation' };
  const SHORTNAME = { standard: 'Standard', editorial_dof: 'Editorial', fixture_macro: 'Macro' };
  const FINAL_CREDITS = 1;
  // Mirrors lib/hero-credit-rules.js (HERO_MIN_DRAFTS_TO_CHARGE, HERO_RETENTION_DAYS). The server decides; this only words the checkout terms.
  const MIN_DRAFTS = 2;
  const RETENTION_DAYS = 7;
  const TERMS = ['1 credit per crop when at least ' + MIN_DRAFTS + ' different styles are delivered.', 'A missing style gets one retry when possible.',
    'Fewer than ' + MIN_DRAFTS + ' delivered? We restore the credit automatically. Any draft that did arrive stays available to buy.'];
  // Free style examples: three photographs of one subject, one per style (hosted with the other public SSP media).
  const SAMPLE_BASE = '/hero-style-previews';
  const SAMPLE = { standard: 'example-1-standard.jpg', editorial_dof: 'example-1-editorial.jpg', fixture_macro: 'example-1-macro.jpg' };
  const RECOVERED_ROOM = '__heroRecovered';

  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const rnd = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  // Drafts recovered from an earlier visit live in their own holder, so they never join the staging queue or its loops.
  const recoveredRoom = { id: RECOVERED_ROOM, roomName: 'Earlier Hero Shots', heroDetailShots: {}, heroGroups: {}, correctedOnly: false, recovered: true };
  const room = (id) => id === RECOVERED_ROOM ? recoveredRoom : SESSION.rooms.find(r => r.id === id);

  // ── Plain-language reasons for a missing style, from what the server confirmed. Unknown stays unknown. ──
  function missingText(style, m) {
    const n = SHORTNAME[style] || style;
    switch (m && m.cause) {
      case 'service_unavailable': return 'The image service was temporarily unavailable.';
      case 'save_failed': return 'We couldn\u2019t save your ' + n + ' draft.';
      case 'blocked': case 'invalid_input': return 'This style couldn\u2019t be generated for this photo.';
      case 'pending': return 'Still checking your ' + n + ' draft.';
      default: return 'We couldn\u2019t confirm why ' + n + ' was unavailable.';
    }
  }
  function causeOf(err) {
    if (!err) return 'unknown';
    if (err.heroCause) return err.heroCause;
    const m = String(err.message || '').toLowerCase(), s = Number(err.httpStatus) || Number((/\berror (\d{3})\b/.exec(m) || [])[1]) || 0;
    if (/oversized|too large|invalid.*image|unsupported image/.test(m) || s === 413) return 'invalid_input';
    if (/safety|policy|moderation|blocked|violat/.test(m)) return 'blocked';
    if (s === 429 || /rate.?limit|too many requests/.test(m)) return 'service_unavailable';
    if (/timed? ?out|timeout/.test(m)) return 'timeout';
    if (s >= 500 || /overloaded|temporar|unavailable|server_error|bad gateway|econnreset/.test(m)) return 'service_unavailable';
    if (/no image data|storage|blob|save/.test(m)) return 'save_failed';
    return 'unknown';
  }
  const retrySafe = (c) => c === 'service_unavailable' || c === 'timeout' || c === 'save_failed';

  // ── Styles (one injected sheet). 44px touch targets, sticky footer, 320px safe. ──
  function css() {
    if (document.getElementById('hs-style')) return;
    const st = document.createElement('style'); st.id = 'hs-style';
    st.textContent = `
.hs-overlay{position:fixed;inset:0;background:rgba(26,23,20,.62);z-index:10000;display:flex;align-items:center;justify-content:center;padding:0;font-family:inherit;color:#1f2420}
.hs-panel{background:#fff;width:100%;max-width:1040px;height:100dvh;max-height:100dvh;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box}
@media(min-width:760px){.hs-panel{height:auto;max-height:94vh;border-radius:16px;margin:0 16px}}
.hs-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:16px 16px 8px}
.hs-crumb{font-size:.72rem;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#7a5a1c}
.hs-title{font-size:1.45rem;font-weight:700;margin:2px 0 0;line-height:1.2}
.hs-x{min-width:44px;min-height:44px;border:1px solid #d9d2c4;border-radius:12px;background:#fff;font-size:1.2rem;cursor:pointer;color:#1f2420}
.hs-body{flex:1;overflow:auto;padding:0 16px 12px;-webkit-overflow-scrolling:touch}
.hs-sub{color:#555;font-size:.92rem;margin:0 0 10px}
.hs-foot{border-top:1px solid #e4ddd0;padding:10px 16px calc(12px + env(safe-area-inset-bottom));background:#fff;position:sticky;bottom:0}
.hs-btn{min-height:48px;border-radius:12px;border:1px solid #cfc7b6;background:#fff;font-weight:700;font-size:.95rem;padding:0 16px;cursor:pointer;color:#1f2420;font-family:inherit}
.hs-btn.primary{background:#dcb870;border-color:#dcb870}
.hs-btn[disabled]{opacity:.5;cursor:not-allowed}
.hs-btn:focus-visible,.hs-row button:focus-visible,.hs-x:focus-visible,.hs-opt:focus-visible,.hs-link:focus-visible{outline:3px solid #1b5fa8;outline-offset:2px}
.hs-link{background:none;border:none;color:#7a5a1c;font-weight:700;font-size:.9rem;min-height:44px;padding:0 4px;cursor:pointer;text-decoration:underline;font-family:inherit}
.hs-grid{display:grid;grid-template-columns:1fr;gap:12px}
@media(min-width:760px){.hs-grid{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:20px}}
.hs-img{position:relative;line-height:0}
.hs-img img{width:100%;display:block;border-radius:10px}
.hs-box{position:absolute;min-width:44px;min-height:44px;box-sizing:border-box;border:2px solid rgba(255,255,255,.95);cursor:pointer;background:transparent;padding:0;transition:opacity .15s}
.hs-box.sel{border:3px solid #f0b429;box-shadow:0 0 0 1px rgba(0,0,0,.35)}
.hs-box.dim{opacity:.3}
.hs-badge{position:absolute;top:-14px;left:-14px;min-width:28px;height:28px;border-radius:50%;background:#fff;color:#1f2420;font-weight:700;font-size:.85rem;display:flex;align-items:center;justify-content:center;border:2px solid #1f2420;line-height:1}
.hs-box.sel .hs-badge{background:#1b6b3a;color:#fff;border-color:#fff;min-width:44px;border-radius:14px;padding:0 6px}
.hs-box.sel .hs-badge::after{content:'\\2713';margin-left:3px;font-size:.95rem}
.hs-row .pick .ck{display:none;flex:0 0 auto;margin-left:auto;width:30px;height:30px;border-radius:50%;background:#1b6b3a;color:#fff;font-size:1.1rem;font-weight:800;align-items:center;justify-content:center}
.hs-row .pick[aria-checked=true] .ck{display:flex}
.hs-row .pick[aria-checked=true]{border-color:#1b6b3a;box-shadow:inset 0 0 0 1px #1b6b3a}
.hs-brand-foot{display:flex;gap:10px;flex-wrap:wrap}.hs-brand-foot .hs-btn{flex:1 1 180px;min-height:48px}
#hs-branding .hs-body p{margin:0 0 12px;line-height:1.5}
.hs-how{margin:10px 0 0;font-size:.9rem}.hs-how summary{cursor:pointer;font-weight:700;color:#7a5a1c;min-height:44px;display:flex;align-items:center}.hs-how .hs-terms{margin-top:0}
.hs-count{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0 14px;font-weight:700;margin:6px 0}
.hs-count>span:last-child{display:flex;flex-wrap:wrap;gap:0 10px}
.hs-row{margin-bottom:10px}
.hs-row .top{display:flex;gap:8px;align-items:stretch}
.hs-row .pick{flex:1;min-width:0;display:flex;align-items:center;gap:10px;min-height:56px;border:2px solid #d9d2c4;border-radius:12px;background:#fff;padding:6px 12px;cursor:pointer;text-align:left;font-size:1rem;font-weight:600;color:#1f2420;font-family:inherit;line-height:1.25}
.hs-row .pick .t{min-width:0;overflow-wrap:anywhere}
.hs-row .pick[aria-checked=true]{background:#faf4e8;border-color:#7a5a1c}
.hs-row .pick .n{min-width:30px;height:30px;border-radius:8px;border:2px solid #d9d2c4;display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0}
.hs-row .pick[aria-checked=true] .n{background:#e3c27d;border-color:#e3c27d}
.hs-row .adj{flex:0 0 auto;align-self:center;margin-left:auto;min-width:44px;min-height:56px;border:2px solid #cfc7b6;border-radius:12px;background:#fff;color:#5c4210;font-weight:700;font-size:.9rem;line-height:1.15;cursor:pointer;font-family:inherit;padding:0 14px;text-align:center}
@media(max-width:480px){.hs-row .adj{font-size:.8rem;padding:0 10px;max-width:96px}}
.hs-row .meta{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;margin:4px 4px 0 14px;font-size:.85rem;color:#555;line-height:1.35}
.hs-rec{display:inline-block;background:#1f2420;color:#fff;font-weight:700;font-size:.74rem;letter-spacing:.02em;border-radius:999px;padding:3px 10px}
.hs-exp{font-size:.85rem;color:#5c4210;font-weight:700;margin:0 0 8px}
.hs-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:#faf4e8;border:1px solid #e3c27d;border-radius:12px;padding:10px 14px;margin:10px 16px;color:#1f2420;font-size:.92rem}
.hs-bar b{font-weight:700}
.hs-row.active .pick{box-shadow:0 0 0 3px #1b5fa8}
.hs-terms{font-size:.88rem;color:#555;margin:8px 0 0;line-height:1.5}
.hs-msg{font-size:.85rem;color:#8a3b12;min-height:1.2em;margin:4px 0}
.hs-sum{font-weight:700;font-size:1.05rem}.hs-sub2{font-size:.85rem;color:#555;margin:2px 0 8px}
.hs-two{display:block}
@media(min-width:900px){
.hs-panel.wide{max-width:1320px}
.hs-two{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,3fr);gap:20px;align-items:start}
.hs-left .hs-stage{width:100%;max-width:calc((100dvh - 370px) * 1.5);margin:0 auto}
.hs-right .hs-h3{margin-top:0}
.hs-right .hs-opt{min-height:60px;margin-bottom:6px}
.hs-right .hs-opt .th{width:64px;height:44px}
}
.hs-stage{position:relative;background:#1a1714;border-radius:10px;overflow:hidden;line-height:0;aspect-ratio:3/2}
.hs-stage img{width:100%;height:100%;object-fit:contain;display:block}
.hs-dlimg{position:absolute;top:10px;left:10px;z-index:2;background:#1f2420;color:#fff;font-weight:700;font-size:.8rem;border:none;border-radius:8px;min-height:44px;padding:0 14px;cursor:pointer}
.hs-stage:has(.hs-dlimg) .hs-tag{top:auto;bottom:10px}
.hs-tag{position:absolute;top:10px;left:10px;background:#1f2420;color:#fff;font-weight:700;font-size:.8rem;padding:8px 14px;border-radius:8px;line-height:1}
.hs-fs{position:absolute;top:10px;right:10px;background:#1f2420;color:#fff;font-weight:700;font-size:.8rem;border:none;border-radius:8px;min-height:44px;min-width:44px;padding:0 14px;cursor:pointer}
.hs-h3{font-size:1.05rem;font-weight:700;margin:14px 0 8px}
.hs-opt{display:flex;gap:12px;align-items:center;width:100%;min-height:68px;border:2px solid #d9d2c4;border-radius:12px;background:#fff;padding:8px;margin-bottom:8px;cursor:pointer;text-align:left;font-family:inherit;color:#1f2420;box-sizing:border-box}
.hs-opt[aria-checked=true]{background:#faf4e8;border-color:#7a5a1c}
.hs-opt[aria-disabled=true]{cursor:default;background:#f6f4ef}
.hs-opt .th{width:76px;height:52px;border-radius:8px;background:#ece8df;flex-shrink:0;display:flex;align-items:center;justify-content:center;color:#555;font-weight:700;overflow:hidden}
.hs-opt .th img{width:100%;height:100%;object-fit:cover}
.hs-opt b{display:block;font-size:.98rem}.hs-opt span.s{display:block;font-size:.85rem;color:#555}
.hs-opt[aria-checked=true] span.s{color:#7a5a1c}
.hs-note{border-radius:10px;padding:10px 12px;margin:8px 0;font-size:.9rem;line-height:1.45}
.hs-note.amber{background:#fdf0dc;color:#5c4210}.hs-note.green{background:#e6f2ea;color:#1f5a38}.hs-note.grey{background:#efede8;color:#333}
.hs-note b{display:block;margin-bottom:2px}
.hs-nav{display:grid;grid-template-columns:1fr auto 1fr;gap:8px;align-items:center;margin-bottom:10px}
.hs-nav .mid{font-weight:700;text-align:center;font-size:.95rem}
.hs-buy{display:grid;grid-template-columns:1fr 1.4fr;gap:8px}
.hs-cmp{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:600px){.hs-cmp{grid-template-columns:1fr}.hs-cmp .hs-pane.off{display:none}}
.hs-pane figcaption{font-weight:700;margin:0 0 6px}
.hs-pane img{width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:10px;display:block}
.hs-prog{margin:0;padding:0;list-style:none}.hs-prog li{padding:10px 0;border-bottom:1px solid #eee}
.hs-chip{display:inline-block;font-size:.8rem;border-radius:999px;padding:4px 10px;margin:4px 6px 0 0;background:#efede8}
.hs-chip.ok{background:#e6f2ea;color:#1f5a38}.hs-chip.bad{background:#fdf0dc;color:#5c4210}.hs-chip.run{background:#e8eef8;color:#1b3f78}
@media(prefers-reduced-motion:reduce){.hs-box{transition:none}}
`;
    document.head.appendChild(st);
  }

  function overlay(label, onEsc) {
    css();
    const o = document.createElement('div'); o.className = 'hs-overlay'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', label);
    const k = (e) => { const ovs = document.querySelectorAll('.hs-overlay'); if (e.key === 'Escape' && o.isConnected && ovs[ovs.length - 1] === o && !document.querySelector('.hr-overlay')) { e.stopPropagation(); onEsc && onEsc(); } };
    document.addEventListener('keydown', k, true);
    o._cleanup = () => document.removeEventListener('keydown', k, true);
    return o;
  }
  function closeOverlay(o) { if (!o) return; o._cleanup && o._cleanup(); o.remove(); }
  function head(crumb, title, onClose) {
    const h = document.createElement('div'); h.className = 'hs-head';
    h.innerHTML = '<div><div class="hs-crumb">Hero Shots / ' + esc(crumb) + '</div><h2 class="hs-title">' + esc(title) + '</h2></div><button type="button" class="hs-x" aria-label="Close">\u00d7</button>';
    h.querySelector('.hs-x').onclick = onClose; return h;
  }

  // ═══ 1. Choose compositions ═══
  // Nothing is preselected. "AI Recommended" is a badge and an optional one-tap "Select Recommended". Preview & Refine is always available,
  // selected or not, and opening, adjusting or saving a crop never selects it and never costs a credit.
  const isRecommended = (s) => (s.framing && s.framing.composition === 'v2') ? (s.tier === 'recommended' && s.confidence !== 'low') : s.confidence === 'high';
  const whyOf = (s) => String(s.reason || s.description || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  // The embedded-branding advisory. The wording is fixed. Continue opens the existing detection results; Choose Another closes it.
  function brandingAdvisory(onContinue, onChoose) {
    const prior = document.activeElement;
    const o = overlay('Photograph may contain branding', () => finish(onChoose)); o.id = 'hs-branding';
    const panel = document.createElement('div'); panel.className = 'hs-panel'; panel.setAttribute('role', 'alertdialog'); o.appendChild(panel);
    function finish(fn) { closeOverlay(o); if (prior && prior.focus) try { prior.focus(); } catch (e) {} fn(); }
    panel.innerHTML = '<div class="hs-head"><h2 class="hs-title">\u26a0 This photograph may contain branding</h2></div>' +
      '<div class="hs-body"><p>Existing watermarks, disclosure stamps or other embedded text may appear partially cropped or overlap the disclosure applied to your finished Hero Shots.</p>' +
      '<p>For the best results, upload an unbranded photograph or select the original photograph from your SSP Gallery and reapply your preferred Interior Preset.</p>' +
      '<p>Standard image credit charges apply if you continue. Results affected by existing branding are not eligible for a credit refund.</p></div>' +
      '<div class="hs-foot hs-brand-foot"><button type="button" class="hs-btn" id="hs-brand-other">Choose Another Image</button><button type="button" class="hs-btn primary" id="hs-brand-go">Continue Anyway</button></div>';
    panel.querySelector('#hs-brand-other').onclick = () => finish(onChoose); panel.querySelector('#hs-brand-go').onclick = () => finish(onContinue);
    document.body.appendChild(o); panel.querySelector('#hs-brand-other').focus();
  }
  function openSelector(roomId, sourceClean, detection) {
    const shots = detection.shots;
    const sel = new Set();
    const recIds = shots.filter(isRecommended).slice(0, MAX_SEL).map(s => s.id);
    const returnFocus = document.activeElement;
    const o = overlay('Choose compositions', close);
    const panel = document.createElement('div'); panel.className = 'hs-panel'; o.appendChild(panel);
    panel.appendChild(head('Select', 'Choose compositions', close));
    const body = document.createElement('div'); body.className = 'hs-body'; panel.appendChild(body);
    body.innerHTML = '<p class="hs-sub">Choose up to four Hero Shots. Explore each composition in three photographic styles.</p>';
    const grid = document.createElement('div'); grid.className = 'hs-grid'; body.appendChild(grid);
    const left = document.createElement('div'); const right = document.createElement('div'); grid.appendChild(left); grid.appendChild(right);
    const imgWrap = document.createElement('div'); imgWrap.className = 'hs-img'; left.appendChild(imgWrap);
    imgWrap.innerHTML = '<img alt="Your photograph with numbered crop outlines" src="data:image/jpeg;base64,' + sourceClean + '">';
    const rowsEl = document.createElement('div');
    const count = document.createElement('div'); count.className = 'hs-count';
    count.innerHTML = '<span id="hs-count" aria-live="polite"></span><span><button type="button" class="hs-link" id="hs-recsel">Select Recommended</button><button type="button" class="hs-link" id="hs-preview">Preview Styles</button></span>';
    right.appendChild(count); right.appendChild(rowsEl);
    const msg = document.createElement('div'); msg.className = 'hs-msg'; msg.setAttribute('role', 'status'); right.appendChild(msg);
    const terms = document.createElement('details'); terms.className = 'hs-how'; terms.innerHTML = '<summary>How credits work</summary><p class="hs-terms">' + TERMS.map(esc).join('<br>') + '<br>Each finished photo costs ' + FINAL_CREDITS + ' more credit. Your drafts are kept for ' + RETENTION_DAYS + ' days.</p>'; right.appendChild(terms);
    const foot = document.createElement('div'); foot.className = 'hs-foot'; panel.appendChild(foot);
    foot.innerHTML = '<div class="hs-sum" id="hs-sum" aria-live="polite"></div><div class="hs-sub2">Each finished photo costs ' + FINAL_CREDITS + ' more credit.</div><button type="button" class="hs-btn primary" id="hs-go" style="width:100%"></button>';
    const go = foot.querySelector('#hs-go');
    if (!recIds.length) o.querySelector('#hs-recsel') && o.querySelector('#hs-recsel').setAttribute('hidden', '');

    const boxEls = {}, rowEls = {};
    shots.forEach((s, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'hs-box'; b.setAttribute('aria-label', 'Crop ' + (i + 1) + ': ' + s.name + '. Show in list');
      b.innerHTML = '<span class="hs-badge">' + (i + 1) + '</span>'; boxEls[s.id] = b; imgWrap.appendChild(b);
      b.onclick = () => { focusRow(s.id); };
      const r = document.createElement('div'); r.className = 'hs-row';
      const rec = isRecommended(s), why = whyOf(s);
      r.innerHTML = '<div class="top"><button type="button" class="pick" role="checkbox" aria-checked="false"><span class="n">' + (i + 1) + '</span><span class="t">' + esc(s.name) + '</span><span class="ck" aria-hidden="true">\u2713</span></button>' +
        '<button type="button" class="adj" aria-label="Preview and refine the crop for ' + esc(s.name) + '">Preview &amp; Refine</button></div>' +
        (rec || why ? '<div class="meta">' + (rec ? '<span class="hs-rec">\u2726 AI Recommended</span>' : '') + (why ? '<span>' + esc(why) + '</span>' : '') + '</div>' : '');
      rowEls[s.id] = r; rowsEl.appendChild(r);
      r.querySelector('.pick').onclick = () => toggle(s.id);
      r.querySelector('.adj').onclick = () => { setActive(s.id); adjust(s); };
    });
    function drawBoxes() { shots.forEach(s => { const b = boxEls[s.id], c = s.capture; b.style.left = c.x * 100 + '%'; b.style.top = c.y * 100 + '%'; b.style.width = c.w * 100 + '%'; b.style.height = c.h * 100 + '%'; }); }
    let active = null;
    function setActive(id) { active = id; refresh(); }
    function focusRow(id) { setActive(id); const r = rowEls[id]; r.scrollIntoView({ block: 'nearest' }); r.querySelector('.pick').focus(); }
    function toggle(id) {
      if (sel.has(id)) { sel.delete(id); msg.textContent = ''; }
      else if (sel.size >= MAX_SEL) { msg.textContent = 'You\u2019ve selected ' + MAX_SEL + ' of ' + MAX_SEL + '. Unselect one to swap it.'; return; }
      else { sel.add(id); msg.textContent = ''; }
      active = id; refresh();
    }
    function selectRecommended() {
      const room = MAX_SEL - sel.size; let added = 0;
      for (const id of recIds) { if (!sel.has(id) && added < room) { sel.add(id); added++; } }
      msg.textContent = added ? 'Added ' + added + ' recommended ' + (added === 1 ? 'crop' : 'crops') + '.' : (sel.size >= MAX_SEL ? 'You\u2019ve selected ' + MAX_SEL + ' of ' + MAX_SEL + '. Unselect one to swap it.' : 'The recommended crops are already selected.');
      refresh();
    }
    function refresh() {
      shots.forEach(s => {
        const on = sel.has(s.id);
        rowEls[s.id].querySelector('.pick').setAttribute('aria-checked', on ? 'true' : 'false');
        rowEls[s.id].classList.toggle('active', active === s.id);
        boxEls[s.id].classList.toggle('sel', on);
        boxEls[s.id].classList.toggle('dim', active !== null && active !== s.id && !on);
      });
      const n = sel.size;
      o.querySelector('#hs-count').textContent = n + ' of ' + MAX_SEL + ' selected';
      o.querySelector('#hs-sum').textContent = n ? (n + (n === 1 ? ' crop' : ' crops') + ' \u00b7 ' + (n * 3) + ' drafts requested \u00b7 ' + n + (n === 1 ? ' credit' : ' credits')) : '0 crops \u00b7 0 drafts \u00b7 0 credits';
      go.textContent = n ? 'Generate drafts \u00b7 ' + n + (n === 1 ? ' credit' : ' credits') : 'Select a crop to continue';
      go.disabled = n === 0;
      if (n === MAX_SEL && !msg.textContent) msg.textContent = 'Four selected. Unselect one to swap it.';
      if (n < MAX_SEL && /Four selected/.test(msg.textContent)) msg.textContent = '';
    }
    // Preview & Refine: free, never selects, never generates. Saving the crop only stores the new framing.
    function adjust(s) {
      root.HeroRefine.open({
        src: 'data:image/jpeg;base64,' + sourceClean, title: s.name, box: s.capture, aiBox: s.framing.aiCapture, nativeWarnPx: 0,
        confirmLabel: 'Save crop', hintNote: 'Previewing and adjusting the crop is free.', note: 'Previewing and adjusting the crop is free. Saving it does not select it.',
        onConfirm: (box) => { root.setHeroUserCapture(s, box); drawBoxes(); refresh(); },
      });
    }
    function close() { closeOverlay(o); if (returnFocus && returnFocus.focus) try { returnFocus.focus(); } catch (e) {} }
    count.querySelector('#hs-preview').onclick = () => openPreview({ onClose: () => {} });
    count.querySelector('#hs-recsel').onclick = selectRecommended;
    go.onclick = () => {
      const chosen = shots.filter(s => sel.has(s.id));
      if (chosen.length < 1 || chosen.length > MAX_SEL) return;
      close(); generate(roomId, sourceClean, chosen, { kind: 'draft' });
    };
    document.body.appendChild(o); drawBoxes(); refresh();
    const img = imgWrap.querySelector('img'); if (!img.complete) img.onload = drawBoxes;
  }

  // ═══ 2. Free style examples (no credits, no generation, no Vision call, no project write) ═══
  function openPreview(opts) {
    if (document.getElementById('hs-preview-ov')) return;
    let at = 0, loaded = 0, failed = false;
    const scroller = document.querySelector('.hs-body'), keepScroll = scroller ? scroller.scrollTop : 0;
    const o = overlay('Preview styles', close); o.id = 'hs-preview-ov'; o.style.zIndex = 10010;
    const panel = document.createElement('div'); panel.className = 'hs-panel wide'; o.appendChild(panel);
    panel.appendChild(head('Free examples', 'Preview styles', close));
    const body = document.createElement('div'); body.className = 'hs-body'; panel.appendChild(body);
    body.innerHTML = '<p class="hs-sub">One example photo in three styles.</p><div class="hs-two"><div class="hs-left"><div class="hs-stage" id="hsp-stage"><div class="hs-tag">EXAMPLE</div><button type="button" class="hs-fs" id="hsp-fs">Full screen</button><img id="hsp-img" alt=""></div></div><div class="hs-right">' +
      '<div class="hs-note amber" id="hsp-fail" hidden><b>Examples are unavailable right now</b>We couldn\u2019t load the example photographs. Your crop selections are unchanged and nothing was charged.</div>' +
      '<h3 class="hs-h3">Try each style for free</h3><div role="radiogroup" aria-label="Style examples" id="hsp-opts"></div>' +
      '<div class="hs-note green"><b>This is a sample, independent of your photo.</b>Viewing examples uses no credits.</div></div></div>';
    const foot = document.createElement('div'); foot.className = 'hs-foot'; panel.appendChild(foot);
    foot.innerHTML = '<div class="hs-sum">Free style preview</div><div class="hs-sub2">Your crop selections stay unchanged.</div><button type="button" class="hs-btn primary" id="hsp-back" style="width:100%">Back to selections</button>';
    const optsEl = body.querySelector('#hsp-opts'), img = body.querySelector('#hsp-img');
    // All three files must load; if any does not, say so plainly instead of showing an empty or placeholder stage.
    STYLES.forEach((k) => { const t = new Image(); t.onload = () => { loaded++; }; t.onerror = () => { failed = true; body.querySelector('#hsp-fail').hidden = false; body.querySelector('#hsp-stage').style.display = 'none'; }; t.src = SAMPLE_BASE + '/' + SAMPLE[k]; });
    img.onerror = () => { failed = true; body.querySelector('#hsp-fail').hidden = false; body.querySelector('#hsp-stage').style.display = 'none'; };
    STYLES.forEach((k, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'hs-opt'; b.setAttribute('role', 'radio'); b.dataset.style = k;
      b.innerHTML = '<span class="th"><img alt="" src="' + SAMPLE_BASE + '/' + SAMPLE[k] + '"></span><span><b>' + LABEL[k] + '</b><span class="s">' + BLURB[k] + '</span></span>';
      b.onclick = () => show(i); optsEl.appendChild(b);
    });
    function show(i) {
      at = (i + STYLES.length) % STYLES.length; const k = STYLES[at];
      img.src = SAMPLE_BASE + '/' + SAMPLE[k]; img.alt = 'Example photograph in the ' + LABEL[k] + ' style';
      optsEl.querySelectorAll('.hs-opt').forEach((b, j) => b.setAttribute('aria-checked', j === at ? 'true' : 'false'));
      o.dataset.title = LABEL[k];
    }
    const key = (e) => { if (!o.isConnected) return; if (e.key === 'ArrowRight') show(at + 1); else if (e.key === 'ArrowLeft') show(at - 1); };
    document.addEventListener('keydown', key);
    let x0 = null; const stage = body.querySelector('#hsp-stage');
    stage.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    stage.addEventListener('touchend', (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 40) show(at + (dx < 0 ? 1 : -1)); }, { passive: true });
    body.querySelector('#hsp-fs').onclick = () => { const f = stage.requestFullscreen || stage.webkitRequestFullscreen; if (f) f.call(stage); };
    foot.querySelector('#hsp-back').onclick = close;
    function close() { document.removeEventListener('keydown', key); closeOverlay(o); const sc = document.querySelector('.hs-body'); if (sc) sc.scrollTop = keepScroll; opts && opts.onClose && opts.onClose(); }
    document.body.appendChild(o); show(0);
  }

  // ═══ 3. Generate: reserve (server), render three styles per crop from identical bytes, settle each crop ═══
  let busy = false;
  const pending = { cropIds: [] };
  async function post(action, body) {
    let res;
    const run = () => fetch('/.netlify/functions/hero-order', { method: 'POST', headers: root.authJsonHeaders(), body: JSON.stringify({ action, ...body }) });
    try { res = await run(); } catch (e) { res = await run(); } // one retry on a network failure, with the same key
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }
  function progressPanel(groups) {
    css();
    const o = overlay('Creating your Hero Shot drafts', () => hide()); o.id = 'hs-progress'; o.style.zIndex = 10005;
    const panel = document.createElement('div'); panel.className = 'hs-panel'; panel.style.maxWidth = '560px'; o.appendChild(panel);
    panel.appendChild(head('Working', 'Creating your drafts', () => hide()));
    const body = document.createElement('div'); body.className = 'hs-body'; panel.appendChild(body);
    body.innerHTML = '<p class="hs-sub" id="hsg-sub">Each crop is rendered in three styles. You can keep working; we\u2019ll tell you when they\u2019re ready.</p><ul class="hs-prog" id="hsg-list" aria-live="polite"></ul>';
    const foot = document.createElement('div'); foot.className = 'hs-foot'; panel.appendChild(foot);
    foot.innerHTML = '<button type="button" class="hs-btn" id="hsg-hide" style="width:100%">Keep working</button>';
    foot.querySelector('#hsg-hide').onclick = () => hide();
    function hide() { o.style.display = 'none'; }
    document.body.appendChild(o);
    const t0 = Date.now();
    return {
      update() {
        o.querySelector('#hsg-list').innerHTML = groups.map(g => '<li><b>' + esc(g.name) + '</b><div>' + STYLES.map(st => {
          const e = g.styleState[st] || 'waiting'; const cls = e === 'ready' ? 'ok' : (e === 'unavailable' ? 'bad' : (e === 'waiting' ? '' : 'run'));
          const txt = { waiting: 'waiting', working: 'working\u2026', retrying: 'retrying once\u2026', checking: 'still checking\u2026', ready: 'ready', unavailable: 'unavailable' }[e];
          return '<span class="hs-chip ' + cls + '">' + SHORTNAME[st] + ': ' + txt + '</span>';
        }).join('') + '</div>' + (g.credit === 'pending' && g.settling ? '<div class="hs-sub2">Confirming delivery\u2026</div>' : '') + '</li>').join('');
        const s = Math.round((Date.now() - t0) / 1000); o.querySelector('#hsg-sub').textContent = 'Each crop is rendered in three styles. ' + s + 's elapsed. You can keep working; we\u2019ll tell you when they\u2019re ready.';
      },
      done() { closeOverlay(o); },
    };
  }

  async function generate(roomId, sourceClean, shots, o) {
    if (busy) { root.showToast('A Hero Shot batch is already running.', ''); return; }
    busy = true;
    try { await run(roomId, sourceClean, shots, o || {}); } finally { busy = false; }
  }

  async function run(roomId, sourceClean, shots, o) {
    const rm = room(roomId); if (!rm || !shots.length) return;
    try { await root.renewSessionIfDue(); } catch (e) {}
    let user; try { user = root.readStoredSessionDirect()?.user; } catch (e) { root.showToast('Credit check failed — please try again.', 'error'); return; }
    if (!user?.id) { root.showSessionBanner(); root.showToast('Your sign-in expired. Sign in again in a new tab, then run this again.', 'error'); return; }

    // The exact bytes of each crop, cut once. A crop's version identifies those bytes to the server.
    const cuts = [];
    for (const s of shots) { const b64 = await root.cropHeroCapture(sourceClean, s.capture); const h = await root.heroSha256(b64); cuts.push({ shot: s, b64, version: (h.hash || rnd()).slice(0, 32) }); }
    const requestKey = o.requestKey || ('hs' + rnd());
    if (root.heroPrepareOriginal) await root.heroPrepareOriginal(roomId).catch(() => {});
    const r = await post('reserve', { pricingVersion: PRICING_VERSION, requestKey, kind: o.kind === 'iteration' ? 'iteration' : 'draft', crops: cuts.map((c, i) => ({ cropKey: 'crop' + (c.shot.id) + '-' + i, cropVersion: c.version, meta: { compliance: (root.heroComplianceContext ? root.heroComplianceContext(roomId, sourceClean) : undefined), brandingAck: (root.heroBrandingAckFor ? root.heroBrandingAckFor(roomId) || undefined : undefined), name: c.shot.name, roomName: rm.roomName, category: c.shot.category, reason: whyOf(c.shot), recommended: c.shot.recommended_photographic_style, capture: c.shot.capture, iteration: o.kind === 'iteration', correctedOnly: !!rm.correctedOnly } })) }).catch(() => null);
    if (!r) { root.showToast('Credit check failed — please try again. Nothing was charged.', 'error'); return; }
    if (!r.ok) {
      const d = r.data || {};
      if (d.code === 'NO_CREDITS') { root.showOverageModal(d.balance ?? 0, d.cost ?? cuts.length); return; }
      if (d.code === 'NO_SUB') { root.showToast('No active subscription \u2014 please subscribe to continue.', 'error'); return; }
      root.showToast(d.error || 'Credit check failed — please try again. Nothing was charged.', 'error'); return;
    }
    const order = r.data;
    rm.heroDetailShots = rm.heroDetailShots || {}; rm.heroGroups = rm.heroGroups || {};
    let nextId = Math.max(0, ...Object.keys(rm.heroDetailShots).map(Number), ...shots.map(s => s.id));
    const groups = cuts.map((c, i) => {
      const crop = order.crops.find(x => x.cropKey === 'crop' + c.shot.id + '-' + i) || order.crops[i];
      const gid = 'g' + rnd();
      const g = { id: gid, name: c.shot.name, roomId, cropId: crop.cropId, state: 'reserved', delivered: 0, credit: 'pending', missing: {}, styleState: {}, entryIds: {}, recommended: STYLES.includes(c.shot.recommended_photographic_style) ? c.shot.recommended_photographic_style : 'editorial_dof',
        cropBase64: c.b64, sourceClean, shot: c.shot, order: o.kind === 'iteration' ? 'iteration' : 'draft', createdAt: Date.now(), expiresAt: crop.expiresAt || null };
      rm.heroGroups[gid] = g; return g;
    });
    const prog = progressPanel(groups); prog.update();
    const tick = setInterval(() => prog.update(), 1000);
    root.renderRoomQueue();

    const entriesFor = (g, c) => STYLES.map(st => {
      const id = ++nextId, { draftBase64, validation, error, status, ...rest } = c.shot;
      g.entryIds[st] = id; g.styleState[st] = 'waiting';
      return { ...rest, framing: { ...c.shot.framing }, id, photoStyle: st, treatmentOf: c.shot.id, heroGroup: g.id, draftUid: g.cropId + ':' + st, heroOrder: { cropId: g.cropId, attempt: 1 }, expectedCropHash: null };
    });
    const work = cuts.map((c, i) => ({ g: groups[i], c, entries: entriesFor(groups[i], c) }));

    async function renderCrop(w) {
      const { g, entries } = w;
      for (const e of entries) {
        g.styleState[e.photoStyle] = 'working'; prog.update();
        await root.heroSubRender(roomId, sourceClean, [e]);
        const got = rm.heroDetailShots[e.id];
        if (got && got.status === 'draft') g.styleState[e.photoStyle] = 'ready';
        else { g.styleState[e.photoStyle] = 'checking'; g.missing[e.photoStyle] = { cause: (got && got.errorCause) || 'unknown' }; }
        prog.update();
      }
      // One bounded recovery for each style that failed for a confirmed temporary reason; a rejected request is never resent.
      const bads = entries.filter(e => rm.heroDetailShots[e.id]?.status !== 'draft' && retrySafe(g.missing[e.photoStyle]?.cause));
      if (bads.length) {
        bads.forEach(b => { g.styleState[b.photoStyle] = 'retrying'; }); prog.update(); await wait(8000);
        for (const bad of bads) {
          const again = { ...bad, heroOrder: { cropId: g.cropId, attempt: 2 } };
          await root.heroSubRender(roomId, sourceClean, [again]);
          const got = rm.heroDetailShots[bad.id];
          if (got && got.status === 'draft') { g.styleState[bad.photoStyle] = 'ready'; g.missing[bad.photoStyle] = null; }
          else { g.missing[bad.photoStyle] = { cause: (got && got.errorCause) || g.missing[bad.photoStyle].cause, retried: true }; }
          prog.update();
        }
      }
      entries.forEach(e => { if (rm.heroDetailShots[e.id]?.status !== 'draft') g.styleState[e.photoStyle] = 'unavailable'; });
      prog.update();
      await settle(g);
    }
    async function settle(g) {
      g.settling = true; prog.update();
      const t0 = Date.now();
      for (;;) {
        const s = await post('settle', { cropId: g.cropId }).catch(() => null);
        if (s && s.ok && s.data.state && s.data.state !== 'pending') { g.state = s.data.state; g.delivered = s.data.delivered; g.credit = s.data.state; g.balance = s.data.balance; if (s.data.expiresAt) g.expiresAt = s.data.expiresAt; break; }
        if (Date.now() - t0 > 7.5 * 60 * 1000) { g.credit = 'pending'; break; } // the server's own deadline settles it; the credit is safe
        Object.keys(g.missing).forEach(k => { if (g.missing[k] && !g.styleState[k]?.startsWith?.('ready')) g.missing[k] = { ...g.missing[k], pending: true }; });
        await wait(4000);
      }
      g.settling = false;
      prog.update(); root.renderRoomQueue();
    }
    // Two crops at a time.
    const queue = work.slice();
    await Promise.all([0, 1].map(async () => { while (queue.length) await renderCrop(queue.shift()); }));
    clearInterval(tick); prog.done();
    root.renderRoomQueue();
    const charged = groups.filter(g => g.credit === 'charged').length, released = groups.filter(g => g.credit === 'released').length;
    const kept = groups.filter(g => g.credit === 'released' && g.delivered > 0).length;
    root.showToast(charged ? '\u2713 ' + charged + (charged === 1 ? ' Hero Shot' : ' Hero Shots') + ' ready' + (released ? ' \u00b7 ' + released + ' credit' + (released === 1 ? '' : 's') + ' restored' : '')
      : (kept ? 'Fewer than ' + MIN_DRAFTS + ' styles were delivered, so we restored your credit. Your delivered draft is still available.' : 'No drafts were delivered. We restored your credit' + (released === 1 ? '' : 's') + '.'), charged ? 'success' : 'error');
    const first = groups.find(g => g.delivered > 0) || groups[0];
    if (first) openGallery(roomId, first.id);
  }

  // ═══ Persistent recovery: drafts and purchased finals come back after a refresh, a closed browser or a later sign-in ═══
  const fmtDate = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch (e) { return ''; } };
  let recovering = null, recoverEpoch = 0, recoveredDone = false;
  const announceRecovered = () => { try { root.dispatchEvent(new root.Event('ssp-hero-recovered')); } catch (e) {} };
  // What an earlier session left, for the Dashboard and the sign-in notice.
  function summary() {
    const gs = Object.values(recoveredRoom.heroGroups).filter(g => Object.values(g.entryIds).length);
    if (!gs.length) return null;
    const until = gs.map(g => Date.parse(g.expiresAt)).filter(t => t > Date.now()).sort((a, b) => a - b)[0];
    const finals = gs.filter(g => Object.values(g.entryIds).some(id => recoveredRoom.heroDetailShots[id].finalPurchased)).length;
    return { count: gs.length, finals, until: until ? new Date(until).toISOString() : null, firstId: gs[0].id };
  }
  const openRecovered = () => { const s = summary(); if (s) openGallery(RECOVERED_ROOM, s.firstId); };
  // Sign-out: a recovery still loading must not put its notice back, and on Sign Out the recovered drafts are dropped.
  function clear(keepWork) {
    recoverEpoch++; recovering = null; recoveredDone = false;
    document.getElementById('hs-recovered')?.remove();
    if (!keepWork) { recoveredRoom.heroGroups = {}; recoveredRoom.heroDetailShots = {}; }
  }
  function recover(opts) {
    if (recovering) return recovering;
    const epoch = recoverEpoch;
    const mine = recovering = (async () => {
      const r = await post('recover', {}).catch(() => null);
      if (epoch !== recoverEpoch) return [];
      if (!r || !r.ok) { recoveredDone = true; if (!(opts && opts.quiet)) root.showToast('Your Hero Shots could not be loaded right now. Nothing is lost; try again in a moment.', 'error'); return []; }
      const live = new Set(); SESSION.rooms.forEach(rm => Object.values(rm.heroGroups || {}).forEach(g => live.add(g.cropId)));
      recoveredRoom.heroGroups = {}; recoveredRoom.heroDetailShots = {};
      let nextId = 0;
      (r.data.crops || []).forEach(c => {
        if (live.has(c.cropId)) return;
        const done = {}, qc = {}; (c.jobs || []).forEach(j => { if (j.status === 'done' && j.hasDraft) { done[j.style] = true; if (j.validation) qc[j.style] = j.validation; } });
        const finals = {}; (c.finals || []).forEach(f => { const st = String(f.draftId).split(':')[1]; finals[st] = f; });
        if (!Object.keys(done).length && !Object.keys(finals).length) return;
        const m = c.meta || {};
        const g = { id: 'r' + c.cropId, name: m.name || 'Hero Shot', roomId: RECOVERED_ROOM, cropId: c.cropId, state: c.state, delivered: c.delivered || 0, credit: c.state === 'charged' ? 'charged' : (c.state === 'released' ? 'released' : 'pending'),
          missing: {}, styleState: {}, entryIds: {}, recommended: STYLES.includes(m.recommended) ? m.recommended : 'standard', cropBase64: null, sourceClean: null, hasSource: !!c.sourceUrl,
          shot: { name: m.name || 'Hero Shot', capture: m.capture, category: m.category, framing: { aiCapture: m.capture }, recommended_photographic_style: m.recommended }, order: c.kind === 'iteration' ? 'iteration' : 'draft',
          createdAt: Date.parse(c.createdAt) || Date.now(), expiresAt: c.expiresAt, recovered: true, loaded: false, correctedOnly: !!m.correctedOnly };
        STYLES.forEach(st => {
          const f = finals[st];
          if (!done[st] && !(f && (f.hasFinal || f.cleanUrl))) return;
          const id = ++nextId; g.entryIds[st] = id; g.styleState[st] = 'ready';
          recoveredRoom.heroDetailShots[id] = { id, name: g.name, photoStyle: st, heroGroup: g.id, draftUid: c.cropId + ':' + st, treatmentOf: null, capture: m.capture, framing: { aiCapture: m.capture }, status: 'draft', draftBase64: null, needsLoad: !!done[st],
            validation: qc[st] || { state: 'recovered' }, complianceCtx: m.compliance || { projectId: null, roomName: m.roomName, correctedOnly: !!m.correctedOnly },
            recoveredFinal: f && (f.hasFinal || f.cleanUrl) ? { viewUrl: f.hasFinal ? f.finalUrl : null, downloadUrl: f.downloadUrl, cleanUrl: f.cleanUrl, complianceState: f.complianceState, complianceError: f.complianceError } : null, finalPurchased: !!f };
        });
        STYLES.forEach(st => { if (!g.entryIds[st]) g.missing[st] = { cause: 'unknown' }; });
        recoveredRoom.heroGroups[g.id] = g;
      });
      showRecoveredBanner();
      recoveredDone = true; announceRecovered();
      return Object.values(recoveredRoom.heroGroups);
    })();
    mine.finally(() => { if (recovering === mine) recovering = null; });
    return mine;
  }
  const resumePending = () => recover({ quiet: true });
  async function loadRecovered(g) {
    if (g.loaded) return;
    const jobs = [];
    if (g.hasSource && !g.cropBase64) jobs.push(post('image', { cropId: g.cropId, style: 'source' }).then(x => { if (x.ok) g.cropBase64 = x.data.base64; }));
    Object.values(g.entryIds).forEach(id => { const e = recoveredRoom.heroDetailShots[id]; if (e && e.needsLoad && !e.draftBase64) jobs.push(post('image', { cropId: g.cropId, style: e.photoStyle }).then(x => { if (x.ok) { e.draftBase64 = x.data.base64; e.needsLoad = false; } else e.loadFailed = true; })); });
    await Promise.all(jobs); g.loaded = true;
    // A purchased final the closed browser left unfinished (badge, private copy, compliance record) is finished now, with no new charge.
    Object.values(g.entryIds).forEach(id => { const e = recoveredRoom.heroDetailShots[id]; if (e && e.recoveredFinal && (!e.recoveredFinal.viewUrl || e.recoveredFinal.complianceState !== 'attached') && root.heroResolveRecoveredFinal) root.heroResolveRecoveredFinal(RECOVERED_ROOM, id); });
  }
  function showRecoveredBanner() {
    css();
    document.getElementById('hs-recovered')?.remove();
    const gs = Object.values(recoveredRoom.heroGroups).filter(g => g.expiresAt || Object.values(g.entryIds).length);
    if (!gs.length) return;
    const soonest = gs.map(g => Date.parse(g.expiresAt)).filter(Boolean).sort((a, b) => a - b)[0];
    const finals = gs.filter(g => Object.values(g.entryIds).some(id => recoveredRoom.heroDetailShots[id].finalPurchased)).length;
    const el = document.createElement('div'); el.id = 'hs-recovered'; el.className = 'hs-bar'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Hero Shots from your earlier session');
    el.style.cssText += ';position:fixed;left:12px;right:12px;bottom:84px;max-width:560px;margin:0 auto;z-index:9000;box-shadow:0 6px 24px rgba(0,0,0,.18)';
    el.innerHTML = '<span style="flex:1;min-width:180px"><b>Hero Shots from your earlier session</b><br>' + gs.length + (gs.length === 1 ? ' composition' : ' compositions') + (finals ? ' \u00b7 ' + finals + ' with a purchased final' : '') + (soonest ? ' \u00b7 available until ' + esc(fmtDate(soonest)) : '') + '</span>' +
      '<button type="button" class="hs-btn primary" id="hs-rec-open" style="min-height:44px">View</button><button type="button" class="hs-btn" id="hs-rec-x" aria-label="Hide this notice" style="min-height:44px;min-width:44px">\u00d7</button>';
    el.querySelector('#hs-rec-open').onclick = () => { el.remove(); openGallery(RECOVERED_ROOM, gs[0].id); };
    el.querySelector('#hs-rec-x').onclick = () => el.remove();
    document.body.appendChild(el);
  }

  // ═══ 4. Your drafts: navigate by composition, choose a style, buy a finished photograph per draft ═══
  function groupsOf(roomId) { return Object.values((room(roomId) || {}).heroGroups || {}).filter(g => !g.hidden); }
  function entry(roomId, id) { return (room(roomId).heroDetailShots || {})[id]; }
  function delivered(roomId, g) { return STYLES.filter(st => { const e = entry(roomId, g.entryIds[st]); return e && (e.draftBase64 || e.finalBase64 || e.recoveredFinal); }); }

  let galleryRefresh = null;
  function refresh() { if (galleryRefresh && document.getElementById('hs-gallery')) galleryRefresh(); }
  function openGallery(roomId, gid, styleHint) {
    document.getElementById('hs-gallery')?.remove();
    const list = groupsOf(roomId); let gi = Math.max(0, list.findIndex(g => g.id === gid));
    let style = null;
    const returnFocus = document.activeElement;
    const o = overlay('Your drafts', close); o.id = 'hs-gallery';
    const panel = document.createElement('div'); panel.className = 'hs-panel wide'; o.appendChild(panel);
    function close() { closeOverlay(o); if (returnFocus && returnFocus.focus) try { returnFocus.focus(); } catch (e) {} root.renderRoomQueue(); }
    function pickStyle(g) {
      const have = delivered(roomId, g);
      if (style && have.includes(style)) return style;
      if (styleHint && have.includes(styleHint)) return styleHint;
      const owned = have.filter(st => { const en = entry(roomId, g.entryIds[st]); return en && (en.status === 'final' || en.recoveredFinal); });   // a purchased final opens first
      if (owned.length) return owned.includes(g.recommended) ? g.recommended : owned[0];
      return have.includes(g.recommended) ? g.recommended : (have[0] || null);
    }
    function render() {
      const g = list[gi];
      if (g.recovered && !g.loaded) {
        panel.innerHTML = ''; panel.appendChild(head('Your drafts', g.name, close));
        const lb = document.createElement('div'); lb.className = 'hs-body'; lb.innerHTML = '<div class="hs-note grey" role="status" style="margin-top:16px"><b>Loading your drafts\u2026</b>They were saved from your earlier session.</div>'; panel.appendChild(lb);
        loadRecovered(g).then(() => { if (o.isConnected && list[gi] === g) render(); }); return;
      }
      const have = delivered(roomId, g); style = pickStyle(g);
      const e = style ? entry(roomId, g.entryIds[style]) : null;
      const isFinal = !!(e && e.status === 'final' && e.finalBase64);
      const recFinal = !!(e && e.recoveredFinal && !isFinal);
      const img = e ? (isFinal ? e.finalBase64 : (e.draftBase64 || (e.recoveredFinal && e.recoveredFinal.viewUrl) || null)) : null;
      const imgSrc = (v) => /^https:/.test(v || '') ? v : 'data:image/jpeg;base64,' + v;
      const missing = STYLES.filter(st => !have.includes(st));
      let html = '';
      html += '<div class="hs-nav"><button type="button" class="hs-btn" id="hs-prev"' + (gi === 0 ? ' disabled' : '') + '>\u2039 Previous</button><div class="mid">Shot ' + (gi + 1) + ' of ' + list.length + '</div><button type="button" class="hs-btn" id="hs-next"' + (gi === list.length - 1 ? ' disabled' : '') + '>Next \u203a</button></div>';
      html += '<div class="hs-two"><div class="hs-left">';
      if (img) {
        html += '<div class="hs-stage" id="hs-stage"><div class="hs-tag">' + ((isFinal || recFinal) ? (isFinal ? 'FINAL' : 'DRAFT \u00b7 FINAL PURCHASED') : 'DRAFT') + '</div><button type="button" class="hs-fs" id="hs-fs">Full screen</button>' + ((isFinal || recFinal) && root.document.body.classList.contains('ux-on') ? '<button type="button" class="hs-dlimg" id="hs-dlimg">Download Image</button>' : '') + '<img alt="' + esc(g.name) + ', ' + esc(LABEL[style]) + (isFinal ? ' final' : ' draft') + '" src="' + esc(imgSrc(img)) + '"></div>';
        if (g.expiresAt) html += '<div class="hs-exp">Saved until ' + esc(fmtDate(g.expiresAt)) + (e && e.finalPurchased ? ' \u00b7 your purchased final stays available' : '') + '</div>';
        html += '</div><div class="hs-right">';
        html += '<h3 class="hs-h3">Choose a draft</h3><div role="radiogroup" aria-label="Draft styles">';
        STYLES.forEach(st => {
          const ok = have.includes(st), en = ok ? entry(roomId, g.entryIds[st]) : null, sel = st === style;
          const sub = !ok ? 'Unavailable' : (sel ? 'Selected' + (st === g.recommended ? ' \u00b7 AI recommended' : '') : (st === g.recommended ? 'View draft \u00b7 AI recommended' : 'View draft')) + (en && en.status === 'final' ? ' \u00b7 Final purchased' : '');
          html += '<button type="button" class="hs-opt" role="radio" data-style="' + st + '" aria-checked="' + sel + '"' + (ok ? '' : ' aria-disabled="true"') + '><span class="th">' + (ok ? '<img alt="" src="' + esc(imgSrc(en.finalBase64 || en.draftBase64 || (en.recoveredFinal && en.recoveredFinal.viewUrl))) + '">' : '\u2013') + '</span><span><b>' + LABEL[st] + '</b><span class="s">' + sub + '</span></span></button>';
        });
        html += '</div>';
      } else {
        html += '</div><div class="hs-right">';
        html += '<div class="hs-note grey" style="margin-top:16px"><b>' + esc(g.name) + '</b>No drafts were delivered for this crop. ' + (g.credit === 'released' ? 'We restored 1 credit.' : 'Credit restoration pending.') + '</div>';
        if (g.credit === 'pending') html += '<div class="hs-sub2">Credit restoration pending \u2014 your credit is safe and will be confirmed in the ledger.</div>';
      }
      // Group summary: what was delivered and what was charged.
      if (img) {
        if (have.length === 3) html += '<div class="hs-note green"><b>All 3 drafts ready \u00b7 1 credit charged</b></div>';
        else {
          const first = missing[0], m = g.missing[first] || {};
          html += '<div class="hs-note amber"><b>' + esc(SHORTNAME[first]) + ' unavailable' + (m.retried ? ' after retry' : '') + '</b>' + esc(missingText(first, m.pending ? { cause: 'pending' } : m)) + '<br>' + have.length + (have.length === 1 ? ' draft' : ' drafts') + ' delivered \u00b7 ' + (g.credit === 'charged' ? '1 credit charged' : g.credit === 'released' ? 'fewer than ' + MIN_DRAFTS + ' styles arrived, so your credit was restored. This draft is still yours to buy' : '1 credit held while we confirm') + '.' + (e && style !== g.recommended && missing.includes(g.recommended) ? '<br>Showing ' + esc(LABEL[style]) + ' instead of ' + esc(LABEL[g.recommended]) + '.' : '') + '</div>';
        }
        // Compliance record for a purchased final: visible, never silent.
        if (e && (isFinal || recFinal)) {
          if (e.resolving) html += '<div class="hs-note grey">Preparing your final\u2026</div>';
          const cs = e.complianceAttachStatus || (e.recoveredFinal && e.recoveredFinal.complianceState) || (isFinal && !e.complianceAttachStatus ? 'pending' : null);
          if (e.resolveError) html += '<div class="hs-note amber"><b>Your final is saved</b>It could not be prepared just now. Nothing was charged. Reopen this page to try again.</div>';
          else if (cs === 'failed') html += '<div class="hs-note amber"><b>Not yet added to your compliance record</b>' + esc(e.complianceAttachError || (e.recoveredFinal && e.recoveredFinal.complianceError) || 'The attachment did not complete.') + '<br><button type="button" class="hs-link" id="hs-retry-comp">Retry</button></div>';
          else if (cs === 'success' || cs === 'attached') html += '<div class="hs-note green"><b>Added to your compliance record</b></div>';
          else if (cs === 'pending') html += '<div class="hs-note grey">Adding this photograph to your compliance record\u2026</div>';
        }
        // QC for the selected draft only, immediately above the purchase.
        const v = e.validation || { state: 'unchecked' };
        if (v.state === 'flagged') html += '<div class="hs-note amber"><b>Review before you buy</b>' + esc((v.issues && v.issues[0]) || 'Something may differ from the original.') + '<br><button type="button" class="hs-link" id="hs-cmp">Compare with original</button></div>';
        else if (v.state === 'unchecked') html += '<div class="hs-note amber"><b>Check unavailable</b>We couldn\u2019t run the automatic check on this draft. Please review it against the original.<br><button type="button" class="hs-link" id="hs-cmp">Compare with original</button></div>';
        else if (v.state === 'checking') html += '<div class="hs-note grey">Checking this draft\u2026</div>';
        else html += '<div style="margin-top:4px"><button type="button" class="hs-link" id="hs-cmp">Compare with original</button></div>';
      }
      html += '</div></div>';
      panel.innerHTML = '';
      panel.appendChild(head('Your drafts', g.name, close));
      const body = document.createElement('div'); body.className = 'hs-body'; body.innerHTML = html; panel.appendChild(body);
      const foot = document.createElement('div'); foot.className = 'hs-foot'; panel.appendChild(foot);
      if (img) {
        const busyE = e.status === 'final_processing';
        const owned = isFinal || recFinal;
        const refineBtn = g.recovered ? '' : '<button type="button" class="hs-btn" id="hs-refine">Refine crop</button>';
        foot.innerHTML = '<div class="hs-sum">' + esc(LABEL[style]) + '</div><div class="hs-sub2">' + (owned ? 'Final purchased \u00b7 free to download' : 'Full-resolution photograph') + '</div>' +
          '<div class="hs-buy">' + refineBtn + (isFinal
            ? '<button type="button" class="hs-btn primary" id="hs-dl">Download</button>'
            : recFinal ? '<a class="hs-btn primary" id="hs-dl-rec" href="' + esc(e.recoveredFinal.downloadUrl || e.recoveredFinal.viewUrl || '#') + '" download style="text-decoration:none;display:inline-flex;align-items:center;justify-content:center;min-height:44px">Download</a>'
            : '<button type="button" class="hs-btn primary" id="hs-final"' + (busyE ? ' disabled' : '') + '>' + (busyE ? 'Creating final\u2026' : 'Get final \u00b7 ' + FINAL_CREDITS + ' credit') + '</button>') + '</div>' +
          (isFinal ? '<div style="margin-top:8px"><button type="button" class="hs-link" id="hs-view">View final</button></div>' : (recFinal ? '<div style="margin-top:8px"><a class="hs-link" href="' + esc(e.recoveredFinal.viewUrl || '#') + '" target="_blank" rel="noopener">View final</a></div>' : ''));
      } else {
        foot.innerHTML = g.recovered ? '<button type="button" class="hs-btn" id="hs-close2" style="width:100%">Close</button>' : '<button type="button" class="hs-btn" id="hs-refine" style="width:100%">Refine crop</button>';
      }
      wire(g, e, isFinal);
      const f = body.querySelector('.hs-opt[aria-checked=true]') || panel.querySelector('.hs-x'); // keep keyboard place
    }
    function wire(g, e, isFinal) {
      const q = (s) => panel.querySelector(s);
      q('#hs-prev') && (q('#hs-prev').onclick = () => { gi--; style = null; render(); });
      q('#hs-next') && (q('#hs-next').onclick = () => { gi++; style = null; render(); });
      panel.querySelectorAll('.hs-opt').forEach(b => { b.onclick = () => { if (b.getAttribute('aria-disabled') === 'true') return; style = b.dataset.style; render(); const nb = panel.querySelector('.hs-opt[aria-checked=true]'); nb && nb.focus(); }; });
      q('#hs-fs') && (q('#hs-fs').onclick = () => { const st = q('#hs-stage'); const f = st.requestFullscreen || st.webkitRequestFullscreen; if (f) f.call(st); });
      q('#hs-dlimg') && (q('#hs-dlimg').onclick = () => { if (e.status === 'final' && e.finalBase64) root.downloadHeroDetailShot(roomId, e.id); else q('#hs-dl-rec') && q('#hs-dl-rec').click(); });
      q('#hs-cmp') && (q('#hs-cmp').onclick = () => compare(g, e));
      q('#hs-retry-comp') && (q('#hs-retry-comp').onclick = async () => { await root.retryHeroShotComplianceAttach(roomId, e.id); render(); });
      q('#hs-refine') && (q('#hs-refine').onclick = () => refine(g, e));
      q('#hs-close2') && (q('#hs-close2').onclick = close);
      q('#hs-final') && (q('#hs-final').onclick = async () => { await root.heroSubBuyFinal(roomId, e.id); render(); });
      q('#hs-dl') && (q('#hs-dl').onclick = () => root.downloadHeroDetailShot(roomId, e.id));
      q('#hs-view') && (q('#hs-view').onclick = () => { q('#hs-stage') && q('#hs-stage').scrollIntoView({ block: 'center' }); });
    }
    function refine(g, e) {
      const base = e || Object.values(room(roomId).heroDetailShots).find(x => x.heroGroup === g.id) || g.shot;
      root.HeroRefine.open({
        src: 'data:image/jpeg;base64,' + g.sourceClean, title: g.name, box: base.capture || g.shot.capture, aiBox: g.shot.framing.aiCapture, nativeWarnPx: 0,
        confirmLabel: 'Generate new drafts \u00b7 1 credit', hintNote: 'Moving and zooming the crop is free; generating new drafts costs 1 credit.', note: 'New composition \u00b7 3 style attempts. Your previous drafts stay available.',
        onConfirm: (box) => {
          const next = { ...g.shot, name: g.name, framing: { ...g.shot.framing } };
          root.setHeroUserCapture(next, box); next.id = Math.max(0, ...Object.keys(room(roomId).heroDetailShots).map(Number)) + 1;
          close(); generate(roomId, g.sourceClean, [next], { kind: 'iteration' });
        },
      });
    }
    function compare(g, e) {
      const c = overlay('Compare with original', () => closeOverlay(c)); c.id = 'hs-cmp-ov'; c.style.zIndex = 10020; let showing = 'draft';
      const p = document.createElement('div'); p.className = 'hs-panel'; c.appendChild(p);
      p.appendChild(head('Compare', g.name, () => closeOverlay(c)));
      const b = document.createElement('div'); b.className = 'hs-body'; p.appendChild(b);
      b.innerHTML = '<div class="hs-nav" style="grid-template-columns:1fr 1fr" id="cmp-tabs"><button type="button" class="hs-btn" data-p="orig">Original</button><button type="button" class="hs-btn" data-p="draft">' + esc(SHORTNAME[e.photoStyle] || 'Draft') + ' draft</button></div>' +
        '<div class="hs-cmp"><figure class="hs-pane" data-p="orig" style="margin:0"><figcaption>Original crop</figcaption><img alt="Original crop" src="data:image/jpeg;base64,' + g.cropBase64 + '"></figure>' +
        '<figure class="hs-pane" data-p="draft" style="margin:0"><figcaption>' + esc(LABEL[e.photoStyle]) + ' draft</figcaption><img alt="Draft" src="data:image/jpeg;base64,' + (e.draftBase64 || e.finalBase64) + '"></figure></div>';
      const sync = () => { b.querySelectorAll('.hs-pane').forEach(f => f.classList.toggle('off', f.dataset.p !== showing)); b.querySelectorAll('#cmp-tabs button').forEach(t => t.setAttribute('aria-pressed', t.dataset.p === showing)); };
      b.querySelectorAll('#cmp-tabs button').forEach(t => t.onclick = () => { showing = t.dataset.p; sync(); }); sync();
      const f = document.createElement('div'); f.className = 'hs-foot'; f.innerHTML = '<button type="button" class="hs-btn primary" style="width:100%">Back to your drafts</button>'; f.querySelector('button').onclick = () => closeOverlay(c); p.appendChild(f);
      document.body.appendChild(c);
    }
    const key = (ev) => { if (!o.isConnected || document.getElementById('hs-preview-ov') || document.querySelector('.hr-overlay')) return; if (ev.target && /INPUT|TEXTAREA/.test(ev.target.tagName)) return;
      if (ev.key === 'ArrowRight' && gi < list.length - 1) { gi++; style = null; render(); } else if (ev.key === 'ArrowLeft' && gi > 0) { gi--; style = null; render(); } };
    document.addEventListener('keydown', key); const oc = o._cleanup; o._cleanup = () => { oc(); document.removeEventListener('keydown', key); };
    document.body.appendChild(o); render(); galleryRefresh = () => { if (!document.querySelector('.hr-overlay') && !document.getElementById('hs-cmp-ov')) { const keep = panel.querySelector('.hs-body') ? panel.querySelector('.hs-body').scrollTop : 0; render(); const b = panel.querySelector('.hs-body'); if (b) b.scrollTop = keep; } };
  }

  root.HeroSub = { clear, refresh, brandingAdvisory, openSelector, openPreview, generate, openGallery, resumePending, recover, recovered: () => recoveredDone, summary, openRecovered, roomFor: room, RECOVERED_ROOM, groupsOf, missingText, causeOf, STYLES, PRICING_VERSION, TERMS, post };
})(window);

// hero-refine.js — "Refine Composition" dialog for Hero Shots (browser global `HeroRefine`).
// Everything here is local canvas work: no network calls and no credits.
// The preview shows exactly the source pixels that will be captured.
(function (root) {
  const STYLE = `
  .hr-overlay{position:fixed;inset:0;z-index:10001;background:rgba(0,0,0,.8);display:flex;align-items:center;justify-content:center;padding:8px;}
  .hr-panel{background:#fff;border-radius:6px;padding:14px;width:min(960px,100%);max-height:100%;overflow:auto;box-sizing:border-box;display:flex;flex-wrap:wrap;gap:12px;}
  .hr-head{flex:1 1 100%;font-size:1rem;font-weight:600;}
  .hr-note{font-size:.72rem;font-weight:400;color:var(--muted,#666);margin-top:2px;}
  .hr-stage{flex:3 1 320px;min-width:0;}
  .hr-source{position:relative;line-height:0;user-select:none;-webkit-user-select:none;touch-action:none;overflow:hidden;}
  .hr-source img{width:100%;display:block;pointer-events:none;}
  .hr-frame{position:absolute;box-sizing:border-box;border:2px solid #fff;box-shadow:0 0 0 9999px rgba(0,0,0,.45);cursor:move;outline:none;}
  .hr-frame:focus-visible{border-color:#ffd54a;}
  .hr-handle{position:absolute;width:32px;height:32px;display:flex;align-items:center;justify-content:center;}
  .hr-handle::after{content:'';width:14px;height:14px;background:#fff;border:1px solid #333;border-radius:2px;}
  /* Small frame: corners would cover it, so keep one resize grip just outside it. */
  .hr-frame.hr-small .hr-handle{display:none;}
  .hr-frame.hr-small .hr-handle[data-corner=se]{display:flex;right:-30px!important;bottom:-30px!important;}
  .hr-side{flex:2 1 240px;min-width:0;display:flex;flex-direction:column;gap:8px;}
  .hr-side canvas{width:100%;aspect-ratio:3/2;background:#eee;border-radius:4px;}
  .hr-zoom{display:flex;align-items:center;gap:6px;font-size:.75rem;}
  .hr-zoom input{flex:1;min-width:0;}
  .hr-btns{display:flex;flex-wrap:wrap;gap:8px;}
  .hr-btns button{min-height:40px;}`;

  // opts: { src, title, box, aiBox, confirmLabel, styleChoice?: { value, recommended, subject }, onConfirm(box, style, subject), onCancel() }
  async function open(opts) {
    const F = root.HeroFraming;
    const img = new Image();
    img.src = opts.src;
    await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    let box = F.resizeBox(opts.box, opts.box.w * W, W, H); // snap to whole 3:2 pixels

    if (!document.getElementById('hr-style')) {
      const st = document.createElement('style');
      st.id = 'hr-style';
      st.textContent = STYLE;
      document.head.appendChild(st);
    }
    const overlay = document.createElement('div');
    overlay.className = 'hr-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Preview & Refine Composition');
    overlay.innerHTML = `
      <div class="hr-panel">
        <div class="hr-head">Preview &amp; Refine Composition<div class="hr-note"></div></div>
        <div class="hr-stage"><div class="hr-source">
          <div class="hr-frame" tabindex="0" aria-label="Capture frame. Arrow keys move it, plus and minus zoom.">
            <span class="hr-handle" data-corner="nw" style="left:-2px;top:-2px;cursor:nwse-resize"></span>
            <span class="hr-handle" data-corner="ne" style="right:-2px;top:-2px;cursor:nesw-resize"></span>
            <span class="hr-handle" data-corner="sw" style="left:-2px;bottom:-2px;cursor:nesw-resize"></span>
            <span class="hr-handle" data-corner="se" style="right:-2px;bottom:-2px;cursor:nwse-resize"></span>
          </div>
        </div></div>
        <div class="hr-side">
          <div style="font-size:.75rem;font-weight:600;">Exact crop preview</div>
          <canvas></canvas>
          <div class="hr-native" style="font-size:.72rem;"></div>
          <label class="hr-zoom">Zoom
            <button type="button" class="btn btn-outline btn-sm" data-act="out" aria-label="Zoom out">−</button>
            <input type="range" min="0" max="1000" aria-label="Zoom">
            <button type="button" class="btn btn-outline btn-sm" data-act="in" aria-label="Zoom in">+</button>
          </label>
          <div class="hr-btns">
            <button type="button" class="btn btn-ghost btn-sm" data-act="reset">Reset to AI recommendation</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="cancel">Cancel</button>
            <button type="button" class="btn btn-primary btn-sm" data-act="ok"></button>
          </div>
        </div>
      </div>`;

    const q = s => overlay.querySelector(s);
    const nativeEl = q('.hr-native'), source = q('.hr-source'), frameEl = q('.hr-frame'), canvas = q('canvas'), range = q('input[type=range]');
    q('.hr-note').textContent = (opts.title ? opts.title + ' — ' : '') +
      'drag to reposition, use a corner or zoom to resize. The viewpoint of the photo does not change. ' + (opts.hintNote || 'No credits are used here.');
    img.alt = 'Staged photo';
    source.insertBefore(img, frameEl);
    q('[data-act=ok]').textContent = opts.confirmLabel || 'Use this framing';
    if (opts.note) { const n = document.createElement('div'); n.className = 'hr-purchase-note'; n.style.cssText = 'font-size:.8rem;margin:6px 0;'; n.textContent = opts.note; q('.hr-btns').parentNode.insertBefore(n, q('.hr-btns')); }
    // Optional photographic style (admin trial). Choosing one starts nothing; it only travels with the framing.
    let style = opts.styleChoice ? opts.styleChoice.value || 'standard' : null;
    let subject = opts.styleChoice ? (opts.styleChoice.subject || '') : null;
    const hideSubject = !!(opts.styleChoice && opts.styleChoice.hideSubject); // the typed featured-subject box is administrator-only
    if (opts.styleChoice) {
      // `recommended` is the style Vision advised; a plain true (older callers) means Editorial Depth of Field.
      const recStyle = opts.styleChoice.recommended === true ? 'editorial_dof' : opts.styleChoice.recommended;
      const rec = v => recStyle === v ? ' <span style="color:#b8860b;font-weight:600;">✦ AI Recommended</span>' : '';
      const box = document.createElement('div');
      box.style.cssText = 'font-size:.75rem;display:flex;flex-direction:column;gap:4px;';
      box.innerHTML = '<div style="font-weight:600;">Photographic Style</div>' +
        '<label style="display:flex;gap:6px;"><input type="radio" name="hr-style" value="standard"><span><b>Standard</b>' + rec('standard') + '<br>Natural photographic clarity throughout the image.</span></label>' +
        '<label style="display:flex;gap:6px;"><input type="radio" name="hr-style" value="editorial_dof"><span><b>Editorial Depth of Field</b>' + rec('editorial_dof') + '<br>Keep the featured area sharp with subtle, progressive background softness.</span></label>' +
        '<label style="display:flex;gap:6px;"><input type="radio" name="hr-style" value="fixture_macro"><span><b>Macro Depth of Field</b>' + rec('fixture_macro') + '<br>Isolate a distinctive subject, fixture or architectural detail with pronounced photographic depth of field and softly rendered surroundings.</span></label>' +
        '<label class="hr-subject-wrap" style="display:none;">Featured subject (Macro Depth of Field)<br><input type="text" class="hr-subject" maxlength="240" style="width:100%;font-size:.75rem;" placeholder="Describe the complete fixture"></label>';
      const subjectWrap = box.querySelector('.hr-subject-wrap'), subjectEl = box.querySelector('.hr-subject');
      subjectEl.value = subject;
      const sync = () => { subjectWrap.style.display = style === 'fixture_macro' && !hideSubject ? '' : 'none'; };
      subjectEl.oninput = () => { subject = subjectEl.value; };
      box.querySelectorAll('input[type=radio]').forEach(i => { i.checked = i.value === style; i.onchange = () => { style = i.value; sync(); }; });
      sync();
      q('.hr-btns').parentNode.insertBefore(box, q('.hr-btns'));
    }

    const maxZ = F.maxZoom(W, H);
    function render() {
      frameEl.style.left = box.x * 100 + '%';
      frameEl.style.top = box.y * 100 + '%';
      frameEl.style.width = box.w * 100 + '%';
      frameEl.style.height = box.h * 100 + '%';
      frameEl.classList.toggle('hr-small', frameEl.offsetWidth < 110);
      const p = F.toPixels(box, W, H);
      canvas.width = p.w;
      canvas.height = p.h;
      canvas.getContext('2d').drawImage(img, p.x, p.y, p.w, p.h, 0, 0, p.w, p.h);
      // Administrator evaluation: the crop in real source pixels, with a non-blocking note when it is narrow.
      if (opts.nativeWarnPx) {
        nativeEl.textContent = 'Native crop ' + p.w + '×' + p.h + 'px' + (p.w < opts.nativeWarnPx ? ' — ⚠ under ' + opts.nativeWarnPx + 'px wide; the renderer will have to reconstruct more detail. You can still use it.' : '');
        nativeEl.style.color = p.w < opts.nativeWarnPx ? '#a05a00' : '#555';
      }
      range.value = maxZ > 1 ? Math.round(1000 * Math.log(F.zoomOf(box, W, H)) / Math.log(maxZ)) : 0;
    }
    const zoomBy = factor => { box = F.setZoom(box, F.zoomOf(box, W, H) * factor, W, H); render(); };
    range.oninput = () => { box = F.setZoom(box, Math.pow(maxZ, range.value / 1000), W, H); render(); };

    // One pointer moves or resizes; two pointers pinch.
    const pointers = new Map();
    let gesture = null;
    const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
    function begin(corner) {
      const [first] = [...pointers.values()];
      gesture = pointers.size > 1
        ? { type: 'pinch', box, distance: spread() }
        : { type: corner ? 'resize' : 'move', corner, box, x: first.x, y: first.y };
    }
    source.addEventListener('pointerdown', e => {
      e.preventDefault();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { source.setPointerCapture(e.pointerId); } catch (_) {}
      frameEl.focus({ preventScroll: true });
      const handle = e.target.closest('.hr-handle');
      // A press outside the frame first jumps the frame there.
      if (pointers.size === 1 && !e.target.closest('.hr-frame')) {
        const r = source.getBoundingClientRect();
        box = F.moveBox(box, ((e.clientX - r.left) / r.width - box.x - box.w / 2) * W,
                             ((e.clientY - r.top) / r.height - box.y - box.h / 2) * H, W, H);
        render();
      }
      begin(handle && handle.dataset.corner);
    });
    source.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId) || !gesture) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const r = source.getBoundingClientRect();
      const perPx = W / r.width;
      const start = gesture.box, startW = start.w * W;
      if (gesture.type === 'pinch') {
        box = F.resizeBox(start, startW * gesture.distance / spread(), W, H);
      } else if (gesture.type === 'move') {
        box = F.moveBox(start, (e.clientX - gesture.x) * perPx, (e.clientY - gesture.y) * perPx, W, H);
      } else {
        const east = gesture.corner.includes('e'), south = gesture.corner.includes('s');
        const dx = (e.clientX - gesture.x) * perPx * (east ? 1 : -1);
        const dy = (e.clientY - gesture.y) * perPx * (south ? 1 : -1);
        const growth = Math.abs(dx) > Math.abs(dy * 1.5) ? dx : dy * 1.5;
        box = F.resizeBox(start, startW + growth, W, H, east ? 0 : 1, south ? 0 : 1);
      }
      render();
    });
    const release = e => {
      if (!pointers.delete(e.pointerId)) return;
      gesture = null;
      if (pointers.size) begin(null);
    };
    source.addEventListener('pointerup', release);
    source.addEventListener('pointercancel', release);

    function close(confirmed) {
      document.removeEventListener('keydown', onKey, true);
      root.removeEventListener('resize', render);
      overlay.remove();
      if (confirmed) opts.onConfirm(box, style, subject);
      else if (opts.onCancel) opts.onCancel();
    }
    function onKey(e) {
      const step = (e.shiftKey ? 0.05 : 0.01) * W;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
      else if (moves[e.key] && e.target === frameEl) { e.preventDefault(); box = F.moveBox(box, ...moves[e.key], W, H); render(); }
      else if (e.key === '+' || e.key === '=') zoomBy(1.08);
      else if (e.key === '-') zoomBy(1 / 1.08);
    }
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', e => {
      const act = e.target.closest('[data-act]');
      if (!act) return;
      if (act.dataset.act === 'in') zoomBy(1.15);
      else if (act.dataset.act === 'out') zoomBy(1 / 1.15);
      else if (act.dataset.act === 'reset') { box = F.resizeBox(opts.aiBox, opts.aiBox.w * W, W, H); render(); }
      else if (act.dataset.act === 'cancel') close(false);
      else if (act.dataset.act === 'ok') close(true);
    });

    document.body.appendChild(overlay);
    root.addEventListener('resize', render);
    render();
    frameEl.focus({ preventScroll: true });
  }

  root.HeroRefine = { open };
})(window);

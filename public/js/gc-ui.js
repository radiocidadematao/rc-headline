/* ==========================================================================
   RC HEADLINE — Diálogos (substituem alert/confirm/prompt do navegador)
   GCUI.confirm({ title, message, details, confirmText, cancelText, tone })
     → Promise<boolean>         tone: 'danger' | 'warn' | 'info' | 'ok'
   GCUI.prompt({ title, message, fields:[{ key, label, value, placeholder,
     options:[{value,label}] }], confirmText }) → Promise<objeto | null>
   GCUI.alert({ title, message, tone }) → Promise<void>
   Teclado: Enter confirma, Esc cancela, Tab circula dentro do diálogo.
   ========================================================================== */
(function () {
  'use strict';
  const CSS = `
  .gcui-back { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center;
    background:var(--backdrop, rgba(6,7,10,.62)); backdrop-filter:blur(6px) saturate(.8); -webkit-backdrop-filter:blur(6px);
    animation:gcui-fade .14s ease-out both; }
  .gcui-back.out { animation:gcui-fadeout .12s ease-in both; }
  .gcui-card { width:min(440px, calc(100vw - 40px)); background:linear-gradient(180deg,var(--card1,#1d2128),var(--card2,#171a20)); color:var(--fg,#e8eaee);
    border:1px solid var(--card-l,#323844); border-radius:10px; box-shadow:0 24px 60px var(--shadow,rgba(0,0,0,.55)), 0 0 0 1px rgba(255,255,255,.03) inset;
    font:13px/1.45 "Segoe UI", system-ui, -apple-system, sans-serif; overflow:hidden; animation:gcui-pop .18s cubic-bezier(.2,.9,.3,1.2) both; }
  .gcui-back.out .gcui-card { animation:gcui-popout .12s ease-in both; }
  .gcui-head { display:flex; gap:14px; align-items:flex-start; padding:18px 20px 6px; }
  .gcui-ico { flex:none; width:38px; height:38px; border-radius:50%; display:flex; align-items:center; justify-content:center;
    font:800 18px/1 "Segoe UI", sans-serif; }
  .gcui-ico.danger { background:rgba(227,18,43,.16); color:#ff4d5e; box-shadow:0 0 0 1px rgba(227,18,43,.35) inset; }
  .gcui-ico.warn { background:rgba(242,169,0,.15); color:#f5b400; box-shadow:0 0 0 1px rgba(242,169,0,.35) inset; }
  .gcui-ico.info { background:rgba(59,130,246,.15); color:#6aa5ff; box-shadow:0 0 0 1px rgba(59,130,246,.35) inset; }
  .gcui-ico.ok { background:rgba(34,197,94,.15); color:#4ade80; box-shadow:0 0 0 1px rgba(34,197,94,.35) inset; }
  .gcui-title { font:700 15px/1.3 "Segoe UI", sans-serif; color:var(--strong,#fff); margin:2px 0 4px; letter-spacing:.01em; }
  .gcui-msg { color:var(--mut,#aab0bc); white-space:pre-line; }
  .gcui-body { padding:4px 20px 6px 72px; }
  .gcui-details { margin:10px 0 2px; padding:8px 10px; background:var(--input,#0f1115); border:1px solid var(--line2,#2a2f39); border-radius:6px; color:var(--fg,#cdd2da); font-size:12px; }
  .gcui-details div { padding:2px 0; }
  .gcui-field { margin-top:10px; }
  .gcui-field label { display:block; font-size:11px; color:var(--mut,#8b919d); margin-bottom:3px; letter-spacing:.02em; }
  .gcui-field input, .gcui-field select { width:100%; box-sizing:border-box; background:var(--input,#0c0e12); color:var(--fg,#e8eaee); border:1px solid var(--line2,#343a46);
    border-radius:5px; padding:7px 9px; font:13px "Segoe UI", sans-serif; }
  .gcui-field input:focus, .gcui-field select:focus { outline:none; border-color:var(--sel,#f2a900); box-shadow:0 0 0 3px rgba(242,169,0,.15); }
  .gcui-foot { display:flex; justify-content:flex-end; gap:8px; padding:14px 20px 16px; margin-top:8px; background:var(--card-foot,rgba(0,0,0,.18)); border-top:1px solid var(--line,#262b34); }
  .gcui-btn { font:600 12px "Segoe UI", sans-serif; letter-spacing:.02em; border-radius:6px; padding:8px 16px; cursor:pointer;
    border:1px solid var(--line2,#3a404c); background:var(--p3,#262b34); color:var(--fg,#e8eaee); min-width:96px; }
  .gcui-btn:hover { background:var(--hov,#2f3540); }
  .gcui-btn:focus-visible { outline:none; box-shadow:0 0 0 3px rgba(242,169,0,.35); }
  .gcui-btn.primary.danger { background:#b3121f; border-color:#d81f30; color:#fff; }
  .gcui-btn.primary.danger:hover { background:#c9172a; }
  .gcui-btn.primary.warn { background:#b07800; border-color:#d39200; color:#fff; }
  .gcui-btn.primary.info, .gcui-btn.primary.ok { background:#13663f; border-color:#1d8a55; color:#fff; }
  .gcui-kbd { font:600 10px Consolas, monospace; color:var(--dim,#7d8490); margin-right:auto; align-self:center; }
  @keyframes gcui-fade { from { opacity:0; } } @keyframes gcui-fadeout { to { opacity:0; } }
  @keyframes gcui-pop { from { opacity:0; transform:translateY(8px) scale(.96); } }
  @keyframes gcui-popout { to { opacity:0; transform:scale(.97); } }`;
  let styled = false;
  function style() {
    if (styled) return;
    const s = document.createElement('style'); s.textContent = CSS; document.head.appendChild(s); styled = true;
  }
  const ICON = { danger: '!', warn: '!', info: 'i', ok: '✓' };
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

  function open(opts, kind) {
    style();
    return new Promise((resolve) => {
      const tone = opts.tone || (kind === 'prompt' ? 'info' : 'warn');
      const prev = document.activeElement;
      const back = el('div', 'gcui-back');
      const card = el('div', 'gcui-card');
      card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true');
      const head = el('div', 'gcui-head');
      head.append(el('div', 'gcui-ico ' + tone, ICON[tone] || '!'));
      const tt = el('div'); tt.append(el('div', 'gcui-title', opts.title || 'Confirmar'));
      if (opts.message) tt.append(el('div', 'gcui-msg', opts.message));
      head.append(tt);
      card.append(head);
      const body = el('div', 'gcui-body');
      if (opts.details && opts.details.length) {
        const d = el('div', 'gcui-details');
        opts.details.forEach((x) => d.append(el('div', '', x)));
        body.append(d);
      }
      const inputs = {};
      (opts.fields || []).forEach((f) => {
        const w = el('div', 'gcui-field');
        w.append(el('label', '', f.label || ''));
        let inp;
        if (f.options) {
          inp = el('select');
          f.options.forEach((o) => { const op = el('option', '', o.label); op.value = o.value; inp.append(op); });
          inp.value = f.value || '';
        } else if (f.type === 'textarea') {
          inp = el('textarea'); inp.rows = f.rows || 6; inp.value = f.value || ''; if (f.placeholder) inp.placeholder = f.placeholder;
          inp.style.cssText = 'width:100%;resize:vertical;font:inherit;padding:8px 10px;border-radius:6px;background:var(--input,#0c0e12);color:var(--fg,#e8eaee);border:1px solid var(--line2,#343a46)';
        } else {
          inp = el('input'); if (f.type) inp.type = f.type; inp.value = f.value || ''; if (f.placeholder) inp.placeholder = f.placeholder; if (f.autocomplete) inp.autocomplete = f.autocomplete;
        }
        inputs[f.key] = inp; w.append(inp); body.append(w);
      });
      card.append(body);
      const foot = el('div', 'gcui-foot');
      foot.append(el('span', 'gcui-kbd', kind === 'alert' ? 'Enter' : 'Enter confirma · Esc cancela'));
      let cancel = null;
      if (kind !== 'alert') { cancel = el('button', 'gcui-btn', opts.cancelText || 'Cancelar'); foot.append(cancel); }
      const ok = el('button', 'gcui-btn primary ' + tone, opts.confirmText || (kind === 'alert' ? 'OK' : 'Confirmar'));
      foot.append(ok);
      card.append(foot);
      back.append(card);
      document.body.append(back);

      let done = false;
      const finish = (val) => {
        if (done) return; done = true;
        document.removeEventListener('keydown', onKey, true);
        back.classList.add('out');
        setTimeout(() => { back.remove(); if (prev && prev.focus) prev.focus(); }, 120);
        resolve(val);
      };
      const collect = () => { const o = {}; for (const [k, i] of Object.entries(inputs)) o[k] = i.value.trim(); return o; };
      ok.addEventListener('click', () => finish(kind === 'prompt' ? collect() : kind === 'confirm' ? true : undefined));
      if (cancel) cancel.addEventListener('click', () => finish(kind === 'prompt' ? null : false));
      back.addEventListener('mousedown', (e) => { if (e.target === back && cancel) finish(kind === 'prompt' ? null : false); });
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(kind === 'prompt' ? null : kind === 'confirm' ? false : undefined); }
        else if (e.key === 'Enter' && !(e.target && e.target.tagName === 'TEXTAREA')) {
          e.preventDefault(); e.stopPropagation();
          if (document.activeElement === cancel) cancel.click(); else ok.click();
        } else if (e.key === 'Tab') {
          const f = [...card.querySelectorAll('input,select,button')];
          const i = f.indexOf(document.activeElement);
          e.preventDefault();
          f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
        } else e.stopPropagation();
      }
      document.addEventListener('keydown', onKey, true);
      const first = Object.values(inputs)[0];
      // em ações destrutivas o foco começa no "Cancelar" (Enter não apaga sem querer)
      setTimeout(() => (first || (tone === 'danger' && cancel ? cancel : ok)).focus(), 30);
    });
  }

  window.GCUI = {
    style,
    confirm: (o) => open(typeof o === 'string' ? { message: o } : o, 'confirm'),
    prompt: (o) => open(o, 'prompt'),
    alert: (o) => open(typeof o === 'string' ? { message: o } : o, 'alert'),
  };
})();

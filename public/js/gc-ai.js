/* ==========================================================================
   RC HEADLINE — Redator IA (componente de interface)
   O mesmo painel é usado na Produção, no Campo e na página /ia:
     relato da notícia → IA → opções de manchete (editáveis, com contagem de
     caracteres) → Aprovar ou Rejeitar → ações da página (criar a manchete,
     usar no rascunho, copiar…). Também mostra ticker, GCs e alertas.
   Uso:
     const ai = GCAI.mount(elemento, {
       source: 'producao', compact: false,
       variation: () => 'normal',
       actions: (s) => [{ label, primary, title, disabled, onClick: async (s) => {} }],
       onPreview: (s | null) => {}, onGuest: (g) => {}, onTicker: (linhas) => {},
     });
   ========================================================================== */
(function () {
  'use strict';
  const CSS = `
  .gcai { display:flex; flex-direction:column; gap:10px; font:inherit; color:var(--fg); }
  .gcai * { box-sizing:border-box; }
  .gcai button { font:inherit; color:var(--fg); background:var(--p3); border:1px solid var(--line2); border-radius:var(--radius, 6px); padding:6px 11px; cursor:pointer; white-space:nowrap; }
  .gcai button:hover { background:var(--hov, var(--p3)); }
  .gcai button:disabled { opacity:.4; pointer-events:none; }
  .gcai button.pri { background:var(--sel); border-color:var(--sel); color:var(--on-sel, #fff); font-weight:700; }
  .gcai button.ok { background:color-mix(in srgb, var(--ok, #22c55e) 22%, var(--p3)); border-color:var(--ok, #22c55e); font-weight:700; }
  .gcai button.ghost { background:transparent; border-color:transparent; }
  .gcai button.sm { padding:4px 9px; font-size:12px; }
  .gcai textarea, .gcai input, .gcai select { width:100%; font:inherit; color:var(--fg); background:var(--input, var(--p2)); border:1px solid var(--line2); border-radius:var(--radius, 6px); padding:8px 10px; outline:none; }
  .gcai textarea:focus, .gcai input:focus, .gcai select:focus { border-color:var(--sel); }
  .gcai select { width:auto; padding:6px 8px; }
  .gcai-top { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .gcai-top b { font-size:14px; letter-spacing:.04em; color:var(--strong, var(--fg)); }
  .gcai-prov { font-size:11px; font-weight:700; padding:2px 7px; border-radius:999px; background:var(--p3); color:var(--mut); border:1px solid var(--line2); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:60%; }
  .gcai-prov.demo { color:#f59e0b; border-color:#b45309; }
  .gcai-sp { flex:1; }
  .gcai-in { min-height:110px; resize:vertical; line-height:1.4; }
  .gcai-row { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  .gcai-row small, .gcai-hint { color:var(--dim); font-size:11.5px; }
  .gcai-busy { display:flex; align-items:center; gap:10px; padding:10px 12px; border-radius:8px; background:color-mix(in srgb, var(--sel) 10%, var(--p2)); border:1px solid color-mix(in srgb, var(--sel) 45%, var(--line2)); font-size:13px; }
  .gcai-busy i { width:14px; height:14px; border-radius:50%; border:2px solid var(--sel); border-right-color:transparent; animation:gcaispin .8s linear infinite; flex:none; }
  @keyframes gcaispin { to { transform:rotate(360deg); } }
  .gcai-err { padding:9px 12px; border-radius:8px; border:1px solid var(--air, #e5484d); background:color-mix(in srgb, var(--air, #e5484d) 12%, var(--p2)); font-size:13px; }
  .gcai-off { padding:12px; border-radius:8px; border:1px dashed var(--line2); color:var(--mut); font-size:13px; }
  .gcai-off a { color:var(--sel); }
  .gcai-alerts { display:flex; flex-direction:column; gap:4px; }
  .gcai-alerts div { padding:7px 10px; border-radius:6px; background:color-mix(in srgb, #f59e0b 14%, var(--p2)); border-left:3px solid #f59e0b; font-size:12.5px; }
  .gcai-list { display:flex; flex-direction:column; gap:8px; }
  .gcai-card { border:1px solid var(--line2); border-radius:10px; background:var(--p2); padding:9px 10px 10px; transition:border-color .15s, opacity .15s; }
  .gcai-card:hover, .gcai-card:focus-within { border-color:color-mix(in srgb, var(--sel) 60%, var(--line2)); }
  .gcai-card.approved { border-color:var(--ok, #22c55e); box-shadow:0 0 0 1px var(--ok, #22c55e); }
  .gcai-card.dim { opacity:.55; }
  .gcai-card.rejected { padding:6px 10px; opacity:.6; }
  .gcai-ch { display:flex; align-items:center; gap:6px; margin-bottom:6px; min-width:0; }
  .gcai-ch .n { width:20px; height:20px; border-radius:50%; background:var(--p3); display:inline-flex; align-items:center; justify-content:center; font-size:11px; font-weight:800; flex:none; }
  .gcai-card.approved .gcai-ch .n { background:var(--ok, #22c55e); color:#fff; }
  .gcai-ch small { color:var(--dim); font-size:11.5px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .gcai-flag { font:800 9.5px var(--font, sans-serif); letter-spacing:.08em; padding:2px 6px; border-radius:3px; background:#b91c1c; color:#fff; flex:none; }
  .gcai-flag.exclusivo { background:#111; color:#facc15; } .gcai-flag.aovivo { background:#dc2626; } .gcai-flag.plantao { background:#7c3aed; }
  .gcai-f { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:2px 6px; align-items:center; margin-top:4px; }
  .gcai-f label { grid-column:1 / -1; display:flex; justify-content:space-between; font-size:10px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; color:var(--mut); margin-top:2px; }
  .gcai-f input { grid-column:1; padding:6px 8px; }
  .gcai-f .cnt { font:11px Consolas, ui-monospace, monospace; color:var(--dim); width:44px; text-align:right; }
  .gcai-f .cnt.over { color:var(--air, #e5484d); font-weight:700; }
  .gcai-f input.t { font-weight:700; }
  .gcai-f input.l { font-weight:600; }
  .gcai-acts { display:flex; gap:6px; flex-wrap:wrap; margin-top:9px; padding-top:9px; border-top:1px solid var(--line2); }
  .gcai-refine { display:flex; gap:5px; flex-wrap:wrap; align-items:center; }
  .gcai-refine button { border-radius:999px; padding:4px 10px; font-size:12px; }
  .gcai-sec { border-top:1px solid var(--line2); padding-top:8px; }
  .gcai-sec h4 { margin:0 0 6px; font-size:10.5px; letter-spacing:.1em; text-transform:uppercase; color:var(--mut); display:flex; align-items:center; gap:6px; }
  .gcai-li { display:flex; align-items:center; gap:6px; padding:4px 0; font-size:13px; }
  .gcai-li span { flex:1; min-width:0; }
  .gcai-li small { color:var(--dim); }
  .gcai-foot { font-size:11px; color:var(--dim); }
  .gcai-menu { position:fixed; z-index:600; background:var(--menu, var(--p2)); border:1px solid var(--menu-l, var(--line2)); border-radius:8px; box-shadow:0 14px 40px var(--shadow, rgba(0,0,0,.4)); padding:4px; min-width:240px; max-width:min(420px, 94vw); }
  .gcai-menu button { display:block; width:100%; text-align:left; border:0; background:transparent; padding:8px 10px; white-space:normal; }
  .gcai-menu button:hover { background:var(--menu-h, var(--p3)); }
  .gcai-menu small { display:block; color:var(--dim); font-size:11px; }
  .gcai.compact .gcai-in { min-height:96px; font-size:16px; }
  .gcai.compact .gcai-f input { font-size:16px; padding:9px 10px; }
  .gcai.compact button { padding:9px 13px; }
  .gcai.compact .gcai-acts button { flex:1 1 auto; }
  `;
  function injectCss() { if (document.getElementById('gcai-css')) return; const s = document.createElement('style'); s.id = 'gcai-css'; s.textContent = CSS; document.head.append(s); }
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'value') el.value = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
    return el;
  }
  async function api(method, url, body, signal) {
    try {
      const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal });
      let j = {}; try { j = await r.json(); } catch (e) { j = { ok: false, error: 'resposta inválida do servidor' }; }
      if (r.status === 401 && j.login) { location.href = '/login?expirou=1&next=' + encodeURIComponent(location.pathname); }
      j.status_ = r.status; return j;
    } catch (e) { if (e.name === 'AbortError') return { ok: false, aborted: true }; return { ok: false, error: 'sem conexão com o servidor' }; }
  }
  /** Copia texto também em http (sem contexto seguro), com o método antigo como reserva. */
  async function copyText(text) {
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* tenta o outro */ }
    const ta = h('textarea', { style: 'position:fixed;left:-9999px;top:0;opacity:0', readonly: true }); ta.value = text;
    document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove(); return ok;
  }
  const FLAG_LABEL = { urgente: 'URGENTE', exclusivo: 'EXCLUSIVO', aovivo: 'AO VIVO', plantao: 'PLANTÃO' };
  const REFINE_LABEL = { curta: 'Mais curta', urgente: 'Mais urgente', sobria: 'Mais sóbria', formal: 'Mais formal', uma: 'Uma linha', duas: 'Duas linhas', outras: 'Outras opções' };
  let menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  document.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
  function openMenu(anchor, items) {
    closeMenu();
    menuEl = h('div', { class: 'gcai-menu' }, items.map((it) => h('button', { type: 'button', onclick: () => { closeMenu(); it.onClick(); } }, it.label, it.sub ? h('small', {}, it.sub) : null)));
    document.body.append(menuEl);
    const r = anchor.getBoundingClientRect();
    menuEl.style.left = Math.max(6, Math.min(innerWidth - menuEl.offsetWidth - 6, r.left)) + 'px';
    const top = r.bottom + 4 + menuEl.offsetHeight > innerHeight ? r.top - menuEl.offsetHeight - 4 : r.bottom + 4;
    menuEl.style.top = Math.max(6, top) + 'px';
  }

  function mount(root, opts) {
    injectCss();
    opts = Object.assign({ source: 'pagina', compact: false, actions: () => [], onPreview: null, onGuest: null, onTicker: null, toast: null, variation: () => 'normal' }, opts || {});
    const LS = 'rc-ai:' + opts.source;
    const pref = (() => { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch (e) { return {}; } })();
    const savePref = () => { try { localStorage.setItem(LS, JSON.stringify(pref)); } catch (e) { /* ok */ } };
    const toast = (m, err) => (opts.toast ? opts.toast(m, err) : null);
    let status = null, result = null, approved = -1, rejected = new Set(), ctl = null, busyT = null;

    const prov = h('span', { class: 'gcai-prov' }, '…');
    const histBtn = h('button', { type: 'button', class: 'ghost sm', title: 'Pedidos recentes' }, '🕘 Recentes');
    const off = h('div', { class: 'gcai-off', hidden: true });
    const input = h('textarea', { class: 'gcai-in', placeholder: 'Cole o texto da notícia ou conte o que aconteceu: o quê, onde, quando, quem, números… (Ctrl+Enter gera)', maxlength: 30000, spellcheck: 'true' });
    input.value = pref.draft || '';
    const tone = h('select', { title: 'Tom' }), lines = h('select', { title: 'Linhas da manchete' }), count = h('select', { title: 'Quantas opções' });
    [['auto', 'Linhas: automático'], ['1', 'Uma linha'], ['2', 'Duas linhas']].forEach(([v, l]) => lines.append(h('option', { value: v }, l)));
    [1, 2, 3, 4, 5].forEach((n) => count.append(h('option', { value: n }, n + (n === 1 ? ' opção' : ' opções'))));
    const chars = h('small', {});
    const gen = h('button', { type: 'button', class: 'pri', title: 'Ctrl+Enter' }, '✦ Gerar manchete');
    const busy = h('div', { class: 'gcai-busy', hidden: true }, h('i'), h('span', {}, 'Escrevendo…'), h('span', { class: 'gcai-sp' }), h('button', { type: 'button', class: 'sm', onclick: () => ctl && ctl.abort() }, 'Cancelar'));
    const err = h('div', { class: 'gcai-err', hidden: true });
    const alerts = h('div', { class: 'gcai-alerts' });
    const list = h('div', { class: 'gcai-list' });
    const refine = h('div', { class: 'gcai-refine', hidden: true });
    const extra = h('div', {});
    const foot = h('div', { class: 'gcai-foot' });
    const wrap = h('div', { class: 'gcai' + (opts.compact ? ' compact' : '') },
      h('div', { class: 'gcai-top' }, opts.noTitle ? null : h('b', {}, '✦ Redator IA'), prov, h('span', { class: 'gcai-sp' }), histBtn),
      off, input,
      h('div', { class: 'gcai-row' }, tone, lines, count, h('span', { class: 'gcai-sp' }), chars, gen),
      busy, err, alerts, list, refine, extra, foot);
    root.innerHTML = ''; root.append(wrap);

    const updChars = () => { const n = input.value.trim().length; chars.textContent = n ? `${n} caract.` : ''; };
    input.addEventListener('input', () => { pref.draft = input.value; savePref(); updChars(); });
    input.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); } });
    [tone, lines, count].forEach((s) => s.addEventListener('change', () => { pref.tone = tone.value; pref.lines = lines.value; pref.count = count.value; savePref(); }));
    gen.addEventListener('click', () => run());
    histBtn.addEventListener('click', showHistory);
    updChars();

    async function loadStatus() {
      const r = await api('GET', '/api/ai/status');
      status = r.ok ? r : null;
      if (!status) { off.hidden = false; off.textContent = r.error || 'Redator IA indisponível.'; gen.disabled = true; return status; }
      tone.innerHTML = '';
      Object.entries(status.tones).forEach(([k, l]) => tone.append(h('option', { value: k }, 'Tom: ' + l)));
      tone.value = pref.tone && status.tones[pref.tone] ? pref.tone : status.style.tone;
      lines.value = pref.lines || status.style.lines;
      count.value = pref.count || status.style.suggestions;
      prov.textContent = status.demo ? 'MODO DE TESTE · sem IA' : `${status.providerLabel} · ${status.model}`;
      prov.className = 'gcai-prov' + (status.demo ? ' demo' : '');
      prov.title = status.demo ? 'Nenhuma IA configurada: as opções saem de regras simples (para testar o fluxo).' : status.providerName + (status.fallback ? ` · reserva: ${status.fallback}` : '');
      const problem = !status.enabled ? 'O Redator IA está desligado.' : !status.allowed ? 'Seu perfil não tem acesso ao Redator IA.' : !status.ready ? `A IA escolhida não está configurada: ${status.problem}.` : '';
      off.hidden = !problem; off.innerHTML = '';
      if (problem) off.append(problem, ' ', status.admin ? h('a', { href: '/ia', target: '_blank' }, 'Configurar ↗') : 'Fale com o administrador.');
      gen.disabled = !!problem;
      if (opts.onStatus) opts.onStatus(status);
      return status;
    }

    // as edições ficam na própria sugestão (sobrevivem a aprovar/rejeitar/redesenhar)
    function curOf(i) {
      const s = result && result.suggestions[i];
      if (!s) return null;
      const o = s._o || s;
      const title = String(s.title || '').trim(), l1 = String(s.line1 || '').trim(), l2 = String(s.line2 || '').trim();
      return { id: result.id, index: i, title, line1: l1, line2: l2, headline: [l1, l2].filter(Boolean).join(' | '), flag: s.flag, edited: title !== o.title || l1 !== o.line1 || l2 !== o.line2 };
    }
    const feedback = (action, s) => api('POST', '/api/ai/feedback', { id: result.id, index: s ? s.index : approved, action, edited: s && s.edited ? { title: s.title, headline: s.headline } : undefined });

    function field(label, cls, s, key, max, ph) {
      const inp = h('input', { class: cls, value: s[key] || '', maxlength: 300, placeholder: ph || '' });
      const c = h('span', { class: 'cnt' });
      const upd = () => { const n = inp.value.length; c.textContent = `${n}/${max}`; c.classList.toggle('over', n > max); };
      inp.addEventListener('input', () => { s[key] = inp.value; upd(); }); upd();
      return [h('label', {}, label), inp, c];
    }
    function renderResult() {
      list.innerHTML = ''; alerts.innerHTML = ''; extra.innerHTML = ''; foot.textContent = '';
      refine.hidden = !result;
      if (!result) return;
      for (const a of result.alerts || []) alerts.append(h('div', {}, '⚠ ' + a));
      const st = status ? status.style : { titleMax: 30, lineMax: 40 };
      result.suggestions.forEach((s, i) => {
        if (rejected.has(i)) {
          list.append(h('div', { class: 'gcai-card rejected' }, h('div', { class: 'gcai-ch', style: 'margin:0' }, h('span', { class: 'n' }, i + 1), h('small', {}, 'rejeitada · ' + s.line1), h('span', { class: 'gcai-sp' }),
            h('button', { type: 'button', class: 'ghost sm', onclick: () => { rejected.delete(i); renderResult(); } }, 'desfazer'))));
          return;
        }
        const isOk = approved === i;
        const card = h('div', { class: 'gcai-card' + (isOk ? ' approved' : approved >= 0 ? ' dim' : ''), tabindex: '-1' });
        const head = h('div', { class: 'gcai-ch' }, h('span', { class: 'n' }, i + 1), s.flag ? h('span', { class: 'gcai-flag ' + s.flag }, FLAG_LABEL[s.flag]) : null, h('small', { title: s.note }, s.note || ''), h('span', { class: 'gcai-sp' }),
          isOk ? h('button', { type: 'button', class: 'ghost sm', onclick: () => { approved = -1; renderResult(); } }, 'desaprovar')
            : h('button', { type: 'button', class: 'ok sm', title: 'Aprovar esta opção', onclick: () => approve(i) }, '✓ Aprovar'),
          h('button', { type: 'button', class: 'ghost sm', title: 'Rejeitar', onclick: () => reject(i) }, '✕'));
        if (!s._o) s._o = { title: s.title, line1: s.line1, line2: s.line2 };
        const f = h('div', { class: 'gcai-f' }, field(`Título`, 't', s, 'title', st.titleMax, 'título (opcional)'), field('Manchete · 1ª linha', 'l l1', s, 'line1', st.lineMax), field('2ª linha', 'l l2', s, 'line2', st.lineMax, 'segunda linha (opcional)'));
        card.append(head, f);
        if (isOk) card.append(actionsFor(i));
        const prev = () => { if (opts.onPreview) opts.onPreview(curOf(i)); };
        card.addEventListener('mouseenter', prev); card.addEventListener('focusin', prev);
        card.addEventListener('input', prev);
        card.addEventListener('mouseleave', () => { if (opts.onPreview && approved < 0 && !card.contains(document.activeElement)) opts.onPreview(null); });
        list.append(card);
      });
      refine.innerHTML = '';
      refine.append(h('small', { class: 'gcai-hint' }, 'Ajustar:'), ...(status ? status.refines : Object.keys(REFINE_LABEL)).map((k) => h('button', { type: 'button', onclick: () => run(k) }, REFINE_LABEL[k] || k)));
      if ((result.ticker || []).length) {
        extra.append(h('div', { class: 'gcai-sec' }, h('h4', {}, 'Para o ticker', h('span', { class: 'gcai-sp' }), opts.onTicker ? h('button', { type: 'button', class: 'sm', onclick: () => opts.onTicker(result.ticker.slice()) }, '＋ Criar ticker') : null,
          h('button', { type: 'button', class: 'sm ghost', onclick: () => doCopy(result.ticker.join('\n'), 'Itens do ticker copiados') }, 'Copiar')),
          result.ticker.map((t) => h('div', { class: 'gcai-li' }, h('span', {}, t)))));
      }
      if ((result.gcs || []).length) {
        extra.append(h('div', { class: 'gcai-sec' }, h('h4', {}, 'GCs de entrevistados'),
          result.gcs.map((g) => h('div', { class: 'gcai-li' }, h('span', {}, h('b', {}, g.name), g.role ? h('small', {}, ' — ' + g.role) : null),
            opts.onGuest ? h('button', { type: 'button', class: 'sm', onclick: () => opts.onGuest(g) }, '＋ Convidado') : null,
            h('button', { type: 'button', class: 'sm ghost', onclick: () => doCopy(g.role ? `${g.name} — ${g.role}` : g.name, 'GC copiado') }, 'Copiar')))));
      }
      foot.textContent = `${result.providerLabel || ''}${result.model ? ' · ' + result.model : ''}${result.ms ? ' · ' + (result.ms / 1000).toFixed(1).replace('.', ',') + ' s' : ''}${result.fallback ? ' · usou a IA reserva' : ''}${result.demo ? ' · modo de teste (sem IA)' : ''} · confira sempre os fatos antes de pôr no ar`;
    }
    async function doCopy(text, msg) { const ok = await copyText(text); toast(ok ? msg : 'Não foi possível copiar — selecione o texto e use Ctrl+C', !ok); return ok; }
    function actionsFor(i) {
      const box = h('div', { class: 'gcai-acts' });
      const s = () => curOf(i);
      for (const a of opts.actions(s()) || []) {
        const b = h('button', { type: 'button', class: a.primary ? 'pri' : '', title: a.title || '', disabled: !!a.disabled }, a.label);
        b.addEventListener('click', async () => { b.disabled = true; try { await a.onClick(s()); } finally { b.disabled = !!a.disabled; } });
        box.append(b);
      }
      const cp = h('button', { type: 'button', title: 'Copiar o texto formatado' }, '⧉ Copiar ▾');
      cp.addEventListener('click', () => {
        const x = s();
        openMenu(cp, [
          { label: 'Manchete', sub: x.headline, onClick: () => doCopy(x.headline, 'Manchete copiada').then((ok) => ok && feedback('copied', x)) },
          { label: 'Título', sub: x.title || '(vazio)', onClick: () => doCopy(x.title, 'Título copiado').then((ok) => ok && feedback('copied', x)) },
          { label: 'Título + manchete', sub: 'duas linhas: título e manchete', onClick: () => doCopy([x.title, x.headline].filter(Boolean).join('\n'), 'Título e manchete copiados').then((ok) => ok && feedback('copied', x)) },
          { label: 'Linhas separadas', sub: 'uma linha da manchete por linha', onClick: () => doCopy([x.title, x.line1, x.line2].filter(Boolean).join('\n'), 'Texto copiado').then((ok) => ok && feedback('copied', x)) },
        ]);
      });
      box.append(cp);
      return box;
    }
    function approve(i) {
      approved = i; rejected.delete(i);
      const s = curOf(i);
      feedback('approved', s);
      renderResult();
      if (opts.onPreview) opts.onPreview(s);
      const card = list.children[i]; if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    function reject(i) {
      const s = curOf(i);
      rejected.add(i); if (approved === i) approved = -1;
      feedback('rejected', s);
      renderResult();
      if (opts.onPreview) opts.onPreview(null);
      if (rejected.size === result.suggestions.length) toast('Todas rejeitadas — use "Outras opções" ou detalhe mais o relato');
    }
    function setBusy(on) {
      busy.hidden = !on; gen.disabled = on || (status && (!status.enabled || !status.allowed || !status.ready));
      clearInterval(busyT);
      if (on) { const t0 = Date.now(); const sp = busy.querySelector('span'); busyT = setInterval(() => { sp.textContent = `Escrevendo… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500); }
    }
    async function run(refineKey) {
      const text = input.value.trim();
      if (text.length < 12) { err.hidden = false; err.textContent = 'Escreva um pouco mais sobre a notícia (pelo menos uma frase).'; input.focus(); return; }
      if (!status) await loadStatus();
      err.hidden = true; setBusy(true);
      ctl = new AbortController();
      const previous = refineKey && result ? result.suggestions.map((s, i) => curOf(i) || s) : undefined;
      const r = await api('POST', '/api/ai/headline', { text, tone: tone.value, lines: lines.value, count: Number(count.value), refine: refineKey || undefined, previous, variation: opts.variation ? opts.variation() : '', source: opts.source }, ctl.signal);
      setBusy(false); ctl = null;
      if (r.aborted) return;
      if (!r.ok) { err.hidden = false; err.textContent = r.error || 'erro'; return; }
      result = r; approved = -1; rejected = new Set();
      renderResult();
      const first = list.querySelector('.gcai-card'); if (first) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    async function showHistory() {
      const r = await api('GET', '/api/ai/history?all=0&limit=12');
      if (!r.ok) return toast(r.error || 'erro', true);
      if (!r.history.length) return toast('Nenhum pedido recente');
      openMenu(histBtn, r.history.filter((e) => e.ok).slice(0, 10).map((e) => ({
        label: (e.suggestions[0] ? e.suggestions[0].headline : e.text).slice(0, 90),
        sub: `${new Date(e.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · ${e.text.slice(0, 70)}${e.status ? ' · ' + e.status : ''}`,
        onClick: async () => {
          const f = await api('GET', '/api/ai/history/' + encodeURIComponent(e.id));
          if (!f.ok) return;
          input.value = f.entry.text || input.value; pref.draft = input.value; savePref(); updChars();
          result = { id: f.entry.id, providerLabel: f.entry.providerLabel, model: f.entry.model, ms: f.entry.ms, ...f.entry.result };
          approved = -1; rejected = new Set(); renderResult();
        },
      })));
    }
    loadStatus();
    return {
      el: wrap, reload: loadStatus, focus: () => input.focus(), status: () => status,
      setText(t) { input.value = t; pref.draft = t; savePref(); updChars(); },
      clear() { input.value = ''; pref.draft = ''; savePref(); result = null; renderResult(); updChars(); },
      run, approved: () => (approved >= 0 ? curOf(approved) : null),
      markUsed: (s, action) => feedback(action || 'used', s),
    };
  }
  window.GCAI = { mount, copyText };
})();

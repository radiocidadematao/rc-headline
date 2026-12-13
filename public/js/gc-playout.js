/* ==========================================================================
   RC HEADLINE — Motor do Playout
   Controla os elementos do GC. Recebe comandos do servidor (Server-Sent
   Events) e também expõe uma API JavaScript em window.GC.

   Elementos: tag, title, name, headline, ticker, clock
   Ações:     in, out, toggle, update
   ========================================================================== */
(function () {
  'use strict';

  const S = window.GCSchema;
  const qs = new URLSearchParams(location.search);
  const root = document.documentElement;
  const stage = document.getElementById('gc-stage');

  /* ============================================================ Utilidades */

  /** Resolve quando as animações (finitas) do elemento e filhos terminam. */
  function animationsDone(el) {
    const list = el.getAnimations({ subtree: true }).filter((a) => {
      const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
      return !t || t.iterations !== Infinity;
    });
    return Promise.all(list.map((a) => a.finished.catch(() => {})));
  }

  const px = (v) => parseFloat(v) || 0;
  const cssVar = (el, name) => getComputedStyle(el).getPropertyValue(name).trim();
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  /* ======================================================= Elemento base */
  class GCElement {
    constructor(id) {
      this.id = id;
      this.el = document.getElementById('gc-' + id);
      this.data = S.clone(S.DEFAULT_DATA[id]);
      this.state = 'out';
      this.token = 0;
      this.swapToken = 0;
      this.appliedStyle = [];
      this.el.dataset.state = 'out';
    }

    get visible() { return this.state === 'in' || this.state === 'entering'; }

    setState(s) {
      this.state = s;
      this.el.dataset.state = s;
      GC._emit('state', { element: this.id, state: s });
    }

    /** Mescla dados e aplica variante / estilos inline. Não redesenha. */
    setData(patch) {
      this.data = S.mergeData(this.data, patch || {});
      const cl = this.el.classList;
      [...cl].filter((c) => c.startsWith('is-variant-')).forEach((c) => cl.remove(c));
      String(this.data.variant || '').split(/\s+/).filter(Boolean).forEach((v) => cl.add('is-variant-' + v));
      this.appliedStyle.forEach((k) => this.el.style.removeProperty(k));
      const style = this.data.style || {};
      this.appliedStyle = Object.keys(style);
      for (const [k, v] of Object.entries(style)) this.el.style.setProperty(k, v);
    }

    /* Ganchos (sobrescritos pelas subclasses) */
    render() {}
    beforeIn() {}
    afterIn() {}
    beforeOut() {}
    afterOut() {}
    onRetrigger() {}

    async show(patch, opts = {}) {
      if (this.visible) {
        if (patch && Object.keys(patch).length) await this.update(patch, opts);
        this.onRetrigger(opts);
        return;
      }
      if (patch) this.setData(patch);
      const token = ++this.token;
      this.render({ fresh: true });
      this.beforeIn(opts);
      if (opts.cut) { this.setState('in'); this.afterIn(opts); return; }
      this.setState('entering');
      await animationsDone(this.el);
      if (token !== this.token) return;
      this.setState('in');
      this.afterIn(opts);
    }

    async hide(opts = {}) {
      if (!this.visible) {
        if (opts.cut && this.state === 'leaving') { ++this.token; this.setState('out'); this.afterOut(opts); }
        return;
      }
      const token = ++this.token;
      this.beforeOut(opts);
      if (opts.cut) { this.setState('out'); this.afterOut(opts); return; }
      this.setState('leaving');
      await animationsDone(this.el);
      if (token !== this.token) return;
      this.setState('out');
      this.afterOut(opts);
    }

    async update(patch, opts = {}) {
      const before = JSON.stringify(this.data);
      this.setData(patch);
      if (!this.visible || opts.cut || this.state === 'entering') { this.render(); return; }
      if (JSON.stringify(this.data) === before) return;
      await this.swap();
    }

    /** Troca animada do conteúdo (texto antigo sai, novo entra). */
    async swap() {
      const wrap = this.el.querySelector('.gc-swap');
      if (!wrap) { this.render(); return; }
      const cur = wrap.querySelector('.gc-swap__cur');
      wrap.querySelectorAll('.gc-swap__ghost').forEach((g) => g.remove());
      const ghost = cur.cloneNode(true);
      ghost.classList.remove('gc-swap__cur', 'is-swapping');
      ghost.classList.add('gc-swap__ghost');
      ghost.setAttribute('aria-hidden', 'true');
      wrap.appendChild(ghost);
      cur.classList.remove('is-swapping');
      void cur.offsetWidth; // reinicia a animação
      this.render({ swapping: true });
      cur.classList.add('is-swapping');
      const t = ++this.swapToken;
      await Promise.all([...ghost.getAnimations(), ...cur.getAnimations()].map((a) => a.finished.catch(() => {})));
      ghost.remove();
      if (t === this.swapToken) cur.classList.remove('is-swapping');
    }
  }

  /* ================================================================= TAG */
  class Tag extends GCElement {
    constructor() { super('tag'); this.textEl = this.el.querySelector('.gc-tag__text'); }
    render() { this.textEl.textContent = this.data.text; }
    async update(patch, opts = {}) { this.setData(patch); this.render(); }
  }

  /* ======================================== Barra de texto (título/nome) */
  class Label extends GCElement {
    constructor(id) {
      super(id);
      this.bar = this.el.querySelector('.gc-bar');
      this.cur = this.el.querySelector('.gc-swap__cur');
      this.fitEl = this.cur.querySelector('.gc-fit');
      this.mainEl = this.cur.querySelector('.gc-label__main');
      this.subEl = this.cur.querySelector('.gc-label__sub');
    }
    texts() { return [this.data.text, this.data.sub]; }

    render(info = {}) {
      const [main, sub] = this.texts();
      this.mainEl.textContent = clean(main);
      this.subEl.textContent = clean(sub);
      this.fit(!info.fresh && this.visible);
    }

    /** Ajusta a largura da barra ao texto; comprime se passar do limite. */
    fit(animate) {
      this.fitEl.style.setProperty('--fit-x', '1');
      const cs = getComputedStyle(this.cur);
      const pad = px(cs.paddingLeft) + px(cs.paddingRight);
      const natural = this.fitEl.offsetWidth;
      const max = px(getComputedStyle(this.bar).maxWidth) || 1920;
      const minScale = px(cssVar(this.el, '--min-scale-x')) || 0.6;
      let width = natural + pad;
      if (width > max) {
        this.fitEl.style.setProperty('--fit-x', String(Math.max(minScale, (max - pad) / natural)));
        width = max;
      }
      if (!animate) this.bar.classList.add('no-resize-anim');
      this.bar.style.width = Math.ceil(width) + 'px';
      if (!animate) { void this.bar.offsetWidth; this.bar.classList.remove('no-resize-anim'); }
    }

    relayout() { this.fit(false); }
  }

  class Title extends Label {
    constructor() {
      super('title');
      this.duckEl = this.el.querySelector('.gc-duck');
      this.duckToken = 0;
    }
    /** mode: 'out' (some por baixo do entrevistado) | 'in' (volta) */
    async duck(mode, cut) {
      const t = ++this.duckToken;
      const d = this.duckEl;
      if (mode === 'out') { d.dataset.duck = cut || !this.visible ? 'hidden' : 'out'; return; }
      if (!d.dataset.duck) return;
      if (cut || !this.visible) { d.dataset.duck = ''; return; }
      d.dataset.duck = 'in';
      await Promise.all(d.getAnimations().map((a) => a.finished.catch(() => {})));
      if (t === this.duckToken && d.dataset.duck === 'in') d.dataset.duck = '';
    }
    beforeIn() {
      const name = GC.elements.name;
      if (name && name.visible && name.data.duckTitle) this.duckEl.dataset.duck = 'hidden';
      else this.duckEl.dataset.duck = '';
    }
    afterOut() { this.duckEl.dataset.duck = ''; }
  }

  class Name extends Label {
    constructor() { super('name'); this.timer = null; }
    texts() { return [this.data.name, this.data.role]; }

    startTimer(ms) {
      clearTimeout(this.timer);
      const dur = ms !== undefined ? ms : (Number(this.data.duration) || 0) * 1000;
      if (dur > 0) this.timer = setTimeout(() => this.hide(), dur);
    }
    beforeIn(opts) {
      const title = GC.elements.title;
      if (this.data.duckTitle && title.visible) title.duck('out', opts.cut);
    }
    afterIn(opts) { this.startTimer(opts.remaining); }
    onRetrigger() { if (this.state === 'in') this.startTimer(); }
    async update(patch, opts) {
      await super.update(patch, opts);
      if (this.state === 'in' && !opts.sync) this.startTimer();
    }
    beforeOut(opts) {
      clearTimeout(this.timer);
      const title = GC.elements.title;
      title.duck('in', opts.cut);
    }
  }

  /* ============================================================ HEADLINE */
  class Headline extends GCElement {
    constructor() {
      super('headline');
      this.bar = this.el.querySelector('.gc-bar');
      this.cur = this.el.querySelector('.gc-swap__cur');
      this.measureEl = this.el.querySelector('.gc-hl--measure');
      this.layout = { lines: [''], split: 'none' };
    }

    availWidth() {
      const cs = getComputedStyle(this.cur);
      return this.bar.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
    }

    /** Largura natural de um texto num estilo de linha (1 = linha única). */
    measure(text, lines, cls) {
      const m = this.measureEl;
      m.dataset.lines = String(lines);
      m.dataset.split = 'none';
      m.innerHTML = '';
      const line = document.createElement('div');
      line.className = 'gc-hl__line ' + cls;
      const span = document.createElement('span');
      span.className = 'gc-hl__txt';
      span.textContent = text;
      line.appendChild(span);
      m.appendChild(line);
      return span.offsetWidth;
    }

    /** Decide se o texto é de uma ou duas linhas. */
    computeLayout(text, mode) {
      const raw = String(text || '').replace(/\s+/g, ' ').trim();
      const pipe = raw.indexOf('|');
      if (pipe >= 0) {
        const l1 = clean(raw.slice(0, pipe));
        const l2 = clean(raw.slice(pipe + 1).replace(/\|/g, ' '));
        if (l1 && l2) return { lines: [l1, l2], split: 'pipe' };
        return { lines: [l1 || l2], split: 'none' };
      }
      if (mode === 'single') return { lines: [raw], split: 'none' };

      const avail = this.availWidth();
      if (mode !== 'multi' && this.measure(raw, 1, 'l1') <= avail) return { lines: [raw], split: 'none' };

      const words = raw.split(' ');
      if (words.length < 2) return { lines: [raw], split: 'none' };

      if (mode === 'multi') {
        // forçado em duas linhas: divisão equilibrada
        let best = 1, bestScore = Infinity;
        for (let i = 1; i < words.length; i++) {
          const w1 = this.measure(words.slice(0, i).join(' '), 2, 'l1');
          const w2 = this.measure(words.slice(i).join(' '), 2, 'l2');
          const score = Math.max(w1, w2);
          if (score < bestScore) { bestScore = score; best = i; }
        }
        return { lines: [words.slice(0, best).join(' '), words.slice(best).join(' ')], split: 'auto' };
      }

      // automático: preenche a 1ª linha e o restante desce
      let best = 1;
      for (let i = 1; i < words.length; i++) {
        if (this.measure(words.slice(0, i).join(' '), 2, 'l1') <= avail) best = i; else break;
      }
      return { lines: [words.slice(0, best).join(' '), words.slice(best).join(' ')], split: 'auto' };
    }

    render() {
      this.layout = this.computeLayout(this.data.text, this.data.mode);
      const { lines, split } = this.layout;
      const hl = this.cur;
      hl.dataset.lines = String(lines.length);
      hl.dataset.split = split;
      hl.innerHTML = '';
      lines.forEach((txt, i) => {
        const line = document.createElement('div');
        line.className = 'gc-hl__line l' + (i + 1);
        const span = document.createElement('span');
        span.className = 'gc-hl__txt';
        span.textContent = txt;
        line.appendChild(span);
        hl.appendChild(line);
      });
      this.fitLines();
      this.el.dataset.lines = String(lines.length);
    }

    fitLines() {
      const avail = this.availWidth();
      const minScale = px(cssVar(this.el, '--min-scale-x')) || 0.7;
      this.cur.querySelectorAll('.gc-hl__txt').forEach((span) => {
        span.style.setProperty('--fit-x', '1');
        const w = span.offsetWidth;
        if (w > avail) span.style.setProperty('--fit-x', String(Math.max(minScale, avail / w)));
      });
    }

    relayout() { this.render(); }
  }

  /* ============================================================== TICKER */
  class Ticker extends GCElement {
    constructor() {
      super('ticker');
      this.viewport = this.el.querySelector('.gc-ticker__viewport');
      this.strip = this.el.querySelector('.gc-ticker__strip');
      this.x = 0;
      this.stripW = 0;
      this.running = false;
      this.pending = false;
      this.last = 0;
      this.tick = this.tick.bind(this);
    }

    build() {
      const { items, separator } = this.data;
      const frag = document.createDocumentFragment();
      (items || []).forEach((txt, i) => {
        if (i > 0 && separator) {
          const sep = document.createElement('span');
          sep.className = 'gc-ticker__sep';
          sep.textContent = separator;
          frag.appendChild(sep);
        }
        const it = document.createElement('span');
        it.className = 'gc-ticker__item';
        it.textContent = clean(txt);
        frag.appendChild(it);
      });
      this.strip.innerHTML = '';
      this.strip.appendChild(frag);
      this.stripW = this.strip.offsetWidth;
      this.pending = false;
    }

    startX() { return this.viewport.clientWidth; }

    /** O texto "sai da tela" ao passar da borda esquerda visível. */
    exitX() {
      const clock = GC.elements.clock;
      if (clock && clock.visible) {
        return Math.max(0, clock.el.offsetLeft + clock.el.offsetWidth - this.el.offsetLeft);
      }
      return 0;
    }

    place() { this.strip.style.transform = `translate3d(${this.x.toFixed(2)}px,0,0)`; }

    render(info = {}) {
      if (info.fresh || !this.running) { this.build(); this.x = this.startX(); this.place(); }
    }

    async update(patch, opts = {}) {
      this.setData(patch);
      const contentChanged = patch && ('items' in patch || 'separator' in patch || 'style' in patch || 'variant' in patch);
      if (!contentChanged) return;
      const apply = (patch && patch.apply) || this.data.apply;
      if (this.running && apply === 'loop' && !opts.cut) { this.pending = true; return; }
      const keepX = this.running && apply !== 'now';
      this.build();
      if (!keepX) this.x = this.startX();
      this.place();
    }

    relayout() { this.stripW = this.strip.offsetWidth; }

    beforeIn() { this.start(); }
    afterOut() { this.stop(); }

    start() {
      if (this.running) return;
      this.running = true;
      this.last = 0;
      requestAnimationFrame(this.tick);
    }
    stop() { this.running = false; }

    tick(t) {
      if (!this.running) return;
      const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 0;
      this.last = t;
      this.x -= (Number(this.data.speed) || 150) * dt;
      if (this.x + this.stripW <= this.exitX()) {
        if (this.pending) this.build();
        this.x = this.startX();
      }
      this.place();
      requestAnimationFrame(this.tick);
    }
  }

  /* ============================================================= RELÓGIO */
  class Clock extends GCElement {
    constructor() {
      super('clock');
      this.textEl = this.el.querySelector('.gc-clock__time');
      this.loop();
    }
    render() { this.textEl.textContent = S.formatClock(new Date(), this.data.format, this.data.timezone); }
    async update(patch) { this.setData(patch); this.render(); }
    loop() {
      this.render();
      setTimeout(() => this.loop(), 1000 - (Date.now() % 1000) + 5);
    }
  }

  /* ========================================================= Controlador */
  const listeners = {};
  const pendingTimers = {};
  let readyResolve;
  const ready = new Promise((r) => { readyResolve = r; });

  const GC = {
    version: '1.0.0',
    elements: {},
    groups: S.clone(S.DEFAULT_GROUPS),
    stagger: 150,
    connected: false,

    /** Executa um comando: { element|group|elements, action, data, cut, delay, stagger } */
    async exec(cmd) {
      await ready;
      if (!cmd || typeof cmd !== 'object') return;
      const action = String(cmd.action || '').toLowerCase();
      if (!S.ACTIONS.includes(action)) { console.warn('[GC] ação inválida', cmd); return; }
      if (cmd.element && cmd.element !== 'all') return this._execElement({ ...cmd, action });
      return this._execGroup({ ...cmd, action });
    },

    _execElement(cmd) {
      const el = this.elements[cmd.element];
      if (!el) { console.warn('[GC] elemento inexistente', cmd.element); return; }
      (pendingTimers[cmd.element] || []).forEach(clearTimeout);
      pendingTimers[cmd.element] = [];
      const data = S.normalizeData(cmd.element, cmd.data || {});
      const opts = { cut: S.toBool(cmd.cut || false) };
      const runIt = () => {
        let action = cmd.action;
        if (action === 'toggle') action = el.visible ? 'out' : 'in';
        if (action === 'in') return el.show(data, opts);
        if (action === 'out') { if (Object.keys(data).length) el.setData(data); return el.hide(opts); }
        if (action === 'update') return el.update(data, opts);
      };
      const delay = Math.max(0, Number(cmd.delay) || 0);
      if (delay > 0) pendingTimers[cmd.element].push(setTimeout(runIt, delay));
      else return runIt();
    },

    _execGroup(cmd) {
      let list;
      if (cmd.element === 'all') cmd.group = 'all';
      if (cmd.group) list = this.groups[cmd.group];
      else if (cmd.elements) list = (Array.isArray(cmd.elements) ? cmd.elements : String(cmd.elements).split(',')).map((s) => s.trim());
      if (!list) { console.warn('[GC] grupo inexistente', cmd.group); return; }
      list = list.filter((e) => this.elements[e]);
      if (cmd.action === 'update') return;
      const gdata = cmd.data || {};
      list.forEach((e) => { if (gdata[e]) this.elements[e].setData(S.normalizeData(e, gdata[e])); });
      let action = cmd.action;
      if (action === 'toggle') action = list.some((e) => !S.TRANSIENT.includes(e) && this.elements[e].visible) ? 'out' : 'in';
      const targets = action === 'in'
        ? list.filter((e) => !S.TRANSIENT.includes(e) && S.hasContent(e, this.elements[e].data))
        : list.filter((e) => this.elements[e].visible).reverse();
      const stagger = cmd.stagger !== undefined ? Number(cmd.stagger) || 0 : this.stagger;
      const cut = S.toBool(cmd.cut || false);
      targets.forEach((e, i) => this._execElement({ element: e, action, cut, delay: (Number(cmd.delay) || 0) + (cut ? 0 : i * stagger) }));
    },

    /** Aplica o estado completo do servidor (ao conectar/reconectar). */
    async sync(snapshot) {
      await ready;
      if (!snapshot || !snapshot.elements) return;
      if (snapshot.groups) this.groups = snapshot.groups;
      for (const id of S.ELEMENTS) {
        const s = snapshot.elements[id];
        const el = this.elements[id];
        if (!s || !el) continue;
        (pendingTimers[id] || []).forEach(clearTimeout);
        pendingTimers[id] = [];
        const data = S.normalizeData(id, s.data || {});
        let visible = !!s.visible;
        let remaining;
        if (id === 'name' && visible && s.until) {
          remaining = s.until - (snapshot.serverTime || Date.now());
          if (remaining <= 0) visible = false;
        }
        if (visible) {
          if (el.visible) await el.update(data, { cut: true, sync: true });
          else await el.show(data, { cut: true, remaining });
        } else {
          el.setData(data);
          if (el.visible || el.state === 'leaving') await el.hide({ cut: true });
          else el.render({ fresh: true });
        }
      }
    },

    /* Atalhos */
    in(element, data, opts = {}) { return this.exec({ element, action: 'in', data, ...opts }); },
    out(element, opts = {}) { return this.exec({ element, action: 'out', ...opts }); },
    toggle(element, data, opts = {}) { return this.exec({ element, action: 'toggle', data, ...opts }); },
    update(element, data, opts = {}) { return this.exec({ element, action: 'update', data, ...opts }); },
    group(group, action, opts = {}) { return this.exec({ group, action, ...opts }); },
    clear() { return this.exec({ group: 'all', action: 'out', cut: true }); },

    state() {
      const out = {};
      for (const [id, el] of Object.entries(this.elements)) out[id] = { state: el.state, visible: el.visible, data: el.data };
      return out;
    },

    relayout() { Object.values(this.elements).forEach((el) => el.relayout && el.relayout()); },

    on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
    _emit(evt, payload) { (listeners[evt] || []).forEach((fn) => { try { fn(payload); } catch (e) { console.error(e); } }); },
  };
  window.GC = GC;

  /* ============================================================ Início */
  GC.elements.ticker = new Ticker();
  GC.elements.clock = new Clock();
  GC.elements.headline = new Headline();
  GC.elements.title = new Title();
  GC.elements.name = new Name();
  GC.elements.tag = new Tag();

  // Opções de pré-visualização pela URL
  if (qs.get('bg')) {
    const bg = qs.get('bg');
    if (bg === 'checker') document.body.dataset.bg = 'checker';
    else document.body.style.background = /^[0-9a-f]{3,8}$/i.test(bg) ? '#' + bg : bg;
  }
  if (qs.get('guides') === '1') {
    const g = document.createElement('div');
    g.className = 'gc-guides';
    g.innerHTML = '<div class="g-action"></div><div class="g-title"></div><div class="g-cross"></div>';
    stage.appendChild(g);
  }
  if (qs.get('fit') === '1') {
    root.classList.add('is-fit');
    const fit = () => { stage.style.transform = `scale(${Math.min(innerWidth / 1920, innerHeight / 1080)})`; };
    addEventListener('resize', fit);
    fit();
  }
  let statusEl = null;
  if (qs.get('debug') === '1') {
    statusEl = document.createElement('div');
    statusEl.className = 'gc-status';
    statusEl.textContent = 'offline';
    document.body.appendChild(statusEl);
  }
  const setOnline = (on) => {
    GC.connected = on;
    if (statusEl) { statusEl.classList.toggle('is-online', on); statusEl.textContent = on ? 'conectado' : 'reconectando…'; }
  };

  // Carrega todas as fontes declaradas antes do primeiro desenho, para que
  // a medição de largura (multiline/compressão) seja exata.
  const fontLoads = [];
  document.fonts.forEach((f) => fontLoads.push(f.load().catch(() => {})));
  Promise.race([
    Promise.all(fontLoads).then(() => document.fonts.ready),
    new Promise((r) => setTimeout(r, 3000)),
  ]).then(() => {
    Object.values(GC.elements).forEach((el) => el.render({ fresh: true }));
    readyResolve();
  });
  document.fonts.addEventListener('loadingdone', () => GC.relayout());

  // Conexão com o servidor (Server-Sent Events)
  function connect() {
    if (qs.get('standalone') === '1' || location.protocol === 'file:' || !window.EventSource) return;
    const base = (qs.get('server') || '').replace(/\/$/, '');
    const es = new EventSource(base + '/api/events?client=playout');
    es.addEventListener('open', () => setOnline(true));
    es.addEventListener('error', () => setOnline(false));
    es.addEventListener('sync', (e) => { setOnline(true); GC.sync(JSON.parse(e.data)); });
    es.addEventListener('command', (e) => GC.exec(JSON.parse(e.data)));
  }
  connect();
})();

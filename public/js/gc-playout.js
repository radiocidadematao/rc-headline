/* ==========================================================================
   RC HEADLINE — Motor do Playout (v2)
   Recebe comandos e layout do servidor (Server-Sent Events), reporta o
   estado real de volta e expõe uma API JavaScript em window.GC.
   ========================================================================== */
(function () {
  'use strict';

  const S = window.GCSchema;
  const qs = new URLSearchParams(location.search);
  const root = document.documentElement;
  const stage = document.getElementById('gc-stage');

  /* ============================================================ Utilidades */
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
  const serverNow = () => Date.now() + GC.clockOffset;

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
      updateAnchors();
      GC._emit('state', { element: this.id, state: s });
      reportSoon();
    }

    /** Mescla dados e aplica variante, efeitos e estilos. Não redesenha. */
    setData(patch) {
      this.data = S.mergeData(this.data, patch || {});
      const cl = this.el.classList;
      [...cl].filter((c) => c.startsWith('is-variant-')).forEach((c) => cl.remove(c));
      String(this.data.variant || '').split(/\s+/).filter(Boolean).forEach((v) => cl.add('is-variant-' + v));
      const ds = this.el.dataset;
      if (this.data.effectIn) ds.fxIn = this.data.effectIn; else delete ds.fxIn;
      if (this.data.effectOut) ds.fxOut = this.data.effectOut; else delete ds.fxOut;
      if (this.data.effectSwap) ds.fxSwap = this.data.effectSwap; else delete ds.fxSwap;
      this.applyStyles();
    }

    /** Variáveis do layout (perfil + ajustes) + "style" do disparo. */
    applyStyles() {
      this.appliedStyle.forEach((k) => this.el.style.removeProperty(k));
      const merged = Object.assign({}, (GC.look.vars || {})[this.id] || {}, this.data.style || {});
      this.appliedStyle = Object.keys(merged);
      for (const [k, v] of Object.entries(merged)) this.el.style.setProperty(k, v);
    }

    render() {}
    relayout() { this.render(); }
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

    /** Troca animada do conteúdo: o texto antigo sai, o novo entra. */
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
      void cur.offsetWidth;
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
    async update(patch) { this.setData(patch); this.render(); }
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
    constructor() { super('title'); this.duckEl = this.el.querySelector('.gc-duck'); this.duckToken = 0; }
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
      this.duckEl.dataset.duck = name && name.visible && name.data.duckTitle ? 'hidden' : '';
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
    async update(patch, opts = {}) {
      await super.update(patch, opts);
      if (this.state === 'in' && !opts.sync) this.startTimer();
    }
    beforeOut(opts) { clearTimeout(this.timer); GC.elements.title.duck('in', opts.cut); }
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
    /** Decide entre uma e duas linhas. */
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
        let best = 1, bestScore = Infinity;
        for (let i = 1; i < words.length; i++) {
          const score = Math.max(this.measure(words.slice(0, i).join(' '), 2, 'l1'), this.measure(words.slice(i).join(' '), 2, 'l2'));
          if (score < bestScore) { bestScore = score; best = i; }
        }
        return { lines: [words.slice(0, best).join(' '), words.slice(best).join(' ')], split: 'auto' };
      }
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
      reportSoon();
    }
    fitLines() {
      const avail = this.availWidth();
      const minScale = px(cssVar(this.el, '--min-scale-x')) || 0.7;
      this.layout.scale = [];
      this.cur.querySelectorAll('.gc-hl__txt').forEach((span) => {
        span.style.setProperty('--fit-x', '1');
        const w = span.offsetWidth;
        const sc = w > avail ? Math.max(minScale, avail / w) : 1;
        if (sc < 1) span.style.setProperty('--fit-x', String(sc));
        this.layout.scale.push(Math.round(sc * 1000) / 1000);
      });
      this.layout.overflow = this.layout.scale.some((sc, i) => {
        const span = this.cur.querySelectorAll('.gc-hl__txt')[i];
        return span && span.offsetWidth * sc > avail + 1;
      });
    }
  }

  /* ============================================================== TICKER */
  class Ticker extends GCElement {
    constructor() {
      super('ticker');
      this.viewport = this.el.querySelector('.gc-ticker__viewport');
      this.strip = this.el.querySelector('.gc-ticker__strip');
      this.x = 0; this.stripW = 0; this.running = false; this.pending = false; this.last = 0;
      this.loops = 0;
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
    /** O texto "sai da tela" ao passar da borda esquerda visível (relógio). */
    exitX() {
      const clock = GC.elements.clock;
      if (clock && clock.visible) return Math.max(0, clock.el.offsetLeft + clock.el.offsetWidth - this.el.offsetLeft);
      return 0;
    }
    place() { this.strip.style.transform = `translate3d(${this.x.toFixed(2)}px,0,0)`; }
    render(info = {}) {
      if (info.fresh || !this.running) { this.build(); this.x = this.startX(); this.place(); }
    }
    async update(patch, opts = {}) {
      this.setData(patch);
      const changed = patch && ('items' in patch || 'separator' in patch || 'style' in patch || 'variant' in patch);
      if (!changed) return;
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
    start() { if (this.running) return; this.running = true; this.last = 0; requestAnimationFrame(this.tick); }
    stop() { this.running = false; }
    tick(t) {
      if (!this.running) return;
      const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 0;
      this.last = t;
      this.x -= (Number(this.data.speed) || 150) * dt;
      if (this.x + this.stripW <= this.exitX()) {
        if (this.pending) this.build();
        this.x = this.startX();
        this.loops++;
      }
      this.place();
      requestAnimationFrame(this.tick);
    }
  }

  /* ============================================================= RELÓGIO */
  class Clock extends GCElement {
    constructor() { super('clock'); this.textEl = this.el.querySelector('.gc-clock__time'); }
    render() { this.textEl.textContent = S.formatClock(new Date(serverNow()), this.data.format, this.data.timezone); }
    async update(patch) { this.setData(patch); this.render(); }
    tickSecond() { this.render(); }
  }

  /* ============================================================ AO VIVO */
  class Live extends GCElement {
    constructor() {
      super('live');
      this.cur = this.el.querySelector('.gc-swap__cur');
    }
    render() {
      const d = this.data;
      const q = (s) => this.cur.querySelector(s);
      q('.gc-live__label-text').textContent = clean(S.liveLabel(d));
      q('.gc-live__loc').textContent = clean(d.location);
      q('.gc-live__detail').textContent = clean(d.detail);
      q('.gc-live__detail').hidden = !clean(d.detail);
      q('.gc-live__info').hidden = !clean(d.location) && !clean(d.detail);
      this.renderTime();
      const cl = this.el.classList;
      [...cl].filter((c) => c.startsWith('is-kind-')).forEach((c) => cl.remove(c));
      if (d.kind) cl.add('is-kind-' + d.kind);
      this.el.dataset.dot = d.dot ? '1' : '0';
    }
    renderTime() {
      const t = this.cur.querySelector('.gc-live__time');
      if (this.data.showTime) { t.hidden = false; t.textContent = S.formatClock(new Date(serverNow()), 'HH:mm', this.data.timezone); }
      else { t.hidden = true; t.textContent = ''; }
    }
    tickSecond() { if (this.data.showTime) this.renderTime(); }
  }

  /* ============================================================ CRÉDITO */
  class Credit extends GCElement {
    constructor() { super('credit'); this.cur = this.el.querySelector('.gc-swap__cur'); }
    render() {
      const pre = clean(this.data.prefix);
      this.cur.querySelector('.gc-credit__prefix').textContent = pre ? pre + ':' : '';
      this.cur.querySelector('.gc-credit__text').textContent = clean(this.data.text);
    }
  }

  /* =========================================================== CONTAGEM */
  class Countdown extends GCElement {
    constructor() {
      super('countdown');
      this.labelEl = this.el.querySelector('.gc-countdown__label');
      this.valueEl = this.el.querySelector('.gc-countdown__value');
      this.autoHidden = false;
    }
    value() { return S.countdownValue(this.data, serverNow()); }
    render() {
      this.labelEl.textContent = clean(this.data.label);
      this.renderValue();
    }
    renderValue() {
      const v = this.value();
      if (this.valueEl.textContent !== v.text) this.valueEl.textContent = v.text;
      this.el.dataset.ended = v.ended ? '1' : '0';
      if (v.ended && this.data.endAction === 'hide' && this.state === 'in' && !this.autoHidden) {
        this.autoHidden = true;
        this.hide();
      }
      if (!v.ended) this.autoHidden = false;
    }
    async update(patch, opts = {}) { this.setData(patch); this.render(); }
    tickFast() { this.renderValue(); }
  }

  /* =============================================================== LOGO */
  class Logo extends GCElement {
    constructor() {
      super('logo');
      this.img = this.el.querySelector('.gc-logo__img');
      this.img.addEventListener('load', () => updateAnchors());
    }
    applyStyles() {
      super.applyStyles();
      const d = this.data;
      const set = { '--offset-x': (Number(d.x) || 0) + 'px', '--offset-y': (Number(d.y) || 0) + 'px', '--logo-scale': String(Number(d.scale) || 1) };
      for (const [k, v] of Object.entries(set)) { this.el.style.setProperty(k, v); this.appliedStyle.push(k); }
      this.el.dataset.anchor = d.anchor || 'lowerthird';
      updateAnchors();
    }
    render() {
      const src = this.data.src || '';
      if (src) { if (this.img.getAttribute('src') !== src) this.img.setAttribute('src', src); this.img.hidden = false; }
      else { this.img.removeAttribute('src'); this.img.hidden = true; }
      this.img.alt = this.data.alt || '';
    }
    async update(patch) { this.setData(patch); this.render(); }
  }

  /* ====================================================== PLANTÃO DESTAQUE */
  class Breaking extends GCElement {
    constructor() { super('breaking'); this.cur = this.el.querySelector('.gc-swap__cur'); }
    render() {
      const q = (x) => this.cur.querySelector(x);
      q('.gc-breaking__label-text').textContent = clean(this.data.label);
      q('.gc-breaking__label').hidden = !clean(this.data.label);
      q('.gc-breaking__text').textContent = clean(this.data.text);
      q('.gc-breaking__sub').textContent = clean(this.data.sub);
    }
  }

  /* ======================================================= QUADRO DE DADOS */
  class Infobox extends GCElement {
    constructor() { super('infobox'); this.cur = this.el.querySelector('.gc-swap__cur'); }
    render() {
      const q = (x) => this.cur.querySelector(x);
      q('.gc-infobox__head').textContent = clean(this.data.title);
      q('.gc-infobox__foot').textContent = clean(this.data.footer);
      const box = q('.gc-infobox__rows');
      box.innerHTML = '';
      (this.data.rows || []).slice(0, 8).forEach((line) => {
        const [l, v, d] = String(line).split('|').map(clean);
        const row = document.createElement('div'); row.className = 'gc-infobox__row';
        const a = document.createElement('span'); a.className = 'gc-infobox__l'; a.textContent = l || '';
        const b = document.createElement('span'); b.className = 'gc-infobox__v'; b.textContent = v || '';
        row.append(a, b);
        if (d) {
          const c = document.createElement('span');
          c.className = 'gc-infobox__d' + (/^[+▲↑]/.test(d) ? ' up' : /^[-−▼↓]/.test(d) ? ' down' : '');
          c.textContent = d; row.append(c);
        }
        box.append(row);
      });
    }
  }

  /* ================================================================ CITAÇÃO */
  class Quote extends GCElement {
    constructor() { super('quote'); this.cur = this.el.querySelector('.gc-swap__cur'); }
    render() {
      const q = (x) => this.cur.querySelector(x);
      q('.gc-quote__text').textContent = clean(this.data.text);
      q('.gc-quote__author').textContent = clean(this.data.author);
      q('.gc-quote__role').textContent = clean(this.data.role);
    }
  }

  /* ========================================================= REDES SOCIAIS */
  // Ícones genéricos desenhados aqui (não são as logos das marcas). Para usar
  // as logos oficiais, coloque public/img/social/<rede>.svg (ou .png).
  const SOC_SVG = {
    whatsapp: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.6 4v-4H6.5A2.5 2.5 0 0 1 4 13.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="8.5" cy="9.5" r="1.3" fill="currentColor"/><circle cx="12" cy="9.5" r="1.3" fill="currentColor"/><circle cx="15.5" cy="9.5" r="1.3" fill="currentColor"/>',
    youtube: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 8.2v7.6l6-3.8z" fill="currentColor"/>',
    instagram: '<path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h2.6l1.5-2.2h5.8L16.4 7H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12.8" r="3.4" fill="none" stroke="currentColor" stroke-width="2"/>',
    facebook: '<circle cx="9" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="17" cy="9" r="2.3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16.5 13.6c2.6.2 4.5 2 4.5 4.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    x: '<path d="M5 5h3.5L19 19h-3.5z" fill="currentColor"/><path d="M5 19l6-6.5M13 11l6-6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    tiktok: '<path d="M14 4v10.5a3.5 3.5 0 1 1-3.5-3.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M14 4c.6 2.6 2.4 4 5 4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    site: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 12h18M12 3c2.5 2.6 3.6 5.6 3.6 9s-1.1 6.4-3.6 9c-2.5-2.6-3.6-5.6-3.6-9S9.5 5.6 12 3z" fill="none" stroke="currentColor" stroke-width="1.8"/>',
    email: '<rect x="3" y="5.5" width="18" height="13" rx="1.8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.8 6.5l8.2 6.2 8.2-6.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    telefone: '<path d="M6.6 3.5l2.6 4-1.7 2.1a12 12 0 0 0 6.9 6.9l2.1-1.7 4 2.6-1.3 3.1c-.4.9-1.3 1.4-2.3 1.2C10 20.4 3.6 14 2.3 7.1c-.2-1 .3-1.9 1.2-2.3z" fill="currentColor"/>',
  };
  class Social extends GCElement {
    constructor() { super('social'); this.cur = this.el.querySelector('.gc-swap__cur'); this.timer = null; this.idx = 0; }
    entries() {
      const d = this.data;
      if (!d.mode || d.mode === 'single') return d.handle ? [{ network: d.network || 'site', handle: d.handle }] : [];
      return S.parseNetworks(d.networks);
    }
    icon(net) {
      const box = document.createElement('span');
      box.className = 'gc-soc__icon';
      const info = S.SOCIAL_NETWORKS[net] || S.SOCIAL_NETWORKS.site;
      box.style.setProperty('--net', info.color);
      const official = (GC.socialIcons || {})[net];
      if (official) { const img = document.createElement('img'); img.src = official; img.alt = ''; box.classList.add('is-official'); box.append(img); }
      else box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${SOC_SVG[net] || SOC_SVG.site}</svg>`;
      return box;
    }
    render() {
      const d = this.data, mode = d.mode || 'single';
      this.el.dataset.mode = mode;
      this.el.dataset.pos = d.position || 'top-left';
      this.el.dataset.icons = d.icons || 'marca';
      const c = this.cur; c.innerHTML = '';
      const mk = (cls, text) => { const e = document.createElement('div'); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
      if (mode !== 'single' && clean(d.title)) c.append(mk('gc-soc__title', clean(d.title)));
      const list = mk('gc-soc__list');
      this.entries().forEach((n, i) => {
        const item = mk('gc-soc');
        item.style.setProperty('--i', i);
        item.dataset.net = n.network;
        const body = mk('gc-soc__body');
        body.append(mk('gc-soc__net', (S.SOCIAL_NETWORKS[n.network] || {}).label || ''), mk('gc-soc__handle', clean(n.handle)));
        item.append(this.icon(n.network), body);
        list.append(item);
      });
      c.append(list);
      if (clean(d.text)) c.append(mk('gc-social__text', clean(d.text)));
      this.cycle();
    }
    /** Rodízio: uma rede de cada vez. */
    cycle() {
      clearInterval(this.timer); this.timer = null;
      const items = Array.from(this.cur.querySelectorAll('.gc-soc'));
      if (this.data.mode !== 'cycle' || items.length < 2) { items.forEach((x) => x.classList.add('on')); return; }
      this.idx = Math.min(this.idx, items.length - 1);
      items.forEach((x, i) => { x.classList.toggle('on', i === this.idx); x.classList.remove('was'); });
      this.timer = setInterval(() => {
        if (!this.visible) return;
        const all = Array.from(this.cur.querySelectorAll('.gc-soc'));
        if (all.length < 2) return;
        const prev = all[this.idx % all.length];
        this.idx = (this.idx + 1) % all.length;
        all.forEach((x) => x.classList.remove('was'));
        prev.classList.remove('on'); prev.classList.add('was');
        all[this.idx].classList.add('on');
      }, Math.max(2, Number(this.data.interval) || 4) * 1000);
    }
    afterOut() { super.afterOut && super.afterOut(); }
  }

  /* ================================================================ STINGER */
  // Transição de tela cheia: toca a animação inteira e sai sozinho.
  class Stinger extends GCElement {
    constructor() {
      super('stinger');
      this.img = this.el.querySelector('.st-img');
      this.logoBox = this.el.querySelector('.st-logo');
    }
    render() {
      const logo = GC.elements.logo;
      const src = this.data.src || (logo && logo.data.src) || '';
      if (src) { if (this.img.getAttribute('src') !== src) this.img.setAttribute('src', src); this.logoBox.hidden = false; this.el.style.setProperty('--st-mask', `url("${new URL(src, document.baseURI).href}")`); }
      else { this.logoBox.hidden = true; }
      this.el.style.setProperty('--st-dur', (Number(this.data.duration) || 1600) + 'ms');
      const STYLES = ['faixas', 'cortina', 'barras', 'persiana', 'diagonal', 'circulo'];
      this.el.dataset.style = STYLES.includes(this.data.transition) ? this.data.transition : 'faixas';
    }
    async show(patch) {
      if (patch) this.setData(patch);
      this.render();
      const token = ++this.token;
      this.setState('out');
      void this.el.offsetWidth;
      this.setState('entering');
      await animationsDone(this.el);
      if (token !== this.token) return;
      this.setState('out');
    }
    async hide() { ++this.token; this.setState('out'); }
    async update(patch) { this.setData(patch); this.render(); }
  }

  /* ================================================ Ancoragem dinâmica */
  // Sem manchete no ar, o "topo do lower third" desce para cima do ticker:
  // título/GC ficam ancorados ali (e maiores) e o crédito acompanha.
  let lastNoHeadline = null, anchorT = null;
  function updateAnchors() {
    let els;
    try { els = GC.elements; } catch (e) { return; }   // GC ainda não criado
    if (!els || !els.headline) return;
    const noHl = els.headline.state === 'out';
    stage.classList.toggle('no-headline', noHl);
    const logo = els.logo;
    const shift = logo && logo.visible && (logo.data.anchor || 'lowerthird') === 'lowerthird' ? logo.el.offsetWidth + 14 : 0;
    stage.style.setProperty('--credit-shift', shift + 'px');
    if (lastNoHeadline !== null && lastNoHeadline !== noHl) {
      clearTimeout(anchorT);
      const refit = () => ['title', 'name'].forEach((id) => els[id] && els[id].fit(els[id].visible));
      refit();
      anchorT = setTimeout(refit, 420);
    }
    lastNoHeadline = noHl;
  }

  /* ========================================================= Controlador */
  const listeners = {};
  const pendingTimers = {};
  let readyResolve;
  const ready = new Promise((r) => { readyResolve = r; });
  const appliedRootVars = [];

  const GC = {
    version: S.VERSION,
    elements: {},
    groups: S.clone(S.DEFAULT_GROUPS),
    stagger: 150,
    connected: false,
    clockOffset: 0,
    look: { profile: 'normal', variation: 'normal', vars: {} },

    /**
     * Executa um comando: { element|group|elements, action, data, cut, delay, stagger }
     * Ações extras: ticker add/remove, countdown start/pause/reset.
     */
    async exec(cmd) {
      await ready;
      if (!cmd || typeof cmd !== 'object') return;
      if (cmd.serverTime) this.clockOffset = cmd.serverTime - Date.now();
      if (cmd.element && cmd.element !== 'all') return this._execElement(cmd);
      return this._execGroup(cmd);
    },

    _execElement(cmd) {
      const el = this.elements[cmd.element];
      if (!el) { console.warn('[GC] elemento inexistente', cmd.element); return; }
      let action = String(cmd.action || '').toLowerCase();
      // um novo in/out/toggle cancela o que estava agendado para o elemento;
      // um "update" (só dados) não cancela uma entrada/saída já agendada
      // (ex.: fim do campo: "sai" com atraso + "atualiza dados" logo depois)
      if (action !== 'update') { (pendingTimers[cmd.element] || []).forEach(clearTimeout); pendingTimers[cmd.element] = []; }
      else if (!pendingTimers[cmd.element]) pendingTimers[cmd.element] = [];
      let data;
      if (cmd.serverTime) {
        // vindo do servidor: já resolvido, com os dados completos
        data = S.normalizeData(cmd.element, cmd.data || {}, { internal: true });
      } else {
        try {
          const r = S.resolveAction(cmd.element, action, el.data, cmd.data || {}, serverNow());
          action = r.action; data = r.patch;
        } catch (e) { console.warn('[GC]', e.message); return; }
      }
      const opts = { cut: S.toBool(cmd.cut || false) };
      const runIt = () => {
        let a = action;
        if (a === 'toggle') a = el.visible ? 'out' : 'in';
        if (a === 'in') return el.show(data, opts);
        if (a === 'out') { if (Object.keys(data).length) el.setData(data); return el.hide(opts); }
        if (a === 'update') return el.update(data, opts);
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
      const gdata = cmd.data || {};
      list.forEach((e) => { if (gdata[e]) this.elements[e].setData(S.normalizeData(e, gdata[e])); });
      let action = String(cmd.action || '').toLowerCase();
      if (!['in', 'out', 'toggle'].includes(action)) return;
      if (action === 'toggle') action = list.some((e) => !S.TRANSIENT.includes(e) && this.elements[e].visible) ? 'out' : 'in';
      const targets = action === 'in'
        ? list.filter((e) => !S.TRANSIENT.includes(e) && S.hasContent(e, this.elements[e].data))
        : list.filter((e) => this.elements[e].visible).reverse();
      const stagger = cmd.stagger !== undefined ? Number(cmd.stagger) || 0 : this.stagger;
      const cut = S.toBool(cmd.cut || false);
      targets.forEach((e, i) => this._execElement({ element: e, action, cut, delay: (Number(cmd.delay) || 0) + (cut ? 0 : i * stagger) }));
    },

    /** Aplica variáveis de layout (perfil + ajustes ao vivo). */
    async applyLook(look) {
      await ready;
      if (!look) return;
      this.look = { profile: look.profile || 'normal', variation: look.variation || 'normal', variationSource: look.variationSource || 'base', vars: look.vars || {} };
      root.dataset.profile = this.look.profile;
      root.dataset.variation = this.look.variation;          // normal | urgente | critico
      root.dataset.variationSrc = this.look.variationSource;  // base | profile | default
      appliedRootVars.splice(0).forEach((k) => root.style.removeProperty(k));
      for (const [k, v] of Object.entries(this.look.vars.global || {})) { root.style.setProperty(k, v); appliedRootVars.push(k); }
      Object.values(this.elements).forEach((el) => el.applyStyles());
      this.relayout();
      document.fonts.ready.then(() => this.relayout());
      this._emit('look', this.look);
    },

    /** Estado completo do servidor (ao conectar/reconectar). */
    async sync(snapshot) {
      await ready;
      if (!snapshot || !snapshot.elements) return;
      if (snapshot.serverTime) this.clockOffset = snapshot.serverTime - Date.now();
      if (snapshot.groups) this.groups = snapshot.groups;
      if (snapshot.socialIcons) { const changed = JSON.stringify(snapshot.socialIcons) !== JSON.stringify(this.socialIcons || {}); this.socialIcons = snapshot.socialIcons; if (changed && this.elements.social) this.elements.social.render(); }
      if (snapshot.look) await this.applyLook(snapshot.look);
      for (const id of S.ELEMENTS) {
        const s = snapshot.elements[id];
        const el = this.elements[id];
        if (!s || !el) continue;
        (pendingTimers[id] || []).forEach(clearTimeout);
        pendingTimers[id] = [];
        const data = S.normalizeData(id, s.data || {}, { internal: true });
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
      for (const [id, el] of Object.entries(this.elements)) {
        out[id] = { state: el.state, visible: el.visible, text: S.summaryText(id, el.data, serverNow()), data: el.data };
      }
      out.headline.layout = this.elements.headline.layout;
      return out;
    },

    relayout() { Object.values(this.elements).forEach((el) => { try { el.relayout(); } catch (e) { console.error(e); } }); },
    on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
    _emit(evt, payload) { (listeners[evt] || []).forEach((fn) => { try { fn(payload); } catch (e) { console.error(e); } }); },
  };
  window.GC = GC;

  /* ============================================== Report ao servidor */
  const reportEnabled = qs.get('noreport') !== '1' && qs.get('standalone') !== '1' && location.protocol !== 'file:';
  const serverBase = (qs.get('server') || '').replace(/\/$/, '');
  let playoutId;
  try { playoutId = sessionStorage.getItem('gc-playout-id'); } catch (e) { /* sem storage */ }
  if (!playoutId) {
    playoutId = 'po-' + Math.random().toString(36).slice(2, 8);
    try { sessionStorage.setItem('gc-playout-id', playoutId); } catch (e) { /* sem storage */ }
  }
  let reportTimer = null;
  function report() {
    if (!reportEnabled || !GC.elements.headline) return;
    const states = {};
    for (const [id, el] of Object.entries(GC.elements)) states[id] = el.state;
    const hl = GC.elements.headline.layout || {};
    const body = { id: playoutId, states, details: { headline: { lines: hl.lines, split: hl.split, scale: hl.scale, overflow: !!hl.overflow }, profile: GC.look.profile, variation: GC.look.variation } };
    fetch(serverBase + '/api/playout/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  }
  function reportSoon() { clearTimeout(reportTimer); reportTimer = setTimeout(report, 120); }
  if (reportEnabled) setInterval(report, 5000);

  /* ============================================================ Início */
  GC.elements.ticker = new Ticker();
  GC.elements.clock = new Clock();
  GC.elements.headline = new Headline();
  GC.elements.credit = new Credit();
  GC.elements.title = new Title();
  GC.elements.name = new Name();
  GC.elements.live = new Live();
  GC.elements.countdown = new Countdown();
  GC.elements.logo = new Logo();
  GC.elements.breaking = new Breaking();
  GC.elements.infobox = new Infobox();
  GC.elements.quote = new Quote();
  GC.elements.social = new Social();
  GC.elements.stinger = new Stinger();
  GC.elements.tag = new Tag();

  // relógios internos
  (function secondLoop() {
    Object.values(GC.elements).forEach((el) => el.tickSecond && el.tickSecond());
    setTimeout(secondLoop, 1000 - (Date.now() % 1000) + 5);
  })();
  setInterval(() => GC.elements.countdown.tickFast(), 100);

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
    if (statusEl) { statusEl.classList.toggle('is-online', on); statusEl.textContent = on ? `conectado · ${playoutId}` : 'reconectando…'; }
  };

  // Carrega as fontes declaradas antes do primeiro desenho (medição exata)
  const fontLoads = [];
  document.fonts.forEach((f) => fontLoads.push(f.load().catch(() => {})));
  Promise.race([
    Promise.all(fontLoads).then(() => document.fonts.ready),
    new Promise((r) => setTimeout(r, 3000)),
  ]).then(() => {
    Object.values(GC.elements).forEach((el) => { el.setData({}); el.render({ fresh: true }); });
    updateAnchors();
    readyResolve();
    reportSoon();
  });
  document.fonts.addEventListener('loadingdone', () => GC.relayout());

  // Conexão com o servidor (Server-Sent Events)
  function connect() {
    if (qs.get('standalone') === '1' || location.protocol === 'file:' || !window.EventSource) return;
    const es = new EventSource(serverBase + '/api/events?client=playout');
    es.addEventListener('open', () => setOnline(true));
    es.addEventListener('error', () => setOnline(false));
    es.addEventListener('sync', (e) => { setOnline(true); GC.sync(JSON.parse(e.data)); reportSoon(); });
    es.addEventListener('command', (e) => GC.exec(JSON.parse(e.data)));
    es.addEventListener('look', (e) => GC.applyLook(JSON.parse(e.data)));
  }
  connect();
})();

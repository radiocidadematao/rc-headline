/* ==========================================================================
   RC HEADLINE — Esquema compartilhado
   Usado pelo servidor (Node) e pelo playout (navegador) para validar e
   normalizar comandos. Assim, a API REST e a API JavaScript se comportam
   exatamente da mesma forma.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GCSchema = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** Elementos controláveis do GC. */
  const ELEMENTS = ['tag', 'title', 'name', 'headline', 'ticker', 'clock'];

  /** Ações aceitas por elemento e por grupo. */
  const ACTIONS = ['in', 'out', 'toggle', 'update'];

  /**
   * Elementos transitórios não entram em disparos de grupo ("in"), apenas
   * saem com eles ("out"). O entrevistado (name) é transitório por natureza.
   */
  const TRANSIENT = ['name'];

  /** Dados padrão de cada elemento (podem ser sobrescritos no config.json). */
  const DEFAULT_DATA = {
    tag:      { text: 'URGENTE', variant: '', style: {} },
    title:    { text: '', sub: '', variant: '', style: {} },
    name:     { name: '', role: '', duration: 6, duckTitle: true, variant: '', style: {} },
    headline: { text: '', mode: 'auto', variant: '', style: {} },
    ticker:   { items: [], separator: '|', speed: 150, apply: 'loop', variant: '', style: {} },
    clock:    { format: 'HH:mm A', timezone: '', variant: '', style: {} },
  };

  /** Grupos padrão (podem ser redefinidos no config.json). */
  const DEFAULT_GROUPS = {
    lowerthird: ['headline', 'title', 'name'],
    tickerbar: ['ticker', 'clock'],
    all: ['ticker', 'clock', 'headline', 'title', 'name', 'tag'],
  };

  const clone = (o) => JSON.parse(JSON.stringify(o));

  function toBool(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    return ['1', 'true', 'yes', 'sim', 'on'].includes(String(v).trim().toLowerCase());
  }

  function toNum(v, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return undefined;
    return Math.min(max, Math.max(min, n));
  }

  function toStr(v, maxLen) {
    if (v === undefined || v === null) return '';
    if (Array.isArray(v)) v = v[v.length - 1];
    return String(v).slice(0, maxLen || 2000);
  }

  function toVariant(v) {
    return toStr(v, 64).toLowerCase().replace(/[^a-z0-9_ -]/g, '').trim();
  }

  /** Aceita objeto ou JSON. Só propriedades CSS customizadas (--nome). */
  function toStyle(v) {
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch (e) { return {}; }
    }
    const out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const [k, val] of Object.entries(v)) {
      if (!/^--[a-zA-Z0-9_-]{1,64}$/.test(k)) continue;
      const s = String(val).slice(0, 200);
      if (/[;{}<>]/.test(s)) continue;
      out[k] = s;
    }
    return out;
  }

  /** Itens do ticker: array, JSON, ou texto separado por quebra de linha. */
  function toItems(v) {
    if (v === undefined || v === null) return [];
    if (typeof v === 'string') {
      const t = v.trim();
      if (t.startsWith('[')) {
        try { v = JSON.parse(t); } catch (e) { v = t.split(/\r?\n/); }
      } else {
        v = t.split(/\r?\n/);
      }
    }
    if (!Array.isArray(v)) v = [v];
    return v.map((s) => String(s).trim()).filter(Boolean).slice(0, 200).map((s) => s.slice(0, 1000));
  }

  function isValidTimezone(tz) {
    if (!tz) return true;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
  }

  /**
   * Normaliza dados parciais de um elemento. Retorna apenas as chaves
   * reconhecidas que estavam presentes na entrada.
   */
  function normalizeData(element, input) {
    const d = {};
    if (!input || typeof input !== 'object') return d;
    const has = (k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;

    if (has('variant')) d.variant = toVariant(input.variant);
    if (has('style')) d.style = toStyle(input.style);

    switch (element) {
      case 'tag':
        if (has('text')) d.text = toStr(input.text, 120);
        break;
      case 'title':
        if (has('text')) d.text = toStr(input.text, 300);
        if (has('sub')) d.sub = toStr(input.sub, 300);
        break;
      case 'name':
        if (has('name')) d.name = toStr(input.name, 200);
        if (has('text') && !has('name')) d.name = toStr(input.text, 200);
        if (has('role')) d.role = toStr(input.role, 200);
        if (has('duration')) { const n = toNum(input.duration, 0, 3600); if (n !== undefined) d.duration = n; }
        if (has('duckTitle')) d.duckTitle = toBool(input.duckTitle);
        break;
      case 'headline':
        if (has('text')) d.text = toStr(input.text, 600);
        if (has('mode')) {
          const m = toStr(input.mode, 10).toLowerCase();
          if (['auto', 'single', 'multi'].includes(m)) d.mode = m;
        }
        break;
      case 'ticker':
        if (has('items')) d.items = toItems(input.items);
        else if (has('text')) d.items = toItems(toStr(input.text, 20000).split('|').join('\n'));
        if (has('separator')) d.separator = toStr(input.separator, 10);
        if (has('speed')) { const n = toNum(input.speed, 5, 2000); if (n !== undefined) d.speed = n; }
        if (has('apply')) {
          const a = toStr(input.apply, 10).toLowerCase();
          if (['loop', 'now'].includes(a)) d.apply = a;
        }
        break;
      case 'clock':
        if (has('format')) d.format = toStr(input.format, 40) || 'HH:mm A';
        if (has('timezone')) {
          const tz = toStr(input.timezone, 64);
          if (isValidTimezone(tz)) d.timezone = tz;
        }
        break;
    }
    return d;
  }

  /** Mescla dados (style e items são substituídos por inteiro). */
  function mergeData(base, patch) {
    return Object.assign({}, base, patch);
  }

  function hasContent(element, data) {
    switch (element) {
      case 'tag': return !!data.text;
      case 'title': return !!(data.text || data.sub);
      case 'name': return !!(data.name || data.role);
      case 'headline': return !!data.text;
      case 'ticker': return Array.isArray(data.items) && data.items.length > 0;
      default: return true;
    }
  }

  /** Formata a hora. Tokens: HH H hh h mm ss A a */
  function formatClock(date, format, timezone) {
    const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
    if (timezone) opts.timeZone = timezone;
    let parts;
    try { parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date); }
    catch (e) { parts = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date); }
    const get = (t) => Number((parts.find((p) => p.type === t) || {}).value || 0);
    const H = get('hour') % 24, m = get('minute'), s = get('second');
    const h12 = H % 12 === 0 ? 12 : H % 12;
    const pad = (n) => String(n).padStart(2, '0');
    const map = { HH: pad(H), H: String(H), hh: pad(h12), h: String(h12), mm: pad(m), ss: pad(s), A: H < 12 ? 'AM' : 'PM', a: H < 12 ? 'am' : 'pm' };
    // Texto entre colchetes é literal: "HH[h]mm" -> "18h59"
    return String(format || 'HH:mm A').replace(/\[([^\]]*)\]|HH|H|hh|h|mm|ss|A|a/g, (t, lit) => (lit !== undefined ? lit : map[t]));
  }

  return {
    ELEMENTS, ACTIONS, TRANSIENT, DEFAULT_DATA, DEFAULT_GROUPS,
    clone, toBool, toNum, normalizeData, mergeData, hasContent, formatClock,
  };
});

/* ==========================================================================
   RC HEADLINE — Produção (esquema compartilhado)
   Itens do espelho (manchetes, ao vivo, crédito...) e GCs de convidados.
   Usado pelo servidor (normaliza, dispara, calcula ON AIR) e pela página
   producao.html (ON AIR instantâneo a partir do estado em tempo real).
   ========================================================================== */
(function (root, factory) {
  const api = factory(root.GCSchema || (typeof require === 'function' ? require('./gc-schema.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GCProduction = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (S) {
  'use strict';

  /** Tipos de item do espelho. */
  const KINDS = {
    manchete: { label: 'Manchete', icon: 'M', fields: [
      { key: 'title',    type: 'string', label: 'Título (barra acima)', max: 300 },
      { key: 'sub',      type: 'string', label: 'Complemento do título', max: 300 },
      { key: 'headline', type: 'text',   label: 'Manchete ("|" força a 2ª linha)', max: 600 },
      { key: 'mode',     type: 'enum',   label: 'Linhas', options: ['auto', 'single', 'multi'], default: 'auto' },
      { key: 'flag',     type: 'enum',   label: 'Selo junto (tag no canto)', options: ['', 'urgente', 'exclusivo', 'aovivo', 'plantao'], default: '' },
      { key: 'stinger',  type: 'bool',   label: 'Entrar sempre com stinger', default: false },
      { key: 'variation', type: 'variation', label: 'Variação ao entrar no ar', options: ['', 'normal', 'urgente', 'critico'], default: '' },
      { key: 'profile',  type: 'profile', label: 'Perfil ao entrar no ar (vazio = mantém o atual)', default: '' },
    ] },
    live: { label: 'Ao vivo', icon: 'AV', fields: [
      { key: 'kind',     type: 'enum',   label: 'Tipo', options: Object.keys(S.LIVE_KINDS), default: 'aovivo' },
      { key: 'label',    type: 'string', label: 'Rótulo (vazio = pelo tipo)', max: 60 },
      { key: 'location', type: 'string', label: 'Local', max: 120 },
      { key: 'detail',   type: 'string', label: 'Detalhe (repórter, link...)', max: 160 },
      { key: 'showTime', type: 'bool',   label: 'Mostrar hora local', default: false },
      { key: 'timezone', type: 'tz',     label: 'Fuso do local' },
    ] },
    credit: { label: 'Crédito', icon: 'CR', fields: [
      { key: 'prefix', type: 'string', label: 'Prefixo', max: 60, default: 'IMAGENS' },
      { key: 'text',   type: 'string', label: 'Crédito', max: 200 },
    ] },
    title: { label: 'Título', icon: 'T', fields: [
      { key: 'text', type: 'string', label: 'Título', max: 300 },
      { key: 'sub',  type: 'string', label: 'Complemento', max: 300 },
    ] },
    tag: { label: 'Tag', icon: 'TG', fields: [
      { key: 'text',    type: 'string', label: 'Texto', max: 120, default: 'URGENTE' },
      { key: 'variant', type: 'variant', element: 'tag', label: 'Estilo', max: 64 },
    ] },
    clock: { label: 'Relógio', icon: 'RL', fields: [
      { key: 'format',   type: 'string', label: 'Formato (HH mm ss A)', max: 40, default: 'HH:mm A' },
      { key: 'timezone', type: 'tz',     label: 'Fuso horário' },
    ] },
    logo: { label: 'Logo', icon: 'LG', fields: [
      { key: 'src', type: 'string', label: 'Imagem (img/arquivo.png ou URL)', max: 300, default: 'img/a-voz-da-cidade.png' },
    ] },
    ticker: { label: 'Ticker', icon: 'TK', fields: [
      { key: 'items', type: 'list',   label: 'Itens (um por linha)' },
      { key: 'speed', type: 'number', label: 'Velocidade (px/s)', min: 5, max: 2000, step: 5, default: 150 },
    ] },
    breaking: { label: 'Plantão', icon: 'PL', fields: [
      { key: 'label', type: 'string', label: 'Selo', max: 40, default: 'URGENTE' },
      { key: 'text',  type: 'text',   label: 'Texto principal', max: 300 },
      { key: 'sub',   type: 'string', label: 'Linha de apoio', max: 300 },
      { key: 'variation', type: 'variation', label: 'Variação ao entrar no ar', options: ['', 'normal', 'urgente', 'critico'], default: '' },
    ] },
    infobox: { label: 'Dados', icon: 'DD', fields: [
      { key: 'title',  type: 'string', label: 'Título (ex.: Previsão do tempo)', max: 80 },
      { key: 'rows',   type: 'list',   label: 'Linhas: Rótulo | Valor | Variação' },
      { key: 'footer', type: 'string', label: 'Fonte / rodapé', max: 120 },
    ] },
    quote: { label: 'Citação', icon: 'CI', fields: [
      { key: 'text',   type: 'text',   label: 'Citação', max: 400 },
      { key: 'author', type: 'string', label: 'Autor', max: 120 },
      { key: 'role',   type: 'string', label: 'Cargo / contexto', max: 160 },
    ] },
    social: { label: 'Redes', icon: 'RS', fields: [
      { key: 'mode',     type: 'enum',   label: 'Formato', options: S.SOCIAL_MODES.map((m) => m.id), default: 'bar' },
      { key: 'title',    type: 'string', label: 'Título do quadro', max: 80, default: 'SIGA E PARTICIPE' },
      { key: 'networks', type: 'list',   label: 'Redes (uma por linha: rede | perfil)' },
      { key: 'network',  type: 'enum',   label: 'Rede (formato "uma rede")', options: Object.keys(S.SOCIAL_NETWORKS), default: 'whatsapp' },
      { key: 'handle',   type: 'string', label: 'Perfil / número (formato "uma rede")', max: 120 },
      { key: 'text',     type: 'string', label: 'Chamada', max: 160 },
      { key: 'position', type: 'enum',   label: 'Posição', options: S.SOCIAL_POSITIONS.map((m) => m.id), default: 'top-left' },
      { key: 'icons',    type: 'enum',   label: 'Ícones', options: ['marca', 'tema', 'branco'], default: 'marca' },
      { key: 'interval', type: 'number', label: 'Troca no rodízio (s)', min: 2, max: 60, default: 4 },
    ] },
    countdown: { label: 'Contagem', icon: 'CT', fields: [
      { key: 'label',     type: 'string', label: 'Rótulo', max: 80, default: 'AO VIVO EM' },
      { key: 'mode',      type: 'enum',   label: 'Modo', options: ['down', 'up', 'target'], default: 'down' },
      { key: 'duration',  type: 'number', label: 'Duração (s)', min: 0, max: 86400, step: 1, default: 60 },
      { key: 'target',    type: 'string', label: 'Horário alvo (HH:mm)', max: 40 },
      { key: 'endText',   type: 'string', label: 'Texto ao terminar', max: 80 },
      { key: 'endAction', type: 'enum',   label: 'Ao terminar', options: ['hold', 'hide'], default: 'hold' },
    ] },
  };

  /** Campos de um convidado (GC de nome). */
  const GUEST_FIELDS = [
    { key: 'name',     type: 'string', label: 'Nome', max: 200 },
    { key: 'role',     type: 'string', label: 'Função / cargo', max: 200 },
    { key: 'duration', type: 'number', label: 'Tempo em tela (s, 0 = manual)', min: 0, max: 3600, step: 0.5, default: 8 },
  ];

  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  /** Cores de rótulo dos itens (como as cores de clipe de um editor). */
  const COLORS = ['', 'vermelho', 'laranja', 'amarelo', 'verde', 'ciano', 'azul', 'roxo', 'rosa'];
  /** Converte campos antigos: "urgent: true" → "flag: urgente". */
  function legacyData(kind, data) {
    const d = Object.assign({}, data || {});
    if (kind === 'manchete' && d.flag === undefined && S.toBool(d.urgent || false)) d.flag = 'urgente';
    if (kind === 'social' && d.mode === undefined && d.handle) d.mode = 'single';
    return d;
  }
  const eq = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();
  const newId = (p) => p + '-' + Math.random().toString(36).slice(2, 9);

  function normFields(fields, input) {
    const out = {};
    input = input || {};
    for (const f of fields) {
      let v = input[f.key];
      if (v === undefined || v === null) { if (f.default !== undefined) out[f.key] = f.default; else if (f.type === 'list') out[f.key] = []; else if (f.type === 'bool') out[f.key] = false; else if (f.type !== 'number') out[f.key] = ''; continue; }
      switch (f.type) {
        case 'bool': out[f.key] = S.toBool(v); break;
        case 'number': { const n = S.toNum(v, f.min, f.max); out[f.key] = n === undefined ? (f.default || 0) : n; break; }
        case 'enum': case 'variation': { const s = f.type === 'variation' ? S.toVariation(v) : String(v).toLowerCase(); out[f.key] = f.options.includes(s) ? s : (f.default !== undefined ? f.default : f.options[0]); break; }
        case 'variant': out[f.key] = S.toVariant(v); break;
        case 'list': out[f.key] = (Array.isArray(v) ? v : String(v).split(/\r?\n/)).map(clean).filter(Boolean).slice(0, 200); break;
        default: out[f.key] = String(v).slice(0, f.max || 500);
      }
    }
    return out;
  }

  /** Normaliza um item do espelho. Lança erro se o tipo for inválido. */
  function normalizeItem(input, keepId) {
    input = input || {};
    const kind = String(input.kind || '').toLowerCase();
    if (!KINDS[kind]) throw Object.assign(new Error(`tipo de item inválido: "${input.kind}". Use: ${Object.keys(KINDS).join(', ')}`), { status: 400 });
    return {
      id: keepId && input.id ? String(input.id).slice(0, 40) : newId('it'),
      kind,
      label: String(input.label || '').slice(0, 120),
      notes: String(input.notes || '').slice(0, 500),
      color: COLORS.includes(input.color) ? input.color : '',
      data: normFields(KINDS[kind].fields, legacyData(kind, input.data)),
    };
  }

  function normalizeGuest(input, keepId) {
    input = input || {};
    const src = Object.assign({}, input.data || {}, input);
    const g = normFields(GUEST_FIELDS, src);
    if (!clean(g.name)) throw Object.assign(new Error('informe o nome do convidado'), { status: 400 });
    return { id: keepId && input.id ? String(input.id).slice(0, 40) : newId('gc'), kind: 'gc', notes: String(input.notes || '').slice(0, 500), color: COLORS.includes(input.color) ? input.color : '', ...g };
  }

  /* ---------------------------------------------------------- Grupos */
  /** Grupo: conjunto de itens disparados/desligados juntos. */
  function normalizeGroup(input, keepId) {
    input = input || {};
    const name = clean(input.name);
    if (!name) throw Object.assign(new Error('informe o nome do grupo'), { status: 400 });
    const items = [];
    for (const it of (Array.isArray(input.items) ? input.items : []).slice(0, 30)) items.push(normalizeItem(it, true));
    return {
      id: keepId && input.id ? String(input.id).slice(0, 40) : newId('gr'),
      kind: 'group',
      name: name.slice(0, 80),
      structural: S.toBool(input.structural || false),
      stagger: S.toNum(input.stagger === undefined ? 120 : input.stagger, 0, 3000),
      notes: String(input.notes || '').slice(0, 500),
      color: COLORS.includes(input.color) ? input.color : '',
      items,
    };
  }
  function groupCommands(g, op) {
    const out = [];
    const members = op === 'take' ? g.items : g.items.slice().reverse();
    members.forEach((m, i) => {
      const cmds = op === 'take' ? takeCommands(m) : outCommands(m);
      cmds.forEach((c) => out.push({ ...c, delay: (c.delay || 0) + i * (g.stagger || 0) }));
    });
    return out;
  }
  /** 'on' (todos no ar) | 'partial' | 'off' */
  function groupState(g, elements) {
    if (!g.items || !g.items.length) return 'off';
    const n = g.items.filter((m) => isOnAir(m, elements)).length;
    return n === 0 ? 'off' : n === g.items.length ? 'on' : 'partial';
  }
  /** Elementos do playout que um item usa. */
  function elementsOf(item) {
    switch (item.kind) {
      case 'manchete': return ['headline', 'title'].concat(item.data && (item.data.flag || item.data.urgent) ? ['tag'] : []);
      case 'gc': return ['name'];
      case 'group': return [].concat(...(item.items || []).map(elementsOf));
      default: return [item.kind];
    }
  }

  /** Comandos para colocar o item no ar. */
  function takeCommands(item) {
    const d = item.data || item;
    switch (item.kind) {
      case 'manchete': {
        const cmds = [{ element: 'headline', action: 'in', data: { text: d.headline, mode: d.mode || 'auto' } }];
        // tema aplicado ANTES de a manchete entrar, numa transição só
        if (d.profile || d.variation) cmds.unshift({ profile: d.profile || undefined, variation: d.variation || undefined, keepOverrides: true });
        if (clean(d.title) || clean(d.sub)) cmds.push({ element: 'title', action: 'in', data: { text: d.title, sub: d.sub }, delay: 150 });
        else cmds.push({ element: 'title', action: 'out', data: { text: '', sub: '' } });
        const flag = S.FLAGS[d.flag || (d.urgent ? 'urgente' : '')];
        if (flag) cmds.push({ element: 'tag', action: 'in', data: { text: flag.text, variant: flag.variant }, delay: 250 });
        return cmds;
      }
      case 'gc': return [{ element: 'name', action: 'in', data: { name: item.name, role: item.role, duration: item.duration } }];
      case 'live': return [{ element: 'live', action: 'in', data: { kind: d.kind, label: d.label, location: d.location, detail: d.detail, showTime: d.showTime, timezone: d.timezone || undefined } }];
      case 'credit': return [{ element: 'credit', action: 'in', data: { prefix: d.prefix, text: d.text } }];
      case 'title': return [{ element: 'title', action: 'in', data: { text: d.text, sub: d.sub } }];
      case 'tag': return [{ element: 'tag', action: 'in', data: { text: d.text, variant: d.variant } }];
      case 'ticker': return [{ element: 'ticker', action: 'in', data: { items: d.items, speed: d.speed, apply: 'now' } }];
      case 'clock': return [{ element: 'clock', action: 'in', data: { format: d.format, timezone: d.timezone || undefined } }];
      case 'logo': return [{ element: 'logo', action: 'in', data: d.src ? { src: d.src } : {} }];
      case 'group': return groupCommands(item, 'take');
      case 'breaking': {
        const { variation, ...bd } = d;
        const cmds = [{ element: 'breaking', action: 'in', data: bd }];
        if (variation) cmds.unshift({ variation, keepOverrides: true });
        return cmds;
      }
      case 'infobox': case 'quote': case 'social':
        return [{ element: item.kind, action: 'in', data: { ...d } }];
      case 'countdown': return [
        { element: 'countdown', action: 'update', data: { label: d.label, mode: d.mode, duration: d.duration, target: d.target, endText: d.endText, endAction: d.endAction } },
        { element: 'countdown', action: 'reset' },
        { element: 'countdown', action: 'in', data: { autostart: true } },
      ];
      default: return [];
    }
  }

  /** Comandos para tirar o item do ar. */
  function outCommands(item) {
    switch (item.kind) {
      case 'manchete': {
        const c = [{ element: 'title', action: 'out' }, { element: 'headline', action: 'out', delay: 120 }];
        if ((item.data || {}).flag || (item.data || {}).urgent) c.push({ element: 'tag', action: 'out' });
        return c;
      }
      case 'gc': return [{ element: 'name', action: 'out' }];
      case 'group': return groupCommands(item, 'out');
      default: return [{ element: item.kind, action: 'out' }];
    }
  }

  /** O item está no ar? elements = state.elements do servidor. */
  function isOnAir(item, elements) {
    if (!elements) return false;
    const el = (id) => elements[id] || { visible: false, data: {} };
    const d = item.data || {};
    switch (item.kind) {
      case 'manchete': return el('headline').visible && eq(el('headline').data.text, d.headline);
      case 'gc': return el('name').visible && eq(el('name').data.name, item.name) && eq(el('name').data.role, item.role);
      case 'live': return el('live').visible && eq(el('live').data.location, d.location) && eq(el('live').data.detail, d.detail) && el('live').data.kind === d.kind;
      case 'credit': return el('credit').visible && eq(el('credit').data.text, d.text);
      case 'title': return el('title').visible && eq(el('title').data.text, d.text) && eq(el('title').data.sub, d.sub);
      case 'tag': return el('tag').visible && eq(el('tag').data.text, d.text);
      case 'ticker': return el('ticker').visible && (el('ticker').data.items || []).join('|') === (d.items || []).join('|');
      case 'countdown': return el('countdown').visible && eq(el('countdown').data.label, d.label) && Number(el('countdown').data.duration) === Number(d.duration);
      case 'clock': return el('clock').visible;
      case 'logo': return el('logo').visible && (!d.src || el('logo').data.src === d.src);
      case 'group': return groupState(item, elements) === 'on';
      case 'breaking': return el('breaking').visible && eq(el('breaking').data.text, d.text);
      case 'infobox': return el('infobox').visible && eq(el('infobox').data.title, d.title) && (el('infobox').data.rows || []).join('|') === (d.rows || []).join('|');
      case 'quote': return el('quote').visible && eq(el('quote').data.text, d.text);
      case 'social': return el('social').visible && eq(el('social').data.handle, d.handle);
      default: return false;
    }
  }

  /** Texto principal / secundário para listas. */
  function summary(item) {
    const d = item.data || {};
    switch (item.kind) {
      case 'manchete': return { main: d.headline, sub: [d.title, d.sub].filter(clean).join(' · ') };
      case 'gc': return { main: item.name, sub: item.role };
      case 'live': return { main: [S.liveLabel(d), d.location].filter(clean).join(' · '), sub: d.detail };
      case 'credit': return { main: [d.prefix, d.text].filter(clean).join(': '), sub: '' };
      case 'title': return { main: d.text, sub: d.sub };
      case 'tag': return { main: d.text, sub: d.variant };
      case 'ticker': return { main: (d.items || []).join(' | '), sub: `${(d.items || []).length} itens` };
      case 'countdown': return { main: d.label, sub: d.mode === 'target' ? `até ${d.target}` : `${d.duration}s` };
      case 'clock': return { main: 'Relógio', sub: d.format };
      case 'logo': return { main: 'Logo', sub: d.src };
      case 'breaking': return { main: d.text, sub: [d.label, d.sub].filter(clean).join(' · ') };
      case 'infobox': return { main: d.title || 'Quadro de dados', sub: (d.rows || []).map((r) => String(r).split('|')[0].trim()).join(' · ') };
      case 'quote': return { main: d.text, sub: [d.author, d.role].filter(clean).join(' · ') };
      case 'social': return d.mode && d.mode !== 'single'
        ? { main: d.title || 'Redes sociais', sub: S.parseNetworks(d.networks).map((n) => `${S.SOCIAL_NETWORKS[n.network].label} ${n.handle}`).join(' · ') }
        : { main: d.handle, sub: [(S.SOCIAL_NETWORKS[d.network] || {}).label, d.text].filter(clean).join(' · ') };
      case 'group': return { main: item.name, sub: (item.items || []).map((m) => (KINDS[m.kind] || {}).label).join(' + ') };
      default: return { main: '', sub: '' };
    }
  }

  return { KINDS, GUEST_FIELDS, COLORS, normalizeItem, normalizeGuest, normalizeGroup, takeCommands, outCommands, isOnAir, groupState, elementsOf, summary, newId };
});

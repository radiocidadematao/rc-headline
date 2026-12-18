#!/usr/bin/env node
/* ==========================================================================
   RC HEADLINE — Servidor do Playout + API de Controle (v2)
   Node.js >= 18, sem dependências externas.

   • Serve /public (playout.html para o vMix e control.html).
   • API REST em /api/... — GET com query string ou POST com JSON.
   • Envia comandos e mudanças de layout aos playouts por Server-Sent Events
     (/api/events) e guarda o estado completo (state.json).
   • Perfis de exibição (profiles.json), presets (presets.json), log de
     comandos e confirmação de que cada playout está vivo.
   ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const S = require('./public/js/gc-schema.js');
const P = require('./public/js/gc-production.js');

const ROOT = __dirname;
const AUTH = require('./auth');
const GB = require('./guestbook');
const VT = require('./vtauto');
const R = require('./render');        // ffmpeg + Chrome sem janela: exportações e fila de render
const WM = require('./watermark');    // módulo de marca d'água (fotos e vídeos)
const AI = require('./ai');           // Redator IA: sugestões de manchete (ChatGPT, Claude, Gemini…)       // programador de GC automático (VT no PGM do vMix)
const PUBLIC_DIR = path.join(ROOT, 'public');
const FILES = {
  config: path.join(ROOT, 'config.json'),
  state: path.join(ROOT, 'state.json'),
  profiles: path.join(ROOT, 'profiles.json'),
  presets: path.join(ROOT, 'presets.json'),
  productions: path.join(ROOT, 'productions.json'),
};
const USERS_FILE = path.join(ROOT, 'users.json'); // usuários da página de campo
const COMMERCIALS_FILE = path.join(ROOT, 'commercials.json'); // clientes e GCs dos comerciais
const FIELD_FILE = path.join(ROOT, 'field.json');             // dados de cada usuário de campo
let fieldDb = null;   // carregado depois de readJson (abaixo)
const ASRUN_DIR = path.join(ROOT, 'asrun');     // relatório as-run (CSV por dia)
const BACKUP_DIR = path.join(ROOT, 'backups');  // backups automáticos do projeto
const NAME_ANIM_MARGIN_MS = 800;
const PLAYOUT_STALE_MS = 15000;
const LOG_SIZE = 300;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

class ApiError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra || null; }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') console.error(`[arquivo] erro ao ler ${path.basename(file)}:`, e.message);
    return fallback;
  }
}
const writeTimers = {};
function writeJson(file, data) {
  clearTimeout(writeTimers[file]);
  writeTimers[file] = setTimeout(() => {
    fs.writeFile(file, JSON.stringify(data, null, 2), (err) => err && console.error('[arquivo]', err.message));
  }, 200);
}

/* ================================================================ Config */
function loadConfig() {
  const user = readJson(FILES.config, {});
  const cfg = { port: 8088, host: '0.0.0.0', token: '', persistState: true, stagger: 150, defaultProfile: 'normal', ...user };
  cfg.port = Number(process.env.PORT || cfg.port);
  if (process.env.GC_TOKEN) cfg.token = process.env.GC_TOKEN;
  cfg.groups = { ...S.DEFAULT_GROUPS, ...(user.groups || {}) };
  for (const [g, list] of Object.entries(cfg.groups)) {
    cfg.groups[g] = (Array.isArray(list) ? list : []).filter((e) => S.ELEMENTS.includes(e));
  }
  cfg.defaults = {};
  for (const el of S.ELEMENTS) {
    cfg.defaults[el] = S.mergeData(S.clone(S.DEFAULT_DATA[el]), S.normalizeData(el, (user.defaults || {})[el]));
  }
  return cfg;
}
const config = loadConfig();
fieldDb = readJson(FIELD_FILE, {});

/* ============================================================== Perfis */
function sanitizeProfile(id, p) {
  if (!ID_RE.test(id)) throw new ApiError(400, 'id inválido: use letras minúsculas, números, "-" ou "_" (até 40)');
  p = p && typeof p === 'object' ? p : {};
  const out = {
    id,
    name: String(p.name || id).slice(0, 80),
    description: String(p.description || '').slice(0, 300),
    vars: {},
    data: {},
  };
  for (const scope of S.LAYOUT_SCOPES) {
    const st = S.toStyle((p.vars || {})[scope]);
    if (Object.keys(st).length) out.vars[scope] = st;
  }
  for (const el of S.ELEMENTS) {
    const d = S.normalizeData(el, (p.data || {})[el]);
    if (Object.keys(d).length) out.data[el] = d;
  }
  out.variations = {};
  for (const v of ['urgente', 'critico']) {
    const src = (p.variations || {})[v];
    if (src && typeof src === 'object') out.variations[v] = sanitizeLayer(src);
  }
  return out;
}
/** Camada de variação (URGENTE / CRÍTICO) de um perfil. */
function sanitizeLayer(src) {
  const layer = { name: String(src.name || '').slice(0, 80), description: String(src.description || '').slice(0, 300), vars: {}, data: {} };
  for (const scope of S.LAYOUT_SCOPES) {
    const st = S.toStyle((src.vars || {})[scope]);
    if (Object.keys(st).length) layer.vars[scope] = st;
  }
  for (const el of S.ELEMENTS) {
    const d = S.normalizeData(el, (src.data || {})[el]);
    if (el === 'logo') ['anchor', 'x', 'y', 'scale'].forEach((k) => delete d[k]);
    if (Object.keys(d).length) layer.data[el] = d;
  }
  return layer;
}
/**
 * Perfis antigos (v2.4) com variação no id — "avozdacidade-urgente",
 * "avozdacidade-dark", "extraordinaria", "acidente" — viram variações do
 * perfil base (se ele não tiver a sua).
 */
function foldLegacyProfiles(raw) {
  raw = { ...(raw || {}) };
  const exists = (id) => !!raw[id] && !S.LEGACY_PROFILES[id];
  for (const id of Object.keys(raw)) {
    if (exists(id) && !/-/.test(id)) continue;
    const sp = S.splitProfileId(id, (x) => x !== id && exists(x));
    if (!sp || !sp.variation || sp.variation === 'normal') continue;
    const base = raw[sp.profile] = { ...raw[sp.profile] };
    base.variations = { ...(base.variations || {}) };
    if (!base.variations[sp.variation]) {
      const src = raw[id] || {};
      base.variations[sp.variation] = { name: src.name || '', description: src.description || '', vars: src.vars, data: src.data };
    }
    delete raw[id];
    console.log(`[perfis] "${id}" convertido em variação ${S.VARIATION_LABELS[sp.variation]} de "${sp.profile}"`);
  }
  return raw;
}

let profiles = {};
(function loadProfiles() {
  const raw = foldLegacyProfiles(readJson(FILES.profiles, {}));
  for (const [id, p] of Object.entries(raw)) {
    try { profiles[id] = sanitizeProfile(id, p); } catch (e) { console.error('[perfis]', id, e.message); }
  }
  if (!profiles.normal) profiles.normal = sanitizeProfile('normal', { name: 'Normal', description: 'Tema padrão do theme.css' });
})();
const saveProfiles = () => { writeJson(FILES.profiles, profiles); scheduleBackup(); };
/** Resumo de um perfil para listas (com as três variações). */
function profileInfo(p) {
  const variations = {};
  for (const v of S.VARIATIONS) {
    const own = v !== 'normal' && p.variations[v];
    variations[v] = { label: S.VARIATION_LABELS[v], name: v === 'normal' ? 'Normal' : (own ? own.name : '') || S.DEFAULT_VARIATIONS[v].name, custom: v === 'normal' || !!own };
  }
  return { id: p.id, name: p.name, description: p.description, active: p.id === state.look.profile, variations };
}

/* ============================================================= Presets */
function sanitizePreset(id, p) {
  if (!ID_RE.test(id)) throw new ApiError(400, 'id inválido: use letras minúsculas, números, "-" ou "_" (até 40)');
  p = p && typeof p === 'object' ? p : {};
  const commands = Array.isArray(p.commands) ? p.commands : [];
  if (!commands.length) throw new ApiError(400, 'o preset precisa de "commands": [ ... ]');
  if (commands.length > 50) throw new ApiError(400, 'máximo de 50 comandos por preset');
  commands.forEach((c, i) => {
    if (!c || typeof c !== 'object') throw new ApiError(400, `comando ${i} inválido`);
    if (c.preset) throw new ApiError(400, 'um preset não pode chamar outro preset');
  });
  return { id, name: String(p.name || id).slice(0, 80), description: String(p.description || '').slice(0, 300), commands };
}
let presets = {};
(function loadPresets() {
  const raw = readJson(FILES.presets, {});
  for (const [id, p] of Object.entries(raw)) {
    try { presets[id] = sanitizePreset(id, p); } catch (e) { console.error('[presets]', id, e.message); }
  }
})();
const savePresets = () => { writeJson(FILES.presets, presets); scheduleBackup(); };

/* ============================================================ Produções */
// Espelhos de programa: manchetes e widgets pré-programados + GCs de convidados.
function sanitizeProduction(id, p, keepIds) {
  if (!ID_RE.test(id)) throw new ApiError(400, 'id inválido: use letras minúsculas, números, "-" ou "_" (até 40)');
  p = p && typeof p === 'object' ? p : {};
  const items = [], guests = [], groups = [];
  for (const g of (Array.isArray(p.groups) ? p.groups : []).slice(0, 100)) {
    try { groups.push(P.normalizeGroup(g, keepIds)); } catch (e) { if (!keepIds) throw new ApiError(400, e.message); }
  }
  for (const it of (Array.isArray(p.items) ? p.items : []).slice(0, 500)) {
    try { items.push(P.normalizeItem(it, keepIds)); } catch (e) { if (!keepIds) throw new ApiError(400, e.message); }
  }
  for (const g of (Array.isArray(p.guests) ? p.guests : []).slice(0, 500)) {
    try { guests.push(P.normalizeGuest(g, keepIds)); } catch (e) { if (!keepIds) throw new ApiError(400, e.message); }
  }
  return {
    id,
    name: String(p.name || id).slice(0, 80),
    notes: String(p.notes || '').slice(0, 1000),
    profile: p.profile && ID_RE.test(String(p.profile)) ? String(p.profile) : '',
    items, guests, groups,
    lastTaken: String(p.lastTaken || ''),
    updatedAt: Number(p.updatedAt) || Date.now(),
  };
}
let productions = {};
(function loadProductions() {
  const raw = readJson(FILES.productions, {});
  for (const [id, p] of Object.entries(raw)) {
    try { productions[id] = sanitizeProduction(id, p, true); } catch (e) { console.error('[produções]', id, e.message); }
  }
})();
// grava já com ids fixos (itens importados sem id recebem um agora)
if (Object.keys(productions).length) writeJson(FILES.productions, productions);
const saveProductions = () => { writeJson(FILES.productions, productions); scheduleBackup(); };
/** Usado pelo Redator IA (e por automações): cria um item numa produção. */
function addProductionItem(prodId, list, raw, position) {
  const p = productions[prodId];
  if (!p) throw new ApiError(404, `produção inexistente: "${prodId}"`);
  if (!['items', 'guests'].includes(list)) throw new ApiError(400, 'lista inválida');
  let item;
  try { item = list === 'guests' ? P.normalizeGuest(raw) : P.normalizeItem(raw); } catch (e) { throw new ApiError(400, e.message); }
  const arr = p[list];
  const pos = position === undefined || position === null || position === '' || !Number.isFinite(Number(position)) ? arr.length : Math.max(0, Math.min(arr.length, Number(position)));
  arr.splice(pos, 0, item);
  productionChanged(p);
  return item;
}
/** Troca título/manchete/selo de uma manchete que já existe. */
function updateProductionItem(prodId, itemId, data) {
  const p = productions[prodId];
  if (!p) throw new ApiError(404, `produção inexistente: "${prodId}"`);
  const idx = p.items.findIndex((i) => i.id === itemId);
  if (idx < 0) throw new ApiError(404, `item inexistente: "${itemId}"`);
  const item = p.items[idx];
  if (item.kind !== 'manchete') throw new ApiError(400, 'o item escolhido não é uma manchete');
  const patch = Object.fromEntries(Object.entries(data || {}).filter(([, v]) => v !== undefined));
  try { p.items[idx] = P.normalizeItem({ ...item, data: { ...item.data, ...patch } }, true); } catch (e) { throw new ApiError(400, e.message); }
  productionChanged(p);
  return p.items[idx];
}
function productionChanged(p) {
  p.updatedAt = Date.now();
  saveProductions();
  broadcast('production', { id: p.id, updatedAt: p.updatedAt });
}
function productionView(p) {
  const els = state.elements;
  const deco = (it) => ({ ...it, onAir: P.isOnAir(it, els), summary: P.summary(it) });
  const items = p.items.map(deco), guests = p.guests.map(deco);
  const groups = p.groups.map((g) => ({ ...g, state: P.groupState(g, els), onAir: P.groupState(g, els) === 'on', elements: [...new Set(P.elementsOf(g))], summary: P.summary(g) }));
  const structural = [...new Set([].concat(...p.groups.filter((g) => g.structural).map((g) => P.elementsOf(g))))];
  return { ...p, items, guests, groups, structuralElements: structural, onAir: items.filter((i) => i.onAir).map((i) => i.id).concat(guests.filter((g) => g.onAir).map((g) => g.id)) };
}
/** Com stinger: a transição toca e o item entra no ponto de corte (tela coberta). */
function withStinger(cmds, on) {
  if (!S.toBool(on || false)) return cmds;
  const cutAt = Math.round((Number(state.elements.stinger.data.duration) || 1600) * 0.5);
  return [{ element: 'stinger', action: 'in' }].concat(cmds.map((c) => ({ ...c, delay: (Number(c.delay) || 0) + cutAt, cut: c.profile || c.variation ? undefined : true })));
}
/** Tema escolhido no disparo (vence o tema gravado no item; "" = não muda). */
function withProfile(cmds, profile, variation) {
  const hasP = profile !== undefined && profile !== null;
  const hasV = variation !== undefined && variation !== null && variation !== '';
  if (!hasP && !hasV) return cmds;
  const own = cmds.find((c) => c.profile || c.variation) || {};
  const rest = cmds.filter((c) => !(c.profile || c.variation));
  if (hasP && !profile && !hasV) return rest;           // profile="" → não troca o tema
  const prof = hasP ? String(profile) : (own.profile || '');
  const vari = hasV ? String(variation) : (own.variation || '');
  if (!prof && !vari) return rest;
  resolveTarget(prof, vari);                             // valida antes de disparar
  return [{ profile: prof || undefined, variation: vari || undefined, keepOverrides: true }].concat(rest);
}
/** Perfil + variação de destino ("perfil-variação" e ids antigos são aceitos). */
function resolveTarget(pid, variation) {
  let profile = state.look.profile, v = state.look.variation || 'normal';
  if (pid) {
    const sp = S.splitProfileId(String(pid), (id) => !!profiles[id]);
    if (!sp) throw new ApiError(404, `perfil inexistente: "${pid}". Perfis: ${Object.keys(profiles).join(', ')}`);
    profile = sp.profile;
    if (sp.variation) v = sp.variation;
  }
  if (variation !== undefined && variation !== null && variation !== '') {
    const tv = S.toVariation(variation);
    if (!tv) throw new ApiError(400, `variação inválida: "${variation}". Use: ${S.VARIATIONS.join(', ')}`);
    v = tv;
  }
  return { profile, variation: v };
}
/** Camada da variação v do perfil p (null em NORMAL). */
function variationLayer(p, v) {
  if (!v || v === 'normal') return null;
  const own = p && p.variations && p.variations[v];
  return { layer: own || S.DEFAULT_VARIATIONS[v], custom: !!own };
}
function findProduction(id) {
  const p = productions[id];
  if (!p) throw new ApiError(404, `produção inexistente: "${id}"`);
  return p;
}

/* =============================================================== State */
function freshElements() {
  const elements = {};
  for (const el of S.ELEMENTS) elements[el] = { visible: false, data: S.clone(config.defaults[el]), until: 0 };
  return elements;
}
let state = {
  elements: freshElements(),
  look: { profile: profiles[config.defaultProfile] ? config.defaultProfile : 'normal', variation: 'normal', overrides: {} },
  saved: { logo: null, effects: {}, commercialIdx: {} },   // posição da logo, animações fixadas, rodízio dos GCs de cada cliente
  takeover: null,       // exibição externa ativa (VT comercial / equipe de campo)
  suspended: null,      // playout do operador guardado durante a exibição externa
  fieldBlocked: false,  // operador bloqueou disparos da equipe de campo
  hidden: null,         // OCULTAR (break): { at, by, elements: { el: { data, remainingMs } } }
  notice: null,         // aviso para a Produção (ex.: campo voltou com a manchete desligada)
  stingerPick: '',      // estilo de stinger escolhido pelo operador ('' = o do perfil)
  updatedAt: Date.now(),
};
/** Animações fixadas pelo operador: { elemento: { effectIn, effectOut, effectSwap } } */
function sanitizeEffects(obj) {
  const out = {};
  for (const el of S.ELEMENTS) {
    const src = (obj || {})[el];
    if (!src || typeof src !== 'object') continue;
    const n = S.normalizeData(el, { effectIn: src.effectIn, effectOut: src.effectOut, effectSwap: src.effectSwap });
    const fx = {};
    ['effectIn', 'effectOut', 'effectSwap'].forEach((k) => { if (src[k] !== undefined && n[k] !== undefined) fx[k] = n[k]; });
    if (Object.keys(fx).length) out[el] = fx;
  }
  return out;
}
/** Só os campos de posição/escala da logo. */
function logoPos(d) {
  const n = S.normalizeData('logo', d || {});
  const out = {};
  ['anchor', 'x', 'y', 'scale'].forEach((k) => { if (n[k] !== undefined) out[k] = n[k]; });
  return Object.keys(out).length ? out : null;
}

if (config.persistState) {
  const saved = readJson(FILES.state, null);
  if (saved && saved.elements) {
    for (const el of S.ELEMENTS) {
      const s = saved.elements[el];
      if (!s) continue;
      state.elements[el].data = S.mergeData(state.elements[el].data, S.normalizeData(el, s.data, { internal: true }));
      state.elements[el].visible = el === 'name' || el === 'stinger' ? false : !!s.visible;
    }
    if (saved.look) {
      const sp = S.splitProfileId(saved.look.profile, (id) => !!profiles[id]);
      if (sp) { state.look.profile = sp.profile; state.look.variation = sp.variation || S.toVariation(saved.look.variation) || 'normal'; }
      for (const scope of S.LAYOUT_SCOPES) {
        const st = S.toStyle((saved.look.overrides || {})[scope]);
        if (Object.keys(st).length) state.look.overrides[scope] = st;
      }
    }
    if (saved.saved && saved.saved.logo) state.saved.logo = logoPos(saved.saved.logo);
    if (saved.saved && saved.saved.effects) state.saved.effects = sanitizeEffects(saved.saved.effects);
    if (saved.saved && saved.saved.commercialIdx && typeof saved.saved.commercialIdx === 'object') state.saved.commercialIdx = saved.saved.commercialIdx;
    if (saved.takeover && saved.suspended) { state.takeover = saved.takeover; state.suspended = saved.suspended; }
    state.fieldBlocked = !!saved.fieldBlocked;
    if (saved.hidden && saved.hidden.elements) state.hidden = saved.hidden;
    if (saved.notice && saved.notice.id) state.notice = saved.notice;
    if (typeof saved.stingerPick === 'string' && (!saved.stingerPick || S.STINGER_STYLES.some((x) => x.id === saved.stingerPick))) state.stingerPick = saved.stingerPick;
    console.log('[state] estado anterior restaurado de state.json');
  }
}
function persist() {
  state.updatedAt = Date.now();
  if (config.persistState) writeJson(FILES.state, state);
}

/** Layout efetivo: variáveis do perfil + ajustes ao vivo. */
function effectiveLook() {
  return computeLook(profiles[state.look.profile] || profiles.normal, state.look.variation, state.look.overrides);
}
/** Visual de um perfil + variação + ajustes (também usado na prévia). */
function computeLook(p, v, overrides) {
  v = S.toVariation(v) || 'normal';
  const L = variationLayer(p, v);
  const vars = {};
  for (const scope of S.LAYOUT_SCOPES) {
    const merged = { ...((p && p.vars[scope]) || {}), ...((L && L.layer.vars[scope]) || {}), ...((overrides || {})[scope] || {}) };
    if (Object.keys(merged).length) vars[scope] = merged;
  }
  return {
    profile: p.id, profileName: p.name,
    variation: v, variationLabel: S.VARIATION_LABELS[v],
    variationName: L ? (L.layer.name || S.DEFAULT_VARIATIONS[v].name) : 'Normal',
    variationSource: !L ? 'base' : L.custom ? 'profile' : 'default',
    overrides: overrides || {}, vars,
  };
}
/** Visual e dados de um perfil + variação (para exportar gráficos fora do ar). Sem perfil: o que está no ar. */
function lookFor(profileId, variation) {
  const cur = state.look;
  const pid = profileId && profiles[profileId] ? profileId : cur.profile;
  const v = S.toVariation(variation) || (profileId && profiles[profileId] && profileId !== cur.profile ? 'normal' : cur.variation);
  const same = pid === cur.profile && v === cur.variation;
  const p = profiles[pid] || profiles.normal;
  const look = same ? effectiveLook() : computeLook(p, v, {});
  const pd = same ? {} : profileData(p, v);
  const elements = {};
  for (const el of S.ELEMENTS) elements[el] = { visible: false, data: { ...JSON.parse(JSON.stringify(state.elements[el].data)), ...(pd[el] || {}) } };
  return { look, snapshot: { look, elements, groups: config.groups, socialIcons: getSocialIcons(), serverTime: Date.now() } };
}
/** Dados padrão (efeitos, textos de tag...) de um perfil + variação. */
function profileData(p, v) {
  const L = variationLayer(p, v);
  const layers = [p.data].concat(['urgente', 'critico'].map((x) => ((p.variations || {})[x] || S.DEFAULT_VARIATIONS[x]).data));
  const out = {};
  for (const el of S.ELEMENTS) {
    const keys = new Set();
    layers.forEach((d) => Object.keys((d || {})[el] || {}).forEach((k) => keys.add(k)));
    if (!keys.size) continue;
    // campos que alguma variação altera voltam ao padrão antes de aplicar
    const patch = {};
    keys.forEach((k) => { if (config.defaults[el][k] !== undefined) patch[k] = S.clone(config.defaults[el][k]); });
    Object.assign(patch, S.normalizeData(el, (p.data || {})[el] || {}), L ? S.normalizeData(el, (L.layer.data || {})[el] || {}) : {});
    if (el === 'logo') ['anchor', 'x', 'y', 'scale'].forEach((k) => delete patch[k]);
    out[el] = patch;
  }
  return out;
}

/** Logos oficiais das redes colocadas em public/img/social/ (rede → caminho). */
let socialIcons = {}, socialIconsAt = 0;
function getSocialIcons() {
  if (Date.now() - socialIconsAt < 30000) return socialIcons;
  socialIconsAt = Date.now();
  const out = {};
  try {
    for (const f of fs.readdirSync(path.join(PUBLIC_DIR, 'img', 'social'))) {
      const m = f.toLowerCase().match(/^([a-z]+)\.(svg|png|webp)$/);
      if (m && S.SOCIAL_NETWORKS[m[1]] && (!out[m[1]] || m[2] === 'svg')) out[m[1]] = `img/social/${f}`;
    }
  } catch (e) { /* pasta não existe */ }
  socialIcons = out;
  return out;
}
function publicState() {
  return {
    elements: state.elements,
    socialIcons: getSocialIcons(),
    look: effectiveLook(),
    groups: config.groups,
    takeover: takeoverInfo(),
    rotation: rotationInfo(),
    hidden: hiddenInfo(),
    notice: state.notice,
    vtauto: VT.status(),
    stingerPick: state.stingerPick,
    effects: state.saved.effects,
    updatedAt: state.updatedAt,
    serverTime: Date.now(),
  };
}

/* ================================================================= SSE */
const clients = new Set();
let msgId = 0;
function send(res, event, payload) { res.write(`id: ${++msgId}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`); }
function broadcast(event, payload) { for (const c of clients) send(c.res, event, payload); }
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 15000).unref();
const broadcastState = () => broadcast('state', publicState());

/* ================================================================= Log */
const log = [];
function addLog(source, entry) {
  log.push({ t: new Date().toISOString(), source, ...entry });
  if (log.length > LOG_SIZE) log.splice(0, log.length - LOG_SIZE);
}

/* ============================================================ Playouts */
const playouts = new Map();
function livePlayouts() {
  const now = Date.now();
  const list = [];
  for (const [id, p] of playouts) {
    if (now - p.lastSeen > PLAYOUT_STALE_MS) { playouts.delete(id); continue; }
    list.push({ id, ...p, ageMs: now - p.lastSeen });
  }
  return list;
}

/* ============================================================== Timers */
const timers = {};
function scheduleAutoHide(element, ms) {
  clearTimeout(timers[element]);
  if (!(ms > 0)) return;
  timers[element] = setTimeout(() => {
    const st = state.elements[element];
    st.visible = false; st.until = 0;
    addLog('timer', { element, action: 'out', note: 'saída automática' });
    persist(); broadcastState();
  }, ms);
}

function updateTimers(element, action, delay, cut) {
  const st = state.elements[element];
  const now = Date.now();
  // saída automática genérica (autoOut) e stinger (passageiro)
  if (element !== 'name' && element !== 'countdown') {
    clearTimeout(timers['auto_' + element]);
    if (element === 'stinger') {
      if (st.visible) timers.auto_stinger = setTimeout(() => { st.visible = false; persist(); broadcastState(); }, delay + (Number(st.data.duration) || 1600) + 150);
    } else if (st.visible && action === 'in' && Number(st.data.autoOut) > 0) {
      timers['auto_' + element] = setTimeout(() => {
        if (state.elements[element].visible && !state.takeover) { try { run([{ element, action: 'out' }], 'auto'); } catch (e) { /* ok */ } }
      }, delay + Number(st.data.autoOut) * 1000 + (cut ? 0 : 600));
    }
  }
  if (element === 'name') {
    if (!st.visible) { clearTimeout(timers.name); st.until = 0; return; }
    if ((action === 'in' || action === 'update') && st.data.duration > 0) {
      const ms = delay + st.data.duration * 1000 + (cut ? 0 : NAME_ANIM_MARGIN_MS);
      st.until = now + ms;
      scheduleAutoHide('name', ms);
    } else if (!(st.data.duration > 0)) { clearTimeout(timers.name); st.until = 0; }
  }
  if (element === 'countdown') {
    clearTimeout(timers.countdown);
    st.until = 0;
    if (!st.visible || st.data.endAction !== 'hide') return;
    const val = S.countdownValue(st.data, now);
    if (val.endsAt && !val.ended) {
      st.until = val.endsAt + delay;
      scheduleAutoHide('countdown', val.endsAt - now + delay + 300);
    }
  }
}

/* ============================================================ Comandos */
function applyElementCommand(element, action, input, opts) {
  const st = state.elements[element];
  const now = Date.now();
  let resolved;
  try { resolved = S.resolveAction(element, action, st.data, input || {}, now); }
  catch (e) { throw new ApiError(e.status || 400, e.message); }

  let act = resolved.action;
  if (act === 'toggle') act = st.visible ? 'out' : 'in';
  const before = S.summaryText(element, st.data, now);
  if (Object.keys(resolved.patch).length) st.data = S.mergeData(st.data, resolved.patch);

  const delay = Math.max(0, Number(opts.delay) || 0);
  const cut = !!opts.cut;
  // "no ar desde": zera quando entra ou quando o conteúdo no ar muda
  if (act === 'in' && (!st.visible || before !== S.summaryText(element, st.data, now))) st.since = now + delay;
  if (act === 'out') st.since = 0;
  if (act === 'in') st.visible = true;
  if (act === 'out') st.visible = false;
  updateTimers(element, act, delay, cut);

  return { element, action: act, requested: action, data: st.data, cut, delay, until: st.until || 0, serverTime: now };
}

function resolveGroupList(cmd) {
  if (cmd.element === 'all') cmd.group = 'all';
  if (cmd.group) {
    const list = config.groups[cmd.group];
    if (!list) throw new ApiError(404, `grupo inexistente: "${cmd.group}". Grupos: ${Object.keys(config.groups).join(', ')}`);
    return list;
  }
  const list = (Array.isArray(cmd.elements) ? cmd.elements : String(cmd.elements).split(','))
    .map((s) => String(s).trim()).filter(Boolean);
  const bad = list.find((e) => !S.ELEMENTS.includes(e));
  if (bad) throw new ApiError(404, `elemento inexistente: "${bad}"`);
  return list;
}

/**
 * Executa um comando e devolve a lista de eventos gerados.
 * Formatos aceitos:
 *   { element, action, data, cut, delay }
 *   { group | elements, action, data:{elemento:{...}}, stagger, cut, delay }
 *   { profile: "id", variation: "normal|urgente|critico", keepOverrides }
 *   { variation: "urgente" }   (variação do perfil atual)
 *   { layout: { escopo: { "--var": "valor" } } }
 *   { preset: "id" }
 */
function execute(cmd, depth = 0) {
  if (!cmd || typeof cmd !== 'object') throw new ApiError(400, 'comando inválido');

  if (cmd.preset) {
    if (depth > 0) throw new ApiError(400, 'um preset não pode chamar outro preset');
    const p = presets[cmd.preset];
    if (!p) throw new ApiError(404, `preset inexistente: "${cmd.preset}"`);
    const out = [];
    for (const c of p.commands) out.push(...execute(c, depth + 1));
    return out;
  }
  if (cmd.profile || cmd.variation) {
    const t = resolveTarget(cmd.profile, cmd.variation);
    // por padrão os ajustes ao vivo são mantidos; keepOverrides=false limpa
    const keep = cmd.keepOverrides === undefined || cmd.keepOverrides === '' ? true : S.toBool(cmd.keepOverrides);
    const d = Math.max(0, Number(cmd.delay) || 0);
    if (d > 0) { setTimeout(() => { try { run([{ profile: t.profile, variation: t.variation, keepOverrides: keep }], 'agendado'); } catch (e) { console.error(e.message); } }, d); return []; }
    return applyProfile(t.profile, { keepOverrides: keep, variation: t.variation });
  }
  if (cmd.layout) return applyLayout(cmd.layout);

  const action = String(cmd.action || '').toLowerCase();
  const baseDelay = Math.max(0, Number(cmd.delay) || 0);
  const cut = S.toBool(cmd.cut || false);

  if (cmd.element && cmd.element !== 'all') {
    if (!S.ELEMENTS.includes(cmd.element)) throw new ApiError(404, `elemento inexistente: "${cmd.element}". Use: ${S.ELEMENTS.join(', ')}`);
    return [{ type: 'command', ...applyElementCommand(cmd.element, action, cmd.data || {}, { delay: baseDelay, cut }) }];
  }
  if (!cmd.group && !cmd.elements && cmd.element !== 'all') throw new ApiError(400, 'informe element, group, elements, profile, layout ou preset');
  if (!['in', 'out', 'toggle'].includes(action)) throw new ApiError(400, `ação de grupo inválida: "${cmd.action}". Use: in, out, toggle`);

  const list = resolveGroupList(cmd);
  const groupData = (cmd.data && typeof cmd.data === 'object') ? cmd.data : {};
  for (const el of list) {
    if (groupData[el] && typeof groupData[el] === 'object') {
      state.elements[el].data = S.mergeData(state.elements[el].data, S.normalizeData(el, groupData[el]));
    }
  }
  let resolved = action;
  if (action === 'toggle') resolved = list.some((el) => !S.TRANSIENT.includes(el) && state.elements[el].visible) ? 'out' : 'in';
  const targets = resolved === 'in'
    ? list.filter((el) => !S.TRANSIENT.includes(el) && S.hasContent(el, state.elements[el].data))
    : list.filter((el) => state.elements[el].visible).reverse();
  const stagger = cmd.stagger !== undefined ? Math.max(0, Number(cmd.stagger) || 0) : config.stagger;
  return targets.map((el, i) => ({ type: 'command', ...applyElementCommand(el, resolved, {}, { delay: baseDelay + (cut ? 0 : i * stagger), cut }) }));
}

function applyProfile(id, opts = {}) {
  const p = profiles[id];
  if (!p) throw new ApiError(404, `perfil inexistente: "${id}". Perfis: ${Object.keys(profiles).join(', ')}`);
  const v = S.toVariation(opts.variation) || state.look.variation || 'normal';
  state.look.profile = id;
  state.look.variation = v;
  if (opts.keepOverrides === false) state.look.overrides = {};
  const events = [{ type: 'look', profile: id, variation: v }];
  // dados padrão do perfil/variação (textos, efeitos, variantes) — sem tirar nada do ar
  // (a posição/escala da logo é do operador: perfis nunca a alteram)
  for (const [el, patch] of Object.entries(profileData(p, v))) {
    const st = state.elements[el];
    // animações fixadas pelo operador vencem as do perfil
    Object.assign(patch, state.saved.effects[el] || {});
    st.data = S.mergeData(st.data, patch);
    events.push({ type: 'command', element: el, action: 'update', requested: 'profile', data: st.data, cut: false, delay: 0, until: st.until || 0, serverTime: Date.now() });
  }
  return events;
}

function applyLayout(vars) {
  if (!vars || typeof vars !== 'object') throw new ApiError(400, 'envie { "vars": { "global": { "--safe-bottom": "54px" } } }');
  for (const [scope, obj] of Object.entries(vars)) {
    if (!S.LAYOUT_SCOPES.includes(scope)) throw new ApiError(400, `escopo inválido: "${scope}". Use: ${S.LAYOUT_SCOPES.join(', ')}`);
    const clean = S.toStyle(obj, true);
    const cur = { ...(state.look.overrides[scope] || {}) };
    for (const [k, val] of Object.entries(clean)) { if (val === null) delete cur[k]; else cur[k] = val; }
    if (Object.keys(cur).length) state.look.overrides[scope] = cur; else delete state.look.overrides[scope];
  }
  return [{ type: 'look' }];
}

/** Executa comandos, transmite e registra. */
function run(cmds, source) {
  // estilo de stinger escolhido pelo operador vale para todo disparo sem estilo explícito
  if (state.stingerPick) {
    cmds = cmds.map((c) => (c && c.element === 'stinger' && c.action === 'in' && !(c.data && c.data.transition)
      ? { ...c, data: { ...(c.data || {}), transition: state.stingerPick } } : c));
  }
  const events = [];
  for (const c of cmds) events.push(...execute(c));
  let lookChanged = false;
  for (const ev of events) {
    if (ev.type === 'look') { lookChanged = true; continue; }
    const { type, ...cmd } = ev;
    broadcast('command', cmd);
    addLog(source, { element: cmd.element, action: cmd.action, requested: cmd.requested, delay: cmd.delay, cut: cmd.cut, text: S.summaryText(cmd.element, cmd.data) });
    if (cmd.action === 'in' || cmd.action === 'out') asRun(source, cmd.element, cmd.action, S.summaryText(cmd.element, cmd.data), cmd.delay);
    if (cmd.element === 'name' && cmd.action === 'in' && cmd.data) { try { GB.learn(cmd.data.name, cmd.data.role, cmd.data.duration); } catch (e) { /* ok */ } }
    console.log(`[cmd] ${cmd.element.padEnd(9)} ${cmd.action.padEnd(6)}${cmd.requested !== cmd.action ? ' (' + cmd.requested + ')' : ''}${cmd.delay ? ' +' + cmd.delay + 'ms' : ''}${cmd.cut ? ' cut' : ''}`);
  }
  if (lookChanged) {
    broadcast('look', effectiveLook());
    const lk = effectiveLook();
    addLog(source, { look: lk.profile, variation: lk.variation, note: `layout/perfil alterado (${lk.profileName} · ${lk.variationLabel})` });
    if (lk.profile !== lastAsRunLook.profile || lk.variation !== lastAsRunLook.variation) {
      lastAsRunLook = { profile: lk.profile, variation: lk.variation };
      asRun(source, 'perfil', 'look', `${lk.profileName} · ${lk.variationLabel}`, 0);
    }
  }
  persist();
  broadcastState();
  const done = events.filter((e) => e.type === 'command');
  try { VT.onRun(done, source); } catch (e) { console.error('[programador] gancho:', e.message); }
  return done.map(({ element, action, requested, delay, cut }) => ({ element, action, requested, delay, cut }));
}

/* ============================================================ As-run */
// Uma linha por entrada/saída de elemento e por troca de perfil/variação,
// em asrun/AAAA-MM-DD.csv (separador ";", UTF-8 com BOM — abre no Excel).
const TZ = (config.defaults.clock && config.defaults.clock.timezone) || 'America/Sao_Paulo';
let lastAsRunLook = { profile: '', variation: '' };
function localParts(t) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const o = {}; for (const x of f.formatToParts(new Date(t))) o[x.type] = x.value;
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}:${o.second}` };
}
const csvCell = (v) => { const x = String(v == null ? '' : v).replace(/\r?\n/g, ' '); return /[;"]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
const ASRUN_HEAD = ['data', 'hora', 'origem', 'elemento', 'acao', 'texto', 'perfil', 'variacao', 'atraso_ms'];
function asRun(source, element, action, text, delay) {
  if (config.asRun === false) return;
  const now = Date.now() + (Number(delay) || 0);
  const { date, time } = localParts(now);
  const file = path.join(ASRUN_DIR, `${date}.csv`);
  const label = element === 'perfil' ? 'perfil' : element === 'commercial' ? 'VT comercial' : (S.ELEMENT_LABELS[element] || element);
  const act = { in: 'ENTROU', out: 'SAIU', look: 'TROCA' }[action] || action;
  const row = [date, time, source, label, act, text, state.look.profile, S.VARIATION_LABELS[state.look.variation] || '', Number(delay) || 0].map(csvCell).join(';') + '\r\n';
  try {
    if (!fs.existsSync(ASRUN_DIR)) fs.mkdirSync(ASRUN_DIR, { recursive: true });
    const head = fs.existsSync(file) ? '' : '\uFEFF' + ASRUN_HEAD.join(';') + '\r\n';
    fs.appendFile(file, head + row, (err) => err && console.error('[as-run]', err.message));
  } catch (e) { console.error('[as-run]', e.message); }
}
function asRunDates() {
  try { return fs.readdirSync(ASRUN_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.csv$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse(); }
  catch (e) { return []; }
}
function asRunRows(date) {
  try {
    const txt = fs.readFileSync(path.join(ASRUN_DIR, `${date}.csv`), 'utf8').replace(/^\uFEFF/, '');
    const lines = txt.split(/\r?\n/).filter(Boolean);
    const parse = (l) => { const out = []; let cur = '', q = false;
      for (let i = 0; i < l.length; i++) { const c = l[i];
        if (q) { if (c === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
        else if (c === '"') q = true; else if (c === ';') { out.push(cur); cur = ''; } else cur += c; }
      out.push(cur); return out; };
    const head = parse(lines[0]);
    return lines.slice(1).map((l) => { const v = parse(l); const o = {}; head.forEach((k, i) => { o[k] = v[i]; }); return o; });
  } catch (e) { return null; }
}

/* ============================================================ Backups */
// Cópia completa do projeto em backups/ sempre que perfis, presets ou
// produções mudam (no máximo a cada 10 min) e ao iniciar. Mantém os 40 últimos.
var BACKUP_EVERY_MS = Math.max(1, Number(config.backupMinutes) || 10) * 60000;
var BACKUP_KEEP = Math.max(3, Number(config.backupKeep) || 40);
var lastBackup = 0, backupTimer = null;   // var: usados por saveX() antes desta linha
function backupNow(reason) {
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const { date, time } = localParts(Date.now());
    const file = `projeto-${date}_${time.replace(/:/g, '')}.json`;
    fs.writeFileSync(path.join(BACKUP_DIR, file), JSON.stringify({ ...exportProject(), backupReason: reason || '' }));
    lastBackup = Date.now();
    const all = backupList();
    all.slice(BACKUP_KEEP).forEach((b) => { try { fs.unlinkSync(path.join(BACKUP_DIR, b.file)); } catch (e) { /* ok */ } });
    return file;
  } catch (e) { console.error('[backup]', e.message); return null; }
}
function scheduleBackup() {
  if (config.backups === false || backupTimer) return;
  const wait = Math.max(5000, lastBackup + BACKUP_EVERY_MS - Date.now());
  backupTimer = setTimeout(() => { backupTimer = null; backupNow('automático'); }, wait);
}
function backupList() {
  try {
    return fs.readdirSync(BACKUP_DIR).filter((f) => /^projeto-[\d_-]+\.json$/.test(f)).sort().reverse()
      .map((file) => { const st = fs.statSync(path.join(BACKUP_DIR, file)); return { file, size: st.size, date: st.mtime.toISOString() }; });
  } catch (e) { return []; }
}

/* ============================================================ Rodízio */
// Coloca no ar, em ciclo, uma lista de itens do espelho (ex.: manchetes)
// a cada N segundos. Roda no servidor: continua mesmo com a página fechada.
let rotation = null;
function rotationInfo() {
  if (!rotation) return { active: false };
  return { active: true, production: rotation.production, items: rotation.ids, interval: rotation.interval, index: rotation.index,
    current: rotation.ids[rotation.index] || null, nextAt: rotation.nextAt, startedAt: rotation.startedAt, paused: !!state.takeover || !!state.hidden, serverTime: Date.now() };
}
function rotationStart(p, ids, interval, source) {
  ids = ids.filter((id) => p.items.some((i) => i.id === id));
  if (ids.length < 2) throw new ApiError(400, 'o rodízio precisa de pelo menos 2 itens do espelho');
  clearTimeout(timers.rotation);
  rotation = { production: p.id, ids, interval: Math.max(3, Math.min(3600, Number(interval) || 12)), index: -1, startedAt: Date.now(), nextAt: 0 };
  addLog(source, { note: `rodízio iniciado: ${ids.length} itens a cada ${rotation.interval}s` });
  rotationStep(source);
}
function rotationStep(source) {
  if (!rotation) return;
  const p = productions[rotation.production];
  const items = p ? rotation.ids.map((id) => p.items.find((i) => i.id === id)).filter(Boolean) : [];
  if (items.length < 2) return rotationStop('itens removidos', 'rodízio');
  if (!state.takeover && !state.hidden) {        // durante exibição externa ou break (OCULTAR) o rodízio espera
    rotation.index = (rotation.index + 1) % items.length;
    const item = items[rotation.index];
    try { run(P.takeCommands(item), 'rodízio'); p.lastTaken = item.id; p.updatedAt = Date.now(); saveProductions(); broadcast('production', { id: p.id, updatedAt: p.updatedAt }); }
    catch (e) { console.error('[rodízio]', e.message); }
  }
  rotation.nextAt = Date.now() + rotation.interval * 1000;
  timers.rotation = setTimeout(() => rotationStep('rodízio'), rotation.interval * 1000);
  broadcast('rotation', rotationInfo());
}
function rotationStop(reason, source) {
  if (!rotation) return false;
  clearTimeout(timers.rotation);
  rotation = null;
  addLog(source || 'rodízio', { note: `rodízio encerrado${reason ? ' (' + reason + ')' : ''}` });
  broadcast('rotation', rotationInfo());
  return true;
}

/* ==================================================== Exibição externa */
// VT comercial (/api/commercial) e equipe de campo (/api/field) assumem o
// playout: o estado do operador é guardado, os disparos dele ficam
// bloqueados e, ao encerrar, tudo volta exatamente como estava.
const TAKEOVER_LABEL = { commercial: 'VT comercial', field: 'Equipe de campo' };

function takeoverInfo() {
  const t = state.takeover;
  return {
    active: !!t,
    kind: t ? t.kind : null,
    label: t ? TAKEOVER_LABEL[t.kind] : null,
    client: t ? t.client : '',
    id: t ? t.id : '',
    headline: t ? t.headline : '',
    note: t ? t.note : '',
    startedAt: t ? t.startedAt : 0,
    updatedAt: t ? t.updatedAt : 0,
    endsAt: t ? t.endsAt || 0 : 0,
    source: t ? t.source : '',
    owner: t ? t.owner || '' : '',
    fieldBlocked: state.fieldBlocked,
  };
}

/* ===================================== Comerciais (commercials.json) */
// Base de clientes para o disparo automático de VTs:
// { "clients": [ { id, name, active, profile, variation, clock, mode, notes,
//   gcs: [ { id, label, title, headline, ticker: [], duration, active, validFrom, validUntil } ] } ] }
// O arquivo pode ser editado à mão: é relido sempre que muda no disco.
let commercialsCache = { mtime: -1, clients: [] };
const slug = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function sanitizeGc(g, i) {
  g = g && typeof g === 'object' ? g : {};
  const ticker = (Array.isArray(g.ticker) ? g.ticker : String(g.ticker || '').split(/\r?\n/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 30).map((x) => x.slice(0, 300));
  return {
    id: slug(g.id) || `gc-${i + 1}`,
    label: String(g.label || g.title || `GC ${i + 1}`).slice(0, 80),
    title: String(g.title || '').slice(0, 120),
    headline: String(g.headline || '').slice(0, 300),
    ticker,
    duration: Math.max(0, Math.min(3600, Math.round(Number(g.duration) || 0))),
    active: g.active !== false,
    validFrom: DATE_RE.test(g.validFrom || '') ? g.validFrom : '',
    validUntil: DATE_RE.test(g.validUntil || '') ? g.validUntil : '',
  };
}
function sanitizeClient(c) {
  c = c && typeof c === 'object' ? c : {};
  const name = String(c.name || '').trim().slice(0, 120);
  const out = {
    id: slug(c.id) || slug(name),
    name: name || String(c.id || ''),
    active: c.active !== false,
    profile: c.profile === '' ? '' : String(c.profile || 'comercial').slice(0, 60),
    variation: S.toVariation(c.variation) || 'normal',
    clock: c.clock !== false,
    mode: ['sequence', 'first', 'random'].includes(c.mode) ? c.mode : 'sequence',
    notes: String(c.notes || '').slice(0, 1000),
    gcs: [],
  };
  const seen = new Set();
  (Array.isArray(c.gcs) ? c.gcs : []).slice(0, 50).forEach((g, i) => {
    const x = sanitizeGc(g, i);
    while (seen.has(x.id)) x.id += '-2';
    seen.add(x.id); out.gcs.push(x);
  });
  return out;
}
function commercialClients() {
  let mtime = 0;
  try { mtime = fs.statSync(COMMERCIALS_FILE).mtimeMs; } catch (e) { mtime = 0; }
  if (mtime !== commercialsCache.mtime) {
    let raw;
    try { raw = mtime ? JSON.parse(fs.readFileSync(COMMERCIALS_FILE, 'utf8')) : { clients: [] }; }
    catch (e) { console.error('[comerciais] commercials.json inválido — mantendo a versão anterior:', e.message); return commercialsCache.clients; }
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.clients) ? raw.clients : [];
    const seen = new Set();
    commercialsCache = { mtime, clients: list.map(sanitizeClient).filter((c) => c.id && !seen.has(c.id) && seen.add(c.id)) };
  }
  return commercialsCache.clients;
}
function saveCommercials(clients) {
  const seen = new Set();
  const list = clients.map(sanitizeClient).filter((c) => c.id && !seen.has(c.id) && seen.add(c.id));
  const tmp = COMMERCIALS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ clients: list }, null, 2));
  fs.renameSync(tmp, COMMERCIALS_FILE);
  commercialsCache = { mtime: fs.statSync(COMMERCIALS_FILE).mtimeMs, clients: list };
  scheduleBackup();
  broadcast('commercials', { count: list.length, updatedAt: Date.now() });
  return list;
}
/** Cliente pelo id ou pelo nome (sem diferenciar maiúsculas e acentos). */
function findClient(key) {
  const k = slug(key);
  if (!k) throw new ApiError(400, 'informe o cliente ("client": id ou nome)');
  const list = commercialClients();
  const c = list.find((x) => x.id === k) || list.find((x) => slug(x.name) === k);
  if (!c) throw new ApiError(404, `cliente não cadastrado em commercials.json: "${key}"`);
  return c;
}
/** GCs que podem ir ao ar hoje (ativos e dentro da validade). */
function validGcs(c, today) {
  return c.gcs.filter((g) => g.active && (!g.validFrom || g.validFrom <= today) && (!g.validUntil || g.validUntil >= today) && (g.headline || g.ticker.length));
}
function pickGc(c, gcKey) {
  const today = localParts(Date.now()).date;
  if (gcKey) {
    const g = c.gcs.find((x) => x.id === slug(gcKey) || slug(x.label) === slug(gcKey));
    if (!g) throw new ApiError(404, `GC "${gcKey}" não existe para ${c.name}`);
    if (!validGcs(c, today).includes(g)) throw new ApiError(409, `GC "${g.label}" de ${c.name} está inativo, fora da validade ou vazio`);
    return g;
  }
  const ok = validGcs(c, today);
  if (!ok.length) throw new ApiError(409, `${c.name} não tem GC ativo e válido para hoje (${today})`);
  if (c.mode === 'first') return ok[0];
  if (c.mode === 'random') return ok[Math.floor(Math.random() * ok.length)];
  const idx = state.saved.commercialIdx || (state.saved.commercialIdx = {});
  const n = ((Number(idx[c.id]) || 0)) % ok.length;
  idx[c.id] = n + 1;
  return ok[n];
}
/** Parâmetros de /api/commercial/start a partir do cadastro. */
function commercialParams(c, g, extra) {
  const p = {
    client: c.name, id: `${c.id}/${g.id}`, note: g.label,
    title: g.title, headline: g.headline, clock: c.clock,
    duration: extra.duration !== undefined && extra.duration !== '' ? Number(extra.duration) : g.duration,
    replace: true,
  };
  if (g.ticker.length) p.ticker = g.ticker;
  if (c.profile) p.profile = c.profile;
  if (c.variation && c.variation !== 'normal') p.variation = c.variation;
  else if (c.profile) p.variation = 'normal';
  if (extra.cut !== undefined) p.cut = extra.cut;
  return p;
}
function commercialStats(today) {
  const rows = asRunRows(today) || [];
  const out = {};
  for (const r of rows) {
    if (r.elemento !== 'VT comercial' || r.acao !== 'ENTROU') continue;
    const name = String(r.texto || '').split(' · ')[0];
    const o = out[name] || (out[name] = { today: 0, last: '' });
    o.today++; o.last = r.hora;
  }
  return out;
}

const crypto = require('crypto');

function takeoverGraphics(p) {
  const cmds = [];
  const hl = p.headline !== undefined ? p.headline : p.text;
  if (hl) cmds.push({ element: 'headline', action: 'in', data: { text: hl, mode: p.mode || 'auto' } });
  if (p.title || p.sub) cmds.push({ element: 'title', action: 'in', data: { text: p.title || '', sub: p.sub || '' }, delay: 150 });
  let tk = p.ticker;
  if (Array.isArray(tk) || typeof tk === 'string') tk = { items: tk };
  if (!tk && p.items) tk = { items: p.items, speed: p.speed };
  if (!tk && S.toBool(p.keepTicker || false)) {
    // usa o ticker da redação (o que estava montado antes da exibição externa)
    const src = (state.suspended ? state.suspended.elements : state.elements).ticker;
    if (src && src.data && src.data.items && src.data.items.length) tk = { items: src.data.items, speed: src.data.speed, separator: src.data.separator };
  }
  const tkData = tk ? S.normalizeData('ticker', tk) : null;
  if (tkData && tkData.items && tkData.items.length) cmds.push({ element: 'ticker', action: 'in', data: { ...tkData, apply: 'now' } });
  if (p.clock !== false && p.clock !== 'false') cmds.push({ element: 'clock', action: 'in', data: p.clock && typeof p.clock === 'object' ? p.clock : {}, delay: 100 });
  if (p.tag && p.tag !== 'false') cmds.push({ element: 'tag', action: 'in', data: typeof p.tag === 'object' ? p.tag : p.tag === true || p.tag === 'true' ? {} : { text: String(p.tag) }, delay: 250 });
  const guest = p.guest || (p.name && typeof p.name === 'object' ? p.name : null);
  if (guest && guest.name) cmds.push({ element: 'name', action: 'in', data: { name: guest.name, role: guest.role || '', duration: Number(guest.duration) || 8 }, delay: 700 });
  if (p.live && typeof p.live === 'object') cmds.push({ element: 'live', action: 'in', data: p.live, delay: 200 });
  if (p.credit) cmds.push({ element: 'credit', action: 'in', data: typeof p.credit === 'string' ? { text: p.credit } : p.credit, delay: 300 });
  if (S.toBool(p.logo || false)) cmds.push({ element: 'logo', action: 'in', delay: 300 });
  return cmds;
}

function takeoverStart(kind, params, source) {
  const cur = state.takeover;
  if (cur && cur.kind !== kind) throw new ApiError(409, `já existe uma exibição externa ativa: ${TAKEOVER_LABEL[cur.kind]}`);
  if (kind === 'field' && state.fieldBlocked) throw new ApiError(403, 'os disparos da equipe de campo estão bloqueados pelo operador de GC');
  if (params.profile || params.variation) resolveTarget(params.profile, params.variation);
  const graphics = takeoverGraphics(params);
  if (!graphics.some((c) => c.element === 'headline' || c.element === 'ticker')) throw new ApiError(400, 'informe ao menos "headline" (manchete) ou "ticker"');
  const fresh = !cur;
  const now = Date.now();
  const cmds = [];
  if (fresh) VT.beforeTakeover(source);
  if (fresh) {
    state.suspended = { elements: JSON.parse(JSON.stringify(state.elements)), look: JSON.parse(JSON.stringify(state.look)), at: now };
    cmds.push({ group: 'all', action: 'out', cut: S.toBool(params.cut || false) });
  }
  if (!fresh && S.toBool(params.replace || false)) {
    // troca de cliente com o VT no ar: sai o que o novo GC não tem
    const keep = new Set(graphics.map((c) => c.element));
    for (const el of ['headline', 'title', 'ticker', 'clock', 'tag', 'live', 'credit', 'logo', 'name']) {
      if (!keep.has(el) && state.elements[el].visible) cmds.push({ element: el, action: 'out', cut: S.toBool(params.cut || false) });
    }
  }
  if (params.profile || params.variation) cmds.push({ profile: params.profile ? String(params.profile) : undefined, variation: params.variation || undefined, keepOverrides: true });
  const base = fresh && !S.toBool(params.cut || false) ? 550 : 0;
  graphics.forEach((c) => cmds.push({ ...c, cut: S.toBool(params.cut || false), delay: (c.delay || 0) + base }));
  const duration = Math.max(0, Number(params.duration) || 0);
  state.takeover = {
    kind,
    id: String(params.id || (cur && cur.id) || '').slice(0, 80),
    client: String(params.client || params.reporter || params.team || (cur && cur.client) || '').slice(0, 120),
    note: String(params.note || '').slice(0, 300),
    headline: String((params.headline !== undefined ? params.headline : params.text) || (cur && cur.headline) || '').slice(0, 300),
    startedAt: fresh ? now : cur.startedAt,
    updatedAt: now,
    endsAt: duration ? now + duration * 1000 : (cur && !fresh ? cur.endsAt : 0),
    source,
    owner: params._owner || (cur && !fresh ? cur.owner : '') || '',
  };
  const executed = run(cmds, `${kind}:${source}`);
  if (kind === 'commercial' && (fresh || (cur && (cur.client !== state.takeover.client || cur.id !== state.takeover.id)))) {
    asRun(source, 'commercial', 'in', [state.takeover.client, state.takeover.note].filter(Boolean).join(' · '), 0);
  }
  clearTimeout(timers.takeover);
  if (state.takeover.endsAt) {
    timers.takeover = setTimeout(() => { try { takeoverEnd('tempo esgotado', 'timer'); } catch (e) { /* já encerrado */ } }, state.takeover.endsAt - now);
  }
  broadcast('takeover', takeoverInfo());
  addLog(source, { note: `${TAKEOVER_LABEL[kind]}: ${fresh ? 'assumiu o playout' : 'atualizou'}`, text: state.takeover.headline });
  return executed;
}

function takeoverEnd(reason, source, opts = {}) {
  const t = state.takeover;
  if (!t) throw new ApiError(400, 'nenhuma exibição externa ativa');
  clearTimeout(timers.takeover);
  const snap = state.suspended;
  state.takeover = null;
  state.suspended = null;
  const executed = run([{ group: 'all', action: 'out', cut: !!opts.cut }], `${t.kind}:${source}`);
  if (t.kind === 'commercial') asRun(source, 'commercial', 'out', `${[t.client, t.note].filter(Boolean).join(' · ')} (${reason}, ${Math.round((Date.now() - t.startedAt) / 1000)} s)`, 0);
  if (snap && opts.restore !== false) {
    const wait = opts.cut ? 0 : 600;
    // dados de todos os elementos voltam; os que estavam no ar entram de novo —
    // menos o lower third depois do campo: o operador escolhe o que volta
    const skip = new Set(takeoverSkipRestore(t.kind));
    if (opts.headlineOff) HEADLINE_OFF.forEach((e) => skip.add(e));
    const order = ['ticker', 'clock', 'headline', 'title', 'credit', 'live', 'countdown', 'tag', 'logo'].filter((e) => !skip.has(e));
    const restore = [];
    let i = 0;
    for (const el of S.ELEMENTS) {
      const sd = snap.elements[el];
      if (!sd) continue;
      if (!(sd.visible && order.includes(el))) restore.push({ element: el, action: 'update', data: sd.data, cut: true, delay: wait });
    }
    for (const el of order) {
      const sd = snap.elements[el];
      if (sd && sd.visible) restore.push({ element: el, action: 'in', data: sd.data, cut: !!opts.cut, delay: wait + 80 + (i++) * 120 });
    }
    const applyLook = () => { state.look = snap.look; persist(); broadcast('look', effectiveLook()); broadcastState(); };
    if (wait) setTimeout(applyLook, wait - 50); else applyLook();
    // countdown: dados de runtime preservados como estavam
    executed.push(...run(restore, `${t.kind}:${source}`));
  }
  // aviso para a Produção: o campo escolheu voltar sem a manchete
  if (t.kind === 'field' && opts.headlineOff && opts.restore !== false) {
    const prev = {};
    for (const el of HEADLINE_OFF) if (snap && snap.elements[el] && snap.elements[el].visible) prev[el] = snap.elements[el].data;
    const who = opts.who || t.client || 'Equipe de campo';
    const ht = prev.headline ? S.summaryText('headline', prev.headline) : '';
    state.notice = {
      id: 'nt-' + crypto.randomBytes(4).toString('hex'), kind: 'field-headline-off', at: Date.now(), user: t.owner || '', name: who,
      headlineOff: true, prev, prevText: ht,
      message: `${who} finalizou o campo e pediu para voltar com a MANCHETE DESLIGADA.` + (ht ? ` A manchete que estava no ar ("${ht}") não voltou.` : '') + ' Dispare a manchete desejada.',
    };
    persist(); broadcast('notice', state.notice); broadcastState();
    asRun(source, 'headline', 'out', `campo voltou com a manchete desligada (${who})`, 0);
  }
  broadcast('takeover', takeoverInfo());
  addLog(source, { note: `${TAKEOVER_LABEL[t.kind]} encerrado (${reason}) — playout do operador restaurado${opts.headlineOff ? ' sem a manchete (pedido do campo)' : ''}` });
  return executed;
}
/** O que fica desligado quando o campo pede "voltar com a manchete desligada". */
const HEADLINE_OFF = ['headline', 'title', 'name'];

/* =================================================== OCULTAR (break) */
// Tira do ar tudo o que está visível (com animação) e guarda como estava;
// REEXIBIR devolve exatamente o mesmo conteúdo. Pensado para os intervalos.
const BREAK_ORDER = ['logo', 'ticker', 'clock', 'headline', 'title', 'name', 'credit', 'live', 'countdown', 'tag', 'breaking', 'infobox', 'quote', 'social'];
function hiddenInfo() {
  const h = state.hidden;
  return h ? { active: true, at: h.at, by: h.by || '', elements: Object.keys(h.elements), count: Object.keys(h.elements).length } : { active: false, elements: [], count: 0 };
}
function breakHide(source, opts = {}) {
  const keep = new Set((Array.isArray(opts.keep) ? opts.keep : String(opts.keep || '').split(',')).map((x) => String(x).trim()).filter(Boolean));
  const now = Date.now();
  const vis = S.ELEMENTS.filter((el) => el !== 'stinger' && !keep.has(el) && state.elements[el].visible && !VT.isOwned(el));
  if (!vis.length) {
    if (state.hidden) return { executed: [], hidden: hiddenInfo() };
    throw new ApiError(400, 'não há nada no ar para ocultar');
  }
  const saved = state.hidden ? { ...state.hidden.elements } : {};
  for (const el of vis) {
    const st = state.elements[el];
    saved[el] = { data: JSON.parse(JSON.stringify(st.data)), remainingMs: el === 'name' && st.until ? Math.max(0, st.until - now - NAME_ANIM_MARGIN_MS) : 0 };
  }
  state.hidden = { at: state.hidden ? state.hidden.at : now, by: source, elements: saved };
  const order = BREAK_ORDER.filter((el) => vis.includes(el)).reverse().concat(vis.filter((el) => !BREAK_ORDER.includes(el)));
  const cut = S.toBool(opts.cut || false);
  const executed = run(order.map((el, i) => ({ element: el, action: 'out', cut, delay: cut ? 0 : i * 70 })), source);
  addLog(source, { note: `OCULTAR: ${vis.length} elemento(s) guardados (${vis.join(', ')})` });
  asRun(source, 'perfil', 'look', `OCULTAR (break): ${vis.map((e) => S.ELEMENT_LABELS[e] || e).join(', ')}`, 0);
  broadcast('hidden', hiddenInfo());
  return { executed, hidden: hiddenInfo() };
}
function breakShow(source, opts = {}) {
  const h = state.hidden;
  if (!h) throw new ApiError(400, 'não há nada oculto para reexibir');
  const cut = S.toBool(opts.cut || false);
  const els = Object.keys(h.elements);
  const order = BREAK_ORDER.filter((el) => els.includes(el)).concat(els.filter((el) => !BREAK_ORDER.includes(el)));
  const cmds = []; let i = 0; const skipped = [];
  for (const el of order) {
    if (state.elements[el].visible) { skipped.push(el); continue; }   // já entrou outra coisa no lugar durante o break
    const sv = h.elements[el];
    const data = { ...sv.data };
    if (el === 'name' && Number(data.duration) > 0) data.duration = Math.max(3, Math.ceil((sv.remainingMs || data.duration * 1000) / 1000));
    cmds.push({ element: el, action: 'in', data, cut, delay: cut ? 0 : (i++) * 110 });
  }
  state.hidden = null;
  const executed = cmds.length ? run(cmds, source) : (persist(), broadcastState(), []);
  addLog(source, { note: `REEXIBIR: ${cmds.length} elemento(s) de volta${skipped.length ? ' (já no ar: ' + skipped.join(', ') + ')' : ''}` });
  asRun(source, 'perfil', 'look', `REEXIBIR (fim do break): ${cmds.map((c) => S.ELEMENT_LABELS[c.element] || c.element).join(', ')}`, 0);
  broadcast('hidden', hiddenInfo());
  return { executed, skipped, hidden: hiddenInfo() };
}

/** Elementos que NÃO voltam ao ar ao fim de uma exibição externa (config.takeover). */
function takeoverSkipRestore(kind) {
  const c = (config.takeover || {})[kind] || {};
  if (Array.isArray(c.skipRestore)) return c.skipRestore.filter((e) => S.ELEMENTS.includes(e));
  return [];
}

/** Rotas que ficam bloqueadas enquanto há exibição externa. */
function isLockedRoute(p0, parts) {
  if (S.ELEMENTS.includes(p0) && parts.length === 2 && !(p0 === 'stinger' && parts[1] === 'select')) return true;
  if (['group', 'all', 'in', 'out', 'toggle', 'batch', 'reset'].includes(p0)) return true;
  if (p0 === 'presets' && parts[2] === 'run') return true;
  if (p0 === 'profiles' && parts[2] === 'apply') return true;
  if (p0 === 'variation' && parts[1]) return true;
  if (p0 === 'logo' && parts[1] === 'position' && parts[2] === 'restore') return true;
  if (p0 === 'project' && parts[1] === 'import') return true;
  if (p0 === 'productions' && (['next', 'clear'].includes(parts[2]) || ['take', 'out', 'toggle'].includes(parts[4]))) return true;
  if (p0 === 'guestbook' && parts[2] === 'take') return true;
  if (p0 === 'break') return true;
  if (p0 === 'notice' && parts[1] === 'restore') return true;
  return false;
}

/* ============================================================== Status */
function elementStatus(el, now) {
  const st = state.elements[el];
  const out = { visible: st.visible, text: S.summaryText(el, st.data, now), data: st.data };
  if (st.visible && st.since) out.onAirMs = Math.max(0, now - st.since);
  if (el === 'name' && st.visible && st.until) out.remainingMs = Math.max(0, st.until - now);
  if (el === 'countdown') {
    const v = S.countdownValue(st.data, now);
    out.countdown = { display: v.text, ms: v.ms, running: !!st.data.running, ended: v.ended };
  }
  if (el === 'headline') {
    const p = livePlayouts().find((x) => x.details && x.details.headline);
    if (p) out.layout = p.details.headline;
  }
  // estado real reportado pelos playouts (entering/in/leaving/out)
  const reported = livePlayouts().map((p) => p.states && p.states[el]).filter(Boolean);
  if (reported.length) out.playout = reported.length === 1 ? reported[0] : reported;
  return out;
}

function status() {
  const now = Date.now();
  const elements = {};
  for (const el of S.ELEMENTS) elements[el] = elementStatus(el, now);
  const kinds = {};
  for (const c of clients) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
  const look = effectiveLook();
  return {
    version: S.VERSION,
    time: new Date(now).toISOString(),
    serverTime: now,
    profile: { id: look.profile, name: look.profileName, variation: look.variation, variationLabel: look.variationLabel, hasOverrides: Object.keys(look.overrides).length > 0 },
    onAir: S.ELEMENTS.filter((el) => state.elements[el].visible),
    takeover: takeoverInfo(),
    elements,
    playouts: livePlayouts().map(({ id, ua, ip, lastSeen, ageMs, states }) => ({ id, ua, ip, lastSeen: new Date(lastSeen).toISOString(), ageMs, states })),
    clients: kinds,
  };
}

function lookCss() {
  const look = effectiveLook();
  const lines = [`/* RC Headline — layout exportado (perfil: ${look.profile} · variação: ${look.variation}) em ${new Date().toISOString()} */`];
  for (const [scope, vars] of Object.entries(look.vars)) {
    lines.push(`${scope === 'global' ? ':root' : '#gc-' + scope} {`);
    for (const [k, val] of Object.entries(vars)) lines.push(`  ${k}: ${val};`);
    lines.push('}', '');
  }
  return lines.join('\n');
}

/* ============================================================ Projeto */
// Arquivo único com tudo: perfis, presets, produções, layout, conteúdo dos
// elementos, grupos e posição salva da logo (não inclui porta nem token).
function exportProject() {
  const elements = {};
  for (const el of S.ELEMENTS) elements[el] = state.elements[el].data;
  return {
    format: 'rc-headline-project', version: S.VERSION, exportedAt: new Date().toISOString(),
    config: { groups: config.groups, stagger: config.stagger, defaultProfile: config.defaultProfile },
    look: state.look, saved: state.saved, elements, profiles, presets, productions,
    commercials: { clients: commercialClients() },
    guestbook: { guests: GB.all() },
    vtprograms: { vts: VT.all() },
  };
}

function importProject(pj, source) {
  if (typeof pj === 'string') { try { pj = JSON.parse(pj); } catch (e) { throw new ApiError(400, 'arquivo JSON inválido'); } }
  if (!pj || pj.format !== 'rc-headline-project') throw new ApiError(400, 'o arquivo não é um projeto do RC Headline');
  rotationStop('projeto carregado', source);
  VT.onReset();
  run([{ group: 'all', action: 'out', cut: true }], source);
  for (const t of Object.values(timers)) clearTimeout(t);

  const np = {};
  for (const [id, p] of Object.entries(foldLegacyProfiles(pj.profiles))) { try { np[id] = sanitizeProfile(id, p); } catch (e) { /* ignora */ } }
  if (!np.normal) np.normal = profiles.normal;
  profiles = np; saveProfiles();

  const ns = {};
  for (const [id, p] of Object.entries(pj.presets || {})) { try { ns[id] = sanitizePreset(id, p); } catch (e) { /* ignora */ } }
  presets = ns; savePresets();

  const nq = {};
  for (const [id, p] of Object.entries(pj.productions || {})) { try { nq[id] = sanitizeProduction(id, p, true); } catch (e) { /* ignora */ } }
  productions = nq; saveProductions();

  if (pj.config && typeof pj.config === 'object') {
    const raw = readJson(FILES.config, {});
    if (pj.config.groups && typeof pj.config.groups === 'object') {
      const g = {};
      for (const [name, list] of Object.entries(pj.config.groups)) if (Array.isArray(list)) g[name] = list.filter((e) => S.ELEMENTS.includes(e));
      config.groups = { ...S.DEFAULT_GROUPS, ...g }; raw.groups = g;
    }
    if (pj.config.stagger !== undefined) { config.stagger = Math.max(0, Number(pj.config.stagger) || 0); raw.stagger = config.stagger; }
    if (pj.config.defaultProfile && profiles[pj.config.defaultProfile]) { config.defaultProfile = pj.config.defaultProfile; raw.defaultProfile = config.defaultProfile; }
    writeJson(FILES.config, raw);
  }

  const look = pj.look || {};
  const lsp = S.splitProfileId(look.profile, (id) => !!profiles[id]);
  state.look = { profile: lsp ? lsp.profile : 'normal', variation: (lsp && lsp.variation) || S.toVariation(look.variation) || 'normal', overrides: {} };
  for (const scope of S.LAYOUT_SCOPES) {
    const st = S.toStyle((look.overrides || {})[scope]);
    if (Object.keys(st).length) state.look.overrides[scope] = st;
  }
  state.saved = { logo: pj.saved && pj.saved.logo ? logoPos(pj.saved.logo) : null, effects: sanitizeEffects(pj.saved && pj.saved.effects), commercialIdx: {} };
  if (pj.commercials && Array.isArray(pj.commercials.clients)) saveCommercials(pj.commercials.clients);
  if (pj.guestbook && Array.isArray(pj.guestbook.guests)) GB.replaceAll(pj.guestbook.guests);
  if (pj.vtprograms && Array.isArray(pj.vtprograms.vts)) VT.replaceAll(pj.vtprograms.vts);
  state.takeover = null; state.suspended = null; clearTimeout(timers.takeover);
  state.elements = freshElements();
  for (const el of S.ELEMENTS) {
    const d = S.normalizeData(el, (pj.elements || {})[el] || {}, { internal: true });
    if (el === 'countdown') Object.assign(d, { running: false, startedAt: 0 });
    state.elements[el].data = S.mergeData(state.elements[el].data, d);
  }
  persist();
  broadcast('sync', publicState());
  broadcast('look', effectiveLook());
  broadcast('production', { id: '*', reloaded: true });
  addLog(source, { note: 'projeto carregado de arquivo' });
  return { profiles: Object.keys(profiles).length, presets: Object.keys(presets).length, productions: Object.keys(productions).length, profile: state.look.profile, variation: state.look.variation };
}

/* ================================================================ HTTP */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Field-Session');
}
function json(res, status, body, headers) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(headers || {}) });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 20 * 1024 * 1024) { reject(new ApiError(413, 'corpo da requisição muito grande')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readParams(req, url) {
  const params = {};
  const add = (k, v) => { if (k in params) params[k] = [].concat(params[k], v); else params[k] = v; };
  for (const [k, v] of url.searchParams) add(k, v);
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
    const raw = await readBody(req);
    if (raw.trim()) {
      const type = String(req.headers['content-type'] || '');
      if (type.includes('application/x-www-form-urlencoded')) {
        for (const [k, v] of new URLSearchParams(raw)) add(k, v);
      } else if (type.includes('xml') || raw.trimStart().startsWith('<')) {
        params.xml = raw;                       // XML do vMix enviado direto pelo RC Controle
      } else {
        let body;
        try { body = JSON.parse(raw); } catch (e) { throw new ApiError(400, 'JSON inválido no corpo da requisição'); }
        if (Array.isArray(body)) params.commands = body; else Object.assign(params, body);
      }
    }
  }
  return params;
}

const RESERVED = ['cut', 'delay', 'stagger', 'token', 'elements', 'data', 'commands', 'keepOverrides'];
function splitParams(params) {
  const data = {};
  for (const [k, v] of Object.entries(params)) if (!RESERVED.includes(k)) data[k] = v;
  if (params.data && typeof params.data === 'object') Object.assign(data, params.data);
  if (typeof params.data === 'string') { try { Object.assign(data, JSON.parse(params.data)); } catch (e) { /* ignora */ } }
  return data;
}
function authorized(req, url, params) {
  if (!config.token) return true;
  const h = req.headers;
  const bearer = String(h.authorization || '').replace(/^Bearer\s+/i, '');
  return [params.token, url.searchParams.get('token'), h['x-api-key'], bearer].includes(config.token);
}
function clientIp(req) { return (req.socket.remoteAddress || '').replace(/^::ffff:/, ''); }
function parseVarsParam(params) {
  if (params.vars) return typeof params.vars === 'string' ? JSON.parse(params.vars) : params.vars;
  // atalho via GET: /api/layout?scope=headline&--bg=%23f00
  const scope = params.scope || 'global';
  const vars = {};
  for (const [k, val] of Object.entries(params)) if (k.startsWith('--')) vars[k] = val === '' ? null : val;
  return Object.keys(vars).length ? { [scope]: vars } : null;
}

/* ============================================================ Acesso */
/** Quem fez o pedido: sessão de usuário, token de API ou ninguém. */
function whoIs(req, url, params) {
  const s = AUTH.sessionFromReq(req);
  if (s) return { kind: 'session', ...s };
  const h = req.headers;
  const given = [params.token, url.searchParams.get('token'), h['x-api-key'], String(h.authorization || '').replace(/^Bearer\s+/i, '')].filter(Boolean);
  if (config.token && given.includes(config.token)) return { kind: 'token', scope: 'main', name: 'token' };
  if (config.commercialToken && given.includes(config.commercialToken)) return { kind: 'token', scope: 'commercial', name: 'token comercial' };
  if (config.fieldToken && given.includes(config.fieldToken)) return { kind: 'token', scope: 'field', name: 'token de campo' };
  if (config.vmixToken && given.includes(config.vmixToken)) return { kind: 'token', scope: 'vmix', name: 'token do vMix' };
  return null;
}
/**
 * Permissão por área: read (leituras), command (operação), commercial
 * (/api/commercial/*), commercials (cadastro), field (/api/field/*), users.
 */
function allowed(who, area) {
  if (!who) return false;
  if (who.kind === 'token') {
    return who.scope === 'main' ? area !== 'users' : area === 'read' || who.scope === area;
  }
  const r = who.role;
  if (r === 'admin') return true;
  if (area === 'users') return false;
  if (r === 'operador' || area === 'read') return true;
  if (r === 'comercial') return area === 'commercial' || area === 'commercials' || area === 'vt' || area === 'wm' || area === 'ai';
  if (r === 'campo') return area === 'field' || area === 'wm' || area === 'ai';
  return false;
}
const whoLabel = (who, req) => (who && who.kind === 'session' ? `${who.name} (${clientIp(req)})` : clientIp(req));

/** /api/auth/* — login com captcha, sessão, usuários. */
function handleAuth(req, res, url, parts, params, who) {
  const op = parts[0] === 'field' ? 'login' : parts[1];
  const ip = clientIp(req);
  if (op === 'captcha') return json(res, 200, { ok: true, ...AUTH.newCaptcha() });
  if (op === 'config') return json(res, 200, { ok: true, enabled: AUTH.cfg().enabled, captcha: AUTH.cfg().captcha, sessionHours: AUTH.cfg().hours, roles: AUTH.ROLES });
  if (op === 'login') {
    if (req.method !== 'POST') throw new ApiError(405, 'use POST');
    if (AUTH.crossSite(req)) throw new ApiError(403, 'pedido de outro site recusado');
    const r = AUTH.login(params, ip, req.headers['user-agent']);
    const headers = { 'Set-Cookie': AUTH.cookie(r.token, r.maxAge, req) };
    const body = { ok: true, ...r.user, expiresIn: r.maxAge };
    if (parts[0] === 'field' || params.returnToken) body.session = r.token;   // clientes de API: cabeçalho X-Session
    return json(res, 200, body, headers);
  }
  if (op === 'logout') {
    if (who && who.kind === 'session') addLog(ip, { note: `${who.name} saiu` });
    AUTH.logout(req);
    return json(res, 200, { ok: true }, { 'Set-Cookie': AUTH.clearCookie() });
  }
  if (op === 'me' && !AUTH.cfg().enabled && (!who || who.kind !== 'session')) {
    return json(res, 200, { ok: true, anonymous: true, user: '', name: 'Acesso livre', role: 'admin', roleLabel: 'login desligado', home: '/producao', serverTime: Date.now() });
  }
  if (!who || who.kind !== 'session') return json(res, 401, { ok: false, error: 'faça login', login: true });
  if (op === 'me') return json(res, 200, { ok: true, user: who.user, name: who.name, role: who.role, roleLabel: who.roleLabel, home: who.home, expiresAt: who.expiresAt, serverTime: Date.now() });
  if (op === 'password') {
    if (req.method !== 'POST') throw new ApiError(405, 'use POST');
    AUTH.changeOwnPassword(who, params.current, params.password);
    addLog(ip, { note: `${who.name} trocou a senha` });
    return json(res, 200, { ok: true });
  }
  // ----- administração (somente admin)
  if (!allowed(who, 'users')) throw new ApiError(403, 'somente administradores');
  if (op === 'users') {
    if (!parts[2]) return json(res, 200, { ok: true, users: AUTH.listUsers(), roles: AUTH.ROLES });
    if (req.method === 'GET') throw new ApiError(405, 'use POST para gravar');
    if (parts[3] === 'delete') { AUTH.deleteUser(parts[2], who); addLog(ip, { note: `${who.name} excluiu o usuário ${parts[2]}` }); return json(res, 200, { ok: true }); }
    const u = AUTH.saveUser({ ...params, user: parts[2] }, who);
    addLog(ip, { note: `${who.name} gravou o usuário ${u.user}` });
    return json(res, 200, { ok: true, user: u });
  }
  if (op === 'sessions') {
    if (!parts[2]) return json(res, 200, { ok: true, sessions: AUTH.listSessions() });
    if (req.method === 'GET') throw new ApiError(405, 'use POST');
    return json(res, 200, { ok: AUTH.revokeSession(parts[2]) });
  }
  throw new ApiError(404, 'use /api/auth/captcha, /login, /logout, /me, /password, /users, /sessions');
}

async function handleApi(req, res, url) {
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const p0 = parts[0];
  // envio de vídeo do programador: o corpo vai direto para o disco (não passa por readParams)
  const params = (p0 === 'vtmedia' && parts[1] === 'upload') || WM.isUpload(parts) ? Object.fromEntries(url.searchParams) : await readParams(req, url);

  /* ---------------------------------------------------- Autenticação */
  const who = whoIs(req, url, params);
  if (p0 === 'auth' || (p0 === 'field' && parts[1] === 'login')) return handleAuth(req, res, url, parts, params, who);
  const isPublic = !p0 || p0 === 'health' || p0 === 'events' || (p0 === 'playout' && parts[1] === 'report');  // o playout não usa login
  if (AUTH.cfg().enabled && !isPublic) {
    if (!who) return json(res, 401, { ok: false, error: 'faça login ou envie o token da API', login: true });
    if (who.kind === 'session' && AUTH.crossSite(req)) return json(res, 403, { ok: false, error: 'pedido de outro site recusado' });
  }

  /* ---------------------------------------------------- Leitura (aberta) */
  if (p0 === 'events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 1000\n\n');
    const client = { res, kind: url.searchParams.get('client') || 'outro' };
    clients.add(client);
    send(res, 'sync', publicState());
    req.on('close', () => clients.delete(client));
    return;
  }
  if (!p0 || p0 === 'health') return json(res, 200, { ok: true, name: 'RC Headline Playout', version: S.VERSION, clients: clients.size, playouts: livePlayouts().length, uptime: process.uptime() });
  if (p0 === 'schema') return json(res, 200, { ok: true, ...S.describe(), production: { kinds: P.KINDS, guestFields: P.GUEST_FIELDS }, groups: config.groups, profiles: Object.keys(profiles), presets: Object.keys(presets), productions: Object.keys(productions) });
  if (p0 === 'state' && req.method === 'GET') return json(res, 200, { ok: true, state: publicState() });
  if (p0 === 'status' && req.method === 'GET') {
    if (parts[1]) {
      if (!S.ELEMENTS.includes(parts[1])) throw new ApiError(404, `elemento inexistente: "${parts[1]}"`);
      return json(res, 200, { ok: true, element: parts[1], ...elementStatus(parts[1], Date.now()) });
    }
    return json(res, 200, { ok: true, ...status() });
  }
  if (p0 === 'config' && req.method === 'GET') return json(res, 200, { ok: true, groups: config.groups, defaults: config.defaults, stagger: config.stagger, defaultProfile: config.defaultProfile });
  if (p0 === 'effects' && req.method === 'GET') {
    const current = {};
    for (const el of S.ELEMENTS) { const d = state.elements[el].data; current[el] = { effectIn: d.effectIn, effectOut: d.effectOut, effectSwap: d.effectSwap, fixed: !!state.saved.effects[el] }; }
    return json(res, 200, { ok: true, effects: S.EFFECTS, swaps: S.SWAPS, fixed: state.saved.effects, current });
  }
  if ((p0 === 'takeover' || p0 === 'commercial' || p0 === 'field') && req.method === 'GET' && parts.length === 1) {
    return json(res, 200, { ok: true, takeover: takeoverInfo() });
  }
  if (p0 === 'log' && req.method === 'GET') {
    const limit = Math.min(LOG_SIZE, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    return json(res, 200, { ok: true, log: log.slice(-limit).reverse() });
  }
  if (p0 === 'layout' && req.method === 'GET' && (!parts[1] || parts[1] === 'schema' || parts[1] === 'css') && !url.searchParams.toString().includes('--')) {
    if (parts[1] === 'schema') return json(res, 200, { ok: true, scopes: S.LAYOUT_SCOPES, vars: S.LAYOUT_VARS, fontSuggestions: S.FONT_SUGGESTIONS });
    if (parts[1] === 'css') { res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(lookCss()); }
    return json(res, 200, { ok: true, ...effectiveLook() });
  }
  if (p0 === 'profiles' && req.method === 'GET' && parts.length <= 2) {
    if (!parts[1]) return json(res, 200, { ok: true, active: state.look.profile, variation: state.look.variation, profiles: Object.values(profiles).map(profileInfo) });
    if (parts.length === 2) {
      const p = profiles[parts[1]];
      if (!p) throw new ApiError(404, `perfil inexistente: "${parts[1]}"`);
      return json(res, 200, { ok: true, profile: p });
    }
  }
  // prévia: visual + dados de um perfil/variação, sem aplicar
  if (p0 === 'profiles' && parts[2] === 'look' && req.method === 'GET') {
    const t = resolveTarget(parts[1], url.searchParams.get('variation'));
    const p = profiles[t.profile];
    return json(res, 200, { ok: true, look: computeLook(p, t.variation, state.look.overrides), data: profileData(p, t.variation) });
  }
  // ----- As-run
  if (p0 === 'asrun' && req.method === 'GET') {
    if (!parts[1] && !url.searchParams.get('date')) return json(res, 200, { ok: true, dates: asRunDates(), today: localParts(Date.now()).date, timezone: TZ });
    const date = parts[1] || url.searchParams.get('date');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'data inválida (AAAA-MM-DD)');
    const format = (url.searchParams.get('format') || (parts[1] && parts[1].endsWith('.csv') ? 'csv' : 'json')).toLowerCase();
    const file = path.join(ASRUN_DIR, `${date}.csv`);
    if (!fs.existsSync(file)) throw new ApiError(404, `não há registros em ${date}`);
    if (format === 'csv') {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="as-run-${date}.csv"` });
      return fs.createReadStream(file).pipe(res);
    }
    const rows = asRunRows(date) || [];
    return json(res, 200, { ok: true, date, count: rows.length, rows });
  }
  // ----- Backups
  if (p0 === 'backups' && req.method === 'GET') {
    if (!parts[1]) return json(res, 200, { ok: true, every: BACKUP_EVERY_MS / 60000, keep: BACKUP_KEEP, backups: backupList() });
    const f = parts[1];
    if (!/^projeto-[\d_-]+\.json$/.test(f) || !fs.existsSync(path.join(BACKUP_DIR, f))) throw new ApiError(404, 'backup inexistente');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${f}"` });
    return fs.createReadStream(path.join(BACKUP_DIR, f)).pipe(res);
  }
  // ----- Banco de GCs (leitura): ?q=texto&category=autoridades|favoritos|recentes|frequentes
  if (p0 === 'guestbook' && req.method === 'GET') {
    if (!parts[1]) {
      const q = url.searchParams.get('q') || '', category = url.searchParams.get('category') || '';
      return json(res, 200, { ok: true, categories: GB.CATEGORIES, counts: GB.counts(), guests: GB.search(q, { category, limit: url.searchParams.get('limit') }) });
    }
    if (parts[1] === 'categories') return json(res, 200, { ok: true, categories: GB.CATEGORIES, counts: GB.counts() });
    if (parts[1] === 'categorize') return json(res, 200, { ok: true, category: GB.categorize(url.searchParams.get('role'), url.searchParams.get('name')) });
    const g = GB.find(parts[1]);
    if (!g) throw new ApiError(404, 'GC inexistente no banco');
    return json(res, 200, { ok: true, guest: g });
  }
  // ----- Cadastro de comerciais (leitura)
  if (p0 === 'commercials' && req.method === 'GET') {
    const list = commercialClients();
    if (parts[1] === 'export') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="commercials.json"' });
      return res.end(JSON.stringify({ clients: list }, null, 2));
    }
    const today = localParts(Date.now()).date;
    const stats = commercialStats(today);
    const info = (c) => ({ ...c, validToday: validGcs(c, today).map((g) => g.id), stats: stats[c.name] || { today: 0, last: '' } });
    if (!parts[1]) return json(res, 200, { ok: true, today, file: path.basename(COMMERCIALS_FILE), clients: list.map(info) });
    const c = list.find((x) => x.id === slug(parts[1]));
    if (!c) throw new ApiError(404, `cliente inexistente: "${parts[1]}"`);
    return json(res, 200, { ok: true, today, client: info(c) });
  }
  // ----- Rodízio
  if (p0 === 'rotation' && req.method === 'GET' && !parts[1]) return json(res, 200, { ok: true, ...rotationInfo() });
  if (p0 === 'variation' && req.method === 'GET' && !parts[1]) {
    const lk = effectiveLook();
    return json(res, 200, { ok: true, profile: lk.profile, profileName: lk.profileName, variation: lk.variation, variationLabel: lk.variationLabel, variationName: lk.variationName, source: lk.variationSource,
      variations: S.VARIATIONS.map((id) => ({ id, label: S.VARIATION_LABELS[id], active: id === lk.variation })) });
  }
  if (p0 === 'logo' && parts[1] === 'position' && req.method === 'GET') {
    return json(res, 200, { ok: true, saved: state.saved.logo, current: logoPos(state.elements.logo.data) });
  }
  if (p0 === 'project' && parts[1] === 'export' && req.method === 'GET') {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="rc-headline-projeto-${stamp}.json"`,
    });
    return res.end(JSON.stringify(exportProject(), null, 2));
  }
  if (p0 === 'productions' && req.method === 'GET') {
    if (!parts[1]) {
      return json(res, 200, { ok: true, productions: Object.values(productions).map((p) => ({ id: p.id, name: p.name, notes: p.notes, profile: p.profile, items: p.items.length, guests: p.guests.length, groups: p.groups.length, updatedAt: p.updatedAt })) });
    }
    const p = findProduction(parts[1]);
    const view = productionView(p);
    if (['items', 'guests', 'groups'].includes(parts[2])) return json(res, 200, { ok: true, [parts[2]]: view[parts[2]] });
    return json(res, 200, { ok: true, production: view });
  }
  if (p0 === 'presets' && req.method === 'GET' && parts.length <= 2) {
    if (!parts[1]) return json(res, 200, { ok: true, presets: Object.values(presets).map(({ id, name, description, commands }) => ({ id, name, description, commands: commands.length })) });
    if (parts.length === 2) {
      const p = presets[parts[1]];
      if (!p) throw new ApiError(404, `preset inexistente: "${parts[1]}"`);
      return json(res, 200, { ok: true, preset: p });
    }
  }
  if (parts.length === 1 && S.ELEMENTS.includes(p0) && req.method === 'GET') {
    return json(res, 200, { ok: true, element: p0, ...state.elements[p0] });
  }

  /* ------------------------------------------------- Report do playout */
  if (p0 === 'playout' && parts[1] === 'report') {
    const id = String(params.id || '').slice(0, 40);
    if (!id) throw new ApiError(400, 'id ausente');
    const prev = playouts.get(id) || {};
    playouts.set(id, {
      ua: String(req.headers['user-agent'] || '').slice(0, 160), ip: clientIp(req),
      lastSeen: Date.now(), states: params.states || prev.states || {}, details: params.details || prev.details || {},
    });
    return json(res, 200, { ok: true });
  }

  /* ---------------------------------- Exibição externa (VT / campo) */
  if (p0 === 'commercial' || p0 === 'field') {
    let ok;
    if (AUTH.cfg().enabled) ok = allowed(who, p0);
    else {
      // autenticação desligada: comportamento antigo (tokens opcionais)
      const kindToken = p0 === 'commercial' ? config.commercialToken : config.fieldToken;
      ok = (who && who.kind === 'session') || (kindToken ? !!who && (who.scope === 'main' || who.scope === p0) : authorized(req, url, params));
    }
    if (!ok) return json(res, who ? 403 : 401, { ok: false, error: who ? 'seu usuário não tem acesso a esta função' : 'faça login ou envie o token', login: !who });
    const sess = who && who.kind === 'session' ? who : null;
    const src = whoLabel(who, req);
    const op = parts[1];
    const t = state.takeover;
    // um repórter não mexe na exibição de outro (o operador pode encerrar qualquer uma)
    const foreign = sess && t && t.kind === 'field' && t.owner && t.owner !== sess.user;
    if (p0 === 'commercial' && op === 'auto') {
      // disparo automático: só o cliente; os GCs vêm de commercials.json
      const c = findClient(parts[2] || params.client || params.name || params.id);
      if (!c.active) throw new ApiError(409, `${c.name} está inativo no cadastro`);
      const g = pickGc(c, parts[3] || params.gc);
      const executed = takeoverStart('commercial', commercialParams(c, g, params), src);
      persist();
      return json(res, 200, { ok: true, client: { id: c.id, name: c.name }, gc: g, takeover: takeoverInfo(), executed });
    }
    if (p0 === 'field' && op === 'me') {
      if (!sess) throw new ApiError(400, 'rota da página de campo: faça login');
      const lk = effectiveLook();
      const mine = !!(t && t.kind === 'field' && t.owner === sess.user);
      const nm = state.elements.name;
      return json(res, 200, { ok: true, user: sess.user, name: sess.name, role: sess.role, expiresAt: sess.expiresAt, serverTime: Date.now(),
        takeover: takeoverInfo(), mine, busy: !!t && !mine, fieldBlocked: state.fieldBlocked,
        profile: lk.profile, profileName: lk.profileName, variation: lk.variation,
        onAir: mine ? { headline: state.elements.headline.visible ? state.elements.headline.data.text : '', title: state.elements.title.visible ? state.elements.title.data.text : '',
          guest: nm.visible ? { name: nm.data.name, role: nm.data.role, remainingMs: nm.until ? Math.max(0, nm.until - Date.now()) : 0 } : null } : null });
    }
    if (p0 === 'field' && op === 'suggest') {
      // sugestões do banco de GCs para quem está no campo (só nome e função)
      if (!sess) throw new ApiError(400, 'rota da página de campo: faça login');
      const q = String(url.searchParams.get('q') || '').trim();
      if (q.length < 2) return json(res, 200, { ok: true, guests: [] });
      return json(res, 200, { ok: true, guests: GB.search(q, { limit: 5 }).map((g) => ({ name: g.name, role: g.role })) });
    }
    if (p0 === 'field' && op === 'data') {
      // dados do usuário de campo (convidados e rascunho) — seguem a pessoa em qualquer aparelho
      if (!sess) throw new ApiError(400, 'rota da página de campo: faça login');
      const all = fieldDb;
      const mine0 = all[sess.user] || { guests: [], draft: {} };
      if (req.method === 'GET') return json(res, 200, { ok: true, ...mine0 });
      const out = { guests: mine0.guests || [], draft: mine0.draft || {}, updatedAt: Date.now() };
      if (Array.isArray(params.guests)) {
        out.guests = params.guests.slice(0, 200).map((g) => ({
          id: String(g.id || crypto.randomBytes(4).toString('hex')).slice(0, 24),
          name: String(g.name || '').trim().slice(0, 120), role: String(g.role || '').trim().slice(0, 160),
        })).filter((g) => g.name);
      }
      // operações pontuais (evitam que dois aparelhos do mesmo repórter apaguem o que o outro salvou)
      const cleanG = (g) => ({ id: String(g.id || crypto.randomBytes(4).toString('hex')).slice(0, 24), name: String(g.name || '').trim().slice(0, 120), role: String(g.role || '').trim().slice(0, 160) });
      if (params.add && typeof params.add === 'object') {
        const g = cleanG(params.add);
        if (g.name) {
          const key = (x) => (x.name + '|' + x.role).toLowerCase();
          out.guests = [g].concat(out.guests.filter((x) => key(x) !== key(g) && x.id !== g.id)).slice(0, 200);
        }
      }
      if (params.remove) out.guests = out.guests.filter((x) => x.id !== String(params.remove));
      if (params.draft && typeof params.draft === 'object') {
        const d = params.draft;
        out.draft = { variation: S.toVariation(d.variation) || 'normal', title: String(d.title || '').slice(0, 120), headline: String(d.headline || '').slice(0, 300),
          tag: !!d.tag, keepTicker: d.keepTicker !== false, clock: d.clock !== false, headlineOff: !!d.headlineOff, dur: d.dur === undefined ? 8 : Math.max(0, Math.min(120, Number(d.dur) || 0)) };
      }
      all[sess.user] = out;
      writeJson(FIELD_FILE, all);
      return json(res, 200, { ok: true, ...out });
    }
    if (p0 === 'field' && op === 'logout') {
      if (sess) { AUTH.logout(req); addLog(clientIp(req), { note: `${sess.name} saiu` }); }
      return json(res, 200, { ok: true }, { 'Set-Cookie': AUTH.clearCookie() });
    }
    if (p0 === 'field' && (op === 'guest' || op === 'guest-out')) {
      if (!t || t.kind !== 'field') throw new ApiError(400, 'dispare a manchete antes de mostrar um convidado');
      if (foreign) throw new ApiError(409, `a exibição de campo no ar é de outro usuário`);
      const cmd = op === 'guest-out' ? { element: 'name', action: 'out' }
        : { element: 'name', action: 'in', data: { name: String(params.name || '').slice(0, 120), role: String(params.role || '').slice(0, 160), duration: Math.max(0, Math.min(120, Number(params.duration) || 8)) } };
      if (op === 'guest' && !cmd.data.name) throw new ApiError(400, 'informe o nome do convidado');
      const executed = run([cmd], `field:${src}`);
      return json(res, 200, { ok: true, takeover: takeoverInfo(), executed });
    }
    if (op === 'start' || op === 'update') {
      if (op === 'update' && (!state.takeover || state.takeover.kind !== p0)) throw new ApiError(400, 'não há exibição externa deste tipo ativa; use /start');
      if (foreign) throw new ApiError(409, 'a exibição de campo no ar é de outro usuário');
      const prm = splitParams(params);
      delete prm._owner; delete prm.session;
      if (sess) { prm._owner = sess.user; if (!prm.client && !prm.reporter) prm.reporter = sess.name; }
      const executed = takeoverStart(p0, prm, src);
      return json(res, 200, { ok: true, takeover: takeoverInfo(), executed });
    }
    if (op === 'end') {
      if (!state.takeover || state.takeover.kind !== p0) throw new ApiError(400, 'não há exibição externa deste tipo ativa');
      if (foreign) throw new ApiError(409, 'a exibição de campo no ar é de outro usuário');
      const headlineOff = p0 === 'field' && S.toBool(params.headlineOff || false);
      const executed = takeoverEnd(p0 === 'commercial' ? 'fim do VT' : 'fim pela equipe de campo', src, { cut: S.toBool(params.cut || false), headlineOff, who: sess ? sess.name : '' });
      return json(res, 200, { ok: true, takeover: takeoverInfo(), executed });
    }
    throw new ApiError(404, p0 === 'field' ? 'use /api/field/login, /me, /start, /update, /guest, /guest-out, /end ou /logout' : 'use /api/commercial/auto, /start, /update ou /end');
  }

  /* ---------------------------------- Programador de GC (VT no PGM do vMix) */
  if (p0 === 'vt' || p0 === 'vtauto' || p0 === 'vmix' || p0 === 'vtlog' || p0 === 'vtmedia') {
    const gate = (area) => {
      if (AUTH.cfg().enabled) { if (!allowed(who, area)) throw new ApiError(403, 'seu usuário não tem acesso a esta função'); }
      else if (area !== 'read' && !(who && who.kind === 'session') && !authorized(req, url, params)) throw new ApiError(401, 'token inválido ou ausente');
    };
    if (VT.handle({ req, res, parts, params, who, source: whoLabel(who, req), json, gate, ip: clientIp(req) })) return;
  }
  /* ------------------------------------- Marca d'água e fila de render */
  if (p0 === 'ai') {
    const gate = (area) => { if (AUTH.cfg().enabled && !allowed(who, area)) throw new ApiError(403, 'seu usuário não tem acesso a esta função'); };
    if (await AI.handle({ req, res, parts, params, who, source: whoLabel(who, req), json, gate })) return;
  }
  if (p0 === 'wm' || p0 === 'render') {
    const gate = (area) => {
      if (AUTH.cfg().enabled) { if (!allowed(who, area)) throw new ApiError(403, 'seu usuário não tem acesso a esta função'); }
    };
    if (p0 === 'render') { gate('wm'); if (R.handleJobs({ req, res, parts, params, who, json, ApiError })) return; }
    if (await WM.handle({ req, res, parts, params, who, source: whoLabel(who, req), json, gate })) return;
  }

  /* ------------------------------------------------- Comandos (token) */
  if (AUTH.cfg().enabled) {
    if (!allowed(who, p0 === 'commercials' ? 'commercials' : 'command')) return json(res, 403, { ok: false, error: 'seu usuário não tem acesso a esta função' });
  } else if (!(who && who.kind === 'session') && !authorized(req, url, params)) return json(res, 401, { ok: false, error: 'token inválido ou ausente' });
  const source = whoLabel(who, req);

  // ----- Banco de GCs (gravação)
  //   POST /api/guestbook                 novo (ou atualiza o mesmo nome+função)
  //   POST /api/guestbook/import          {"text":"Nome — Função\n..."}
  //   POST /api/guestbook/{id}            atualiza · /{id}/delete · /{id}/favorite
  //   POST /api/guestbook/{id}/take       GC no ar ({"duration":8})
  //   POST /api/guestbook/{id}/to-production {"production":"id"}
  if (p0 === 'guestbook') {
    if (!parts[1]) { const g = GB.upsert(params); return json(res, 200, { ok: true, guest: g }); }
    if (parts[1] === 'import') { const n = GB.importLines(params.text || ''); return json(res, 200, { ok: true, imported: n, counts: GB.counts() }); }
    const g = GB.find(parts[1]);
    if (!g) throw new ApiError(404, 'GC inexistente no banco');
    const op = parts[2] || (req.method === 'DELETE' ? 'delete' : 'save');
    if (op === 'delete') { GB.remove(g.id); return json(res, 200, { ok: true, deleted: g.id }); }
    if (op === 'favorite') { const x = GB.upsert({ id: g.id, favorite: params.favorite !== undefined ? S.toBool(params.favorite) : !g.favorite }); return json(res, 200, { ok: true, guest: x }); }
    if (op === 'save') { const x = GB.upsert({ ...params, id: g.id }); return json(res, 200, { ok: true, guest: x }); }
    if (op === 'take') {
      const duration = params.duration !== undefined && params.duration !== '' ? Number(params.duration) : g.duration;
      const executed = run(withStinger([{ element: 'name', action: 'in', data: { name: g.name, role: g.role, duration } }], params.stinger), source);
      return json(res, 200, { ok: true, guest: GB.find(g.id), executed });
    }
    if (op === 'to-production') {
      const p = findProduction(params.production);
      const exists = p.guests.find((x) => x.name.toLowerCase() === g.name.toLowerCase() && String(x.role || '').toLowerCase() === g.role.toLowerCase());
      if (exists) return json(res, 200, { ok: true, item: exists, existed: true });
      const item = P.normalizeGuest({ name: g.name, role: g.role, duration: g.duration });
      p.guests.push(item); productionChanged(p);
      return json(res, 200, { ok: true, item });
    }
    throw new ApiError(404, 'operação do banco de GCs inválida (delete, favorite, take, to-production)');
  }

  // ----- Cadastro de comerciais (gravação)
  //   POST /api/commercials/{id}          cria/atualiza o cliente (com os GCs)
  //   POST /api/commercials/{id}/delete   exclui
  //   POST /api/commercials/import        substitui a base: {"clients":[...]}
  if (p0 === 'commercials' && parts[1]) {
    let list = commercialClients().slice();
    if (parts[1] === 'import') {
      const src = params.clients || (params.data && params.data.clients) || (Array.isArray(params) ? params : null);
      if (!Array.isArray(src)) throw new ApiError(400, 'envie {"clients":[...]}');
      list = saveCommercials(params.merge ? list.filter((c) => !src.some((n) => slug(n.id || n.name) === c.id)).concat(src) : src);
      addLog(source, { note: `comerciais: base importada (${list.length} clientes)` });
      return json(res, 200, { ok: true, count: list.length });
    }
    const id = slug(parts[1]);
    if (parts[2] === 'delete' || req.method === 'DELETE') {
      if (!list.some((c) => c.id === id)) throw new ApiError(404, `cliente inexistente: "${parts[1]}"`);
      saveCommercials(list.filter((c) => c.id !== id));
      if (state.saved.commercialIdx) delete state.saved.commercialIdx[id];
      addLog(source, { note: `comerciais: cliente "${id}" excluído` });
      return json(res, 200, { ok: true, deleted: id });
    }
    if (parts[2]) throw new ApiError(404, 'use POST /api/commercials/{id} ou /api/commercials/{id}/delete');
    const prev = list.find((c) => c.id === id);
    const renameFrom = params.renameFrom ? slug(params.renameFrom) : '';
    const merged = sanitizeClient({ ...(prev || {}), ...params, id });
    if (!merged.name) throw new ApiError(400, 'informe o nome do cliente');
    if (renameFrom && renameFrom !== id) {
      if (list.some((c) => c.id === id)) throw new ApiError(409, `já existe um cliente com o id "${id}"`);
      list = list.filter((c) => c.id !== renameFrom);
    }
    const i = list.findIndex((c) => c.id === id);
    if (i >= 0) list[i] = merged; else list.push(merged);
    saveCommercials(list);
    addLog(source, { note: `comerciais: cliente "${merged.name}" ${prev ? 'atualizado' : 'criado'}` });
    return json(res, 200, { ok: true, created: !prev, client: merged });
  }

  // ----- Controle da exibição externa pelo operador
  if (p0 === 'takeover') {
    if (parts[1] === 'end') {
      const executed = takeoverEnd(params.reason || 'encerrado pelo operador', source, { cut: S.toBool(params.cut || false) });
      return json(res, 200, { ok: true, takeover: takeoverInfo(), executed });
    }
    if (parts[1] === 'field-block') {
      state.fieldBlocked = S.toBool(params.blocked === undefined ? true : params.blocked);
      persist(); broadcast('takeover', takeoverInfo()); broadcastState();
      addLog(source, { note: state.fieldBlocked ? 'disparos da equipe de campo bloqueados' : 'disparos da equipe de campo liberados' });
      return json(res, 200, { ok: true, takeover: takeoverInfo() });
    }
    throw new ApiError(404, 'use /api/takeover/end ou /api/takeover/field-block');
  }
  // ----- Bloqueio enquanto há exibição externa
  if (state.takeover && isLockedRoute(p0, parts)) {
    const t = state.takeover;
    return json(res, 423, { ok: false, locked: true, takeover: takeoverInfo(), error: `Playout suspenso: ${TAKEOVER_LABEL[t.kind]}${t.client ? ' (' + t.client + ')' : ''} está no ar. Encerre a exibição externa para retomar.` });
  }
  // ----- OCULTAR / REEXIBIR (break)
  if (p0 === 'break') {
    if (req.method === 'GET' && !parts[1]) return json(res, 200, { ok: true, hidden: hiddenInfo() });
    const op = parts[1] || 'toggle';
    if (op === 'hide') return json(res, 200, { ok: true, ...breakHide(source, params) });
    if (op === 'show') return json(res, 200, { ok: true, ...breakShow(source, params) });
    if (op === 'toggle') return json(res, 200, { ok: true, ...(state.hidden ? breakShow(source, params) : breakHide(source, params)) });
    if (op === 'discard') {
      state.hidden = null; persist(); broadcast('hidden', hiddenInfo()); broadcastState();
      addLog(source, { note: 'OCULTAR: conteúdo guardado descartado' });
      return json(res, 200, { ok: true, hidden: hiddenInfo() });
    }
    throw new ApiError(404, 'use /api/break/hide, /show, /toggle ou /discard');
  }
  // ----- Aviso para a Produção
  if (p0 === 'notice') {
    if (req.method === 'GET' && !parts[1]) return json(res, 200, { ok: true, notice: state.notice });
    const n = state.notice;
    if (parts[1] === 'dismiss') {
      state.notice = null; persist(); broadcast('notice', null); broadcastState();
      return json(res, 200, { ok: true });
    }
    if (parts[1] === 'restore') {
      // dispara de novo a manchete que estava no ar antes do campo
      if (!n || !n.prev || !Object.keys(n.prev).length) throw new ApiError(400, 'não há manchete anterior para disparar');
      const cmds = ['headline', 'title', 'name'].filter((el) => n.prev[el]).map((el, i) => ({ element: el, action: 'in', data: n.prev[el], delay: i * 140 }));
      state.notice = null;
      const executed = run(cmds, source);
      broadcast('notice', null);
      return json(res, 200, { ok: true, executed });
    }
    throw new ApiError(404, 'use /api/notice/dismiss ou /api/notice/restore');
  }
  // ----- Estilo de stinger escolhido (sem tocar)
  if (p0 === 'stinger' && parts[1] === 'select') {
    const t = String(params.transition === undefined ? params.style || '' : params.transition);
    if (t && !S.STINGER_STYLES.some((x) => x.id === t)) throw new ApiError(400, `estilo de stinger inválido: "${t}" (${S.STINGER_STYLES.map((x) => x.id).join(', ')})`);
    state.stingerPick = t;
    persist(); broadcastState();
    addLog(source, { note: t ? `stinger: estilo "${t}" selecionado` : 'stinger: volta ao estilo do perfil' });
    return json(res, 200, { ok: true, stingerPick: t });
  }
  // ----- Animações fixadas pelo operador
  if (p0 === 'effects') {
    const list = params.element === 'all' || params.all ? S.ELEMENTS : [String(params.element || '')];
    if (list.some((el) => !S.ELEMENTS.includes(el))) throw new ApiError(404, `elemento inexistente: "${params.element}"`);
    const cmds = [];
    for (const el of list) {
      if (parts[1] === 'set') {
        const fx = sanitizeEffects({ [el]: params })[el] || {};
        if (!Object.keys(fx).length) throw new ApiError(400, 'informe effectIn, effectOut e/ou effectSwap');
        state.saved.effects[el] = { ...(state.saved.effects[el] || {}), ...fx };
        cmds.push({ element: el, action: 'update', data: fx, cut: true });
      } else if (parts[1] === 'clear') {
        delete state.saved.effects[el];
        const pd = ((profiles[state.look.profile] || {}).data || {})[el] || {};
        cmds.push({ element: el, action: 'update', data: { effectIn: pd.effectIn || '', effectOut: pd.effectOut || '', effectSwap: pd.effectSwap || '' }, cut: true });
      } else throw new ApiError(404, 'use /api/effects/set ou /api/effects/clear');
    }
    run(cmds, source);
    return json(res, 200, { ok: true, fixed: state.saved.effects });
  }
  const common = { cut: params.cut, delay: params.delay, stagger: params.stagger };
  let cmds;

  // ----- Layout ao vivo
  if (p0 === 'layout') {
    if (parts[1] === 'reset') {
      const scope = params.scope;
      if (scope) { if (!S.LAYOUT_SCOPES.includes(scope)) throw new ApiError(400, `escopo inválido: "${scope}"`); delete state.look.overrides[scope]; }
      else state.look.overrides = {};
      run([], source); broadcast('look', effectiveLook());
      return json(res, 200, { ok: true, ...effectiveLook() });
    }
    let vars;
    try { vars = parseVarsParam(params); } catch (e) { throw new ApiError(400, '"vars" deve ser um objeto JSON'); }
    if (!vars) throw new ApiError(400, 'envie { "vars": { "global": { "--safe-bottom": "54px" } } }');
    run([{ layout: vars }], source);
    return json(res, 200, { ok: true, ...effectiveLook() });
  }

  // ----- Backups (criar / restaurar)
  if (p0 === 'backups' && parts[1]) {
    if (parts[1] === 'now') { const f = backupNow('manual'); if (!f) throw new ApiError(500, 'não foi possível gravar o backup'); return json(res, 200, { ok: true, file: f }); }
    const f = parts[1];
    if (parts[2] !== 'restore') throw new ApiError(404, 'use /api/backups/now ou /api/backups/{arquivo}/restore');
    if (state.takeover) throw new ApiError(423, 'há uma exibição externa ativa — encerre antes de restaurar');
    if (!/^projeto-[\d_-]+\.json$/.test(f) || !fs.existsSync(path.join(BACKUP_DIR, f))) throw new ApiError(404, 'backup inexistente');
    const pj = readJson(path.join(BACKUP_DIR, f), null);
    backupNow('antes de restaurar ' + f);
    rotationStop('projeto restaurado', source);
    const result = importProject(pj, source);
    return json(res, 200, { ok: true, restored: f, ...result });
  }
  // ----- Rodízio: /api/rotation/start?production=id&items=a,b,c&interval=12 · /api/rotation/stop
  if (p0 === 'rotation' && parts[1]) {
    if (parts[1] === 'stop') return json(res, 200, { ok: true, stopped: rotationStop('operador', source), ...rotationInfo() });
    if (parts[1] === 'start') {
      if (state.takeover) throw new ApiError(423, 'há uma exibição externa ativa');
      const p = findProduction(params.production || params.id);
      let ids = Array.isArray(params.items) ? params.items : String(params.items || '').split(',').map((x) => x.trim()).filter(Boolean);
      if (!ids.length) ids = p.items.filter((i) => i.kind === 'manchete').map((i) => i.id);
      rotationStart(p, ids, params.interval, source);
      return json(res, 200, { ok: true, ...rotationInfo() });
    }
    if (parts[1] === 'skip') { if (!rotation) throw new ApiError(400, 'nenhum rodízio ativo'); clearTimeout(timers.rotation); rotationStep(source); return json(res, 200, { ok: true, ...rotationInfo() }); }
    throw new ApiError(404, 'use /api/rotation/start, /stop ou /skip');
  }

  // ----- Perfis
  if (p0 === 'profiles' && parts[1]) {
    const id = parts[1];
    const op = parts[2] || (req.method === 'DELETE' ? 'delete' : 'save');
    if (op === 'apply') {
      const cmd = withStinger([{ profile: id, variation: params.variation || undefined, keepOverrides: params.keepOverrides }], params.stinger);
      const executed = run(cmd, source);
      return json(res, 200, { ok: true, profile: state.look.profile, variation: state.look.variation, executed, look: effectiveLook() });
    }
    if (op === 'variations') {
      // /api/profiles/{id}/variations[/{urgente|critico}[/save|delete]]
      const p = profiles[id];
      if (!p) throw new ApiError(404, `perfil inexistente: "${id}"`);
      if (!parts[3]) return json(res, 200, { ok: true, profile: id, variations: profileInfo(p).variations });
      const v = S.toVariation(parts[3]);
      if (!['urgente', 'critico'].includes(v)) throw new ApiError(400, 'variação editável: urgente ou critico (NORMAL é o próprio perfil)');
      const vop = parts[4] || (req.method === 'GET' ? 'get' : req.method === 'DELETE' ? 'delete' : 'save');
      if (vop === 'get') return json(res, 200, { ok: true, profile: id, variation: v, custom: !!p.variations[v], layer: p.variations[v] || S.DEFAULT_VARIATIONS[v] });
      if (vop === 'delete') { delete p.variations[v]; }
      else if (vop === 'save') { p.variations[v] = sanitizeLayer(params); }
      else throw new ApiError(404, 'operação de variação inválida (save, delete)');
      saveProfiles();
      if (state.look.profile === id) run([{ profile: id, keepOverrides: true }], source);
      return json(res, 200, { ok: true, profile: id, variation: v, custom: !!p.variations[v] });
    }
    if (op === 'delete') {
      if (id === 'normal') throw new ApiError(400, 'o perfil "normal" não pode ser excluído');
      if (!profiles[id]) throw new ApiError(404, `perfil inexistente: "${id}"`);
      delete profiles[id]; saveProfiles();
      if (state.look.profile === id) run([{ profile: 'normal', variation: state.look.variation }], source);
      return json(res, 200, { ok: true, deleted: id });
    }
    if (op === 'capture' && params.variation) {
      // salva o visual atual como variação URGENTE/CRÍTICO de um perfil
      const v = S.toVariation(params.variation);
      if (!['urgente', 'critico'].includes(v)) throw new ApiError(400, 'variação: urgente ou critico');
      const p = profiles[id];
      if (!p) throw new ApiError(404, `perfil inexistente: "${id}"`);
      const look = effectiveLook();
      const data = {};
      for (const el of S.ELEMENTS) {
        const d = state.elements[el].data;
        const keep = { variant: d.variant, effectIn: d.effectIn, effectOut: d.effectOut, effectSwap: d.effectSwap };
        if (el === 'tag') keep.text = d.text;
        data[el] = keep;
      }
      const prev = p.variations[v] || S.DEFAULT_VARIATIONS[v];
      p.variations[v] = sanitizeLayer({ name: params.name || prev.name, description: params.description || prev.description, vars: look.vars, data });
      saveProfiles();
      state.look.overrides = {};
      run([{ profile: id, variation: v, keepOverrides: true }], source);
      return json(res, 200, { ok: true, profile: id, variation: v, layer: p.variations[v] });
    }
    if (op === 'capture') {
      // salva o visual atual (perfil + ajustes ao vivo) como perfil
      const look = effectiveLook();
      const base = profiles[look.profile] || {};
      const data = {};
      if (S.toBool(params.includeData || false)) {
        for (const el of S.ELEMENTS) {
          const d = state.elements[el].data;
          data[el] = { variant: d.variant, effectIn: d.effectIn, effectOut: d.effectOut, effectSwap: d.effectSwap };
        }
      }
      profiles[id] = sanitizeProfile(id, { name: params.name || id, description: params.description || '', vars: look.vars, data: Object.keys(data).length ? data : base.data, variations: profiles[id] ? profiles[id].variations : {} });
      saveProfiles();
      if (S.toBool(params.apply || false)) run([{ profile: id }], source);
      return json(res, 200, { ok: true, profile: profiles[id] });
    }
    if (op === 'save') {
      if (params.variations === undefined && profiles[id]) params.variations = profiles[id].variations;
      profiles[id] = sanitizeProfile(id, params);
      saveProfiles();
      if (state.look.profile === id) run([{ profile: id, keepOverrides: true }], source);
      return json(res, 200, { ok: true, profile: profiles[id] });
    }
    throw new ApiError(404, 'operação de perfil inválida (apply, delete, capture, variations, look)');
  }

  // ----- Posição da logo
  if (p0 === 'logo' && parts[1] === 'position') {
    if (parts[2] === 'save') {
      state.saved.logo = logoPos(params.anchor !== undefined ? { ...state.elements.logo.data, ...params } : state.elements.logo.data);
      persist(); addLog(source, { note: 'posição da logo salva' });
      return json(res, 200, { ok: true, saved: state.saved.logo });
    }
    if (parts[2] === 'restore') {
      if (!state.saved.logo) throw new ApiError(400, 'nenhuma posição salva');
      const executed = run([{ element: 'logo', action: 'update', data: state.saved.logo }], source);
      return json(res, 200, { ok: true, saved: state.saved.logo, executed });
    }
    throw new ApiError(404, 'use /api/logo/position/save ou /restore');
  }

  // ----- Projeto (arquivo)
  if (p0 === 'project' && parts[1] === 'import') {
    if (config.backups !== false) backupNow('antes de abrir projeto');
    const summary = importProject(params.project || params, source);
    return json(res, 200, { ok: true, imported: summary });
  }

  // ----- Produções
  if (p0 === 'productions' && parts[1]) {
    const id = parts[1];
    const a = parts[2], b = parts[3], c = parts[4];
    // meta: criar / atualizar / importar
    if (!a) {
      const base = productions[id] ? { ...productions[id] } : {};
      for (const k of ['name', 'notes', 'profile']) if (params[k] !== undefined) base[k] = params[k];
      if (Array.isArray(params.items)) base.items = params.items;     // importação
      if (Array.isArray(params.guests)) base.guests = params.guests;
      if (Array.isArray(params.groups)) base.groups = params.groups;
      productions[id] = sanitizeProduction(id, base, true);
      productionChanged(productions[id]);
      return json(res, 200, { ok: true, production: productionView(productions[id]) });
    }
    const p = findProduction(id);
    if (a === 'delete' && !b) {
      delete productions[id]; saveProductions(); broadcast('production', { id, deleted: true });
      return json(res, 200, { ok: true, deleted: id });
    }
    if (a === 'duplicate' && !b) {
      const nid = String(params.newId || '').trim();
      if (!nid) throw new ApiError(400, 'informe "newId"');
      if (productions[nid]) throw new ApiError(400, `já existe a produção "${nid}"`);
      const copy = JSON.parse(JSON.stringify(p));
      copy.name = params.name || p.name + ' (cópia)';
      copy.lastTaken = '';
      productions[nid] = sanitizeProduction(nid, copy, false);
      productionChanged(productions[nid]);
      return json(res, 200, { ok: true, production: productionView(productions[nid]) });
    }
    if (a === 'clear' && !b) {
      // tira do ar tudo que não pertence a grupos estruturais
      rotationStop('limpar conteúdo', source);
      VT.onClear(source, 'LIMPAR CONTEÚDO');
      const keep = new Set([].concat(...p.groups.filter((g) => g.structural).map((g) => P.elementsOf(g))));
      const els = S.ELEMENTS.filter((e) => state.elements[e].visible && !keep.has(e));
      const executed = els.length ? run([{ elements: els, action: 'out', stagger: 60, cut: params.cut }], source) : [];
      return json(res, 200, { ok: true, kept: [...keep], executed });
    }
    if (a === 'next' && !b) {
      if (!p.items.length) throw new ApiError(400, 'o espelho está vazio');
      const idx = p.items.findIndex((i) => i.id === p.lastTaken);
      const item = p.items[(idx + 1) % p.items.length];
      const sting = params.stinger !== undefined ? params.stinger : item.data && item.data.stinger;
      const executed = run(withStinger(withProfile(P.takeCommands(item), params.profile, params.variation), sting), source);
      p.lastTaken = item.id; productionChanged(p);
      return json(res, 200, { ok: true, taken: item.id, executed });
    }
    if (!['items', 'guests', 'groups'].includes(a)) throw new ApiError(404, 'rota de produção inválida');
    const list = p[a];
    const isGuest = a === 'guests';
    const isGroup = a === 'groups';
    const norm = (x, keep) => (isGuest ? P.normalizeGuest(x, keep) : isGroup ? P.normalizeGroup(x, keep) : P.normalizeItem(x, keep));
    const wrapErr = (fn) => { try { return fn(); } catch (e) { throw new ApiError(e.status || 400, e.message); } };

    if (!b) { // adicionar
      const item = wrapErr(() => norm(params.item || params));
      const pos = params.position === undefined ? list.length : Math.max(0, Math.min(list.length, Number(params.position) || 0));
      list.splice(pos, 0, item);
      productionChanged(p);
      return json(res, 200, { ok: true, item });
    }
    if (b === 'order') {
      const order = Array.isArray(params.order) ? params.order.map(String) : [];
      const byId = new Map(list.map((i) => [i.id, i]));
      const sorted = order.map((x) => byId.get(x)).filter(Boolean);
      list.forEach((i) => { if (!order.includes(i.id)) sorted.push(i); });
      p[a] = sorted;
      productionChanged(p);
      return json(res, 200, { ok: true, order: sorted.map((i) => i.id) });
    }
    const idx = list.findIndex((i) => i.id === b);
    if (idx < 0) throw new ApiError(404, `item inexistente: "${b}"`);
    const item = list[idx];
    if (!c) { // atualizar
      const patch = params.item || params;
      const merged = isGuest || isGroup ? { ...item, ...patch, id: item.id } : { ...item, ...patch, data: { ...item.data, ...(patch.data || {}) }, id: item.id, kind: patch.kind || item.kind };
      list[idx] = wrapErr(() => norm(merged, true));
      productionChanged(p);
      return json(res, 200, { ok: true, item: list[idx] });
    }
    if (c === 'delete') { list.splice(idx, 1); productionChanged(p); return json(res, 200, { ok: true, deleted: b }); }
    if (c === 'duplicate') {
      const copy = wrapErr(() => norm({ ...JSON.parse(JSON.stringify(item)), id: undefined, label: item.label ? item.label + ' (cópia)' : item.label, name: isGroup ? item.name + ' (cópia)' : item.name }));
      list.splice(idx + 1, 0, copy);
      productionChanged(p);
      return json(res, 200, { ok: true, item: copy });
    }
    if (c === 'cue') {
      // marca como PRÓXIMO: o "último disparado" passa a ser o anterior
      if (a !== 'items') throw new ApiError(400, 'só itens do espelho podem ser marcados como próximo');
      p.lastTaken = list[(idx - 1 + list.length) % list.length].id;
      if (list.length === 1) p.lastTaken = '';
      productionChanged(p);
      return json(res, 200, { ok: true, next: item.id });
    }
    if (c === 'move') {
      const to = Math.max(0, Math.min(list.length - 1, Number(params.to)));
      if (!Number.isFinite(to)) throw new ApiError(400, 'informe "to" (posição)');
      list.splice(idx, 1); list.splice(to, 0, item);
      productionChanged(p);
      return json(res, 200, { ok: true, order: list.map((i) => i.id) });
    }
    if (c === 'take' || c === 'out' || c === 'toggle') {
      let op = c;
      if (op === 'toggle') op = (isGroup ? P.groupState(item, state.elements) !== 'off' : P.isOnAir(item, state.elements)) ? 'out' : 'take';
      // manchete marcada "sempre com stinger" (o pedido pode desligar: stinger=false)
      const sting = params.stinger !== undefined ? params.stinger : op === 'take' && item.data && item.data.stinger;
      const executed = run(op === 'take' ? withStinger(withProfile(P.takeCommands(item), params.profile, params.variation), sting) : withStinger(P.outCommands(item), params.stinger), source);
      if (op === 'take' && !isGuest && !isGroup) { p.lastTaken = item.id; productionChanged(p); }
      else broadcast('production', { id: p.id, updatedAt: p.updatedAt });
      return json(res, 200, { ok: true, action: op, executed });
    }
    throw new ApiError(404, `operação inválida: "${c}" (use take, out, toggle, move, duplicate, cue, delete)`);
  }

  // ----- Presets
  if (p0 === 'presets' && parts[1]) {
    const id = parts[1];
    const op = parts[2] || (req.method === 'DELETE' ? 'delete' : 'save');
    if (op === 'run') {
      if (!presets[id]) throw new ApiError(404, `preset inexistente: "${id}"`);
      const executed = run([{ preset: id }], source);
      return json(res, 200, { ok: true, preset: id, executed });
    }
    if (op === 'delete') {
      if (!presets[id]) throw new ApiError(404, `preset inexistente: "${id}"`);
      delete presets[id]; savePresets();
      return json(res, 200, { ok: true, deleted: id });
    }
    if (op === 'save') {
      presets[id] = sanitizePreset(id, params);
      savePresets();
      return json(res, 200, { ok: true, preset: presets[id] });
    }
    throw new ApiError(404, 'operação de preset inválida (run, delete)');
  }

  // ----- Elementos e grupos
  if (p0 === 'batch') {
    const list = params.commands;
    if (!Array.isArray(list)) throw new ApiError(400, 'envie { "commands": [ ... ] }');
    cmds = list.map((c) => (c && (c.element || c.group || c.elements) ? { ...c, data: c.data || splitParams(c) } : c));
  } else if (p0 === 'clear') {
    rotationStop('LIMPAR TUDO', source);
    VT.onClear(source, 'LIMPAR TUDO');
    if (state.takeover) { clearTimeout(timers.takeover); state.takeover = null; state.suspended = null; broadcast('takeover', takeoverInfo()); addLog(source, { note: 'LIMPAR TUDO encerrou a exibição externa' }); }
    cmds = [{ group: 'all', action: 'out', cut: true }];
  } else if (p0 === 'reset') {
    rotationStop('reset', source);
    VT.onReset();
    run([{ group: 'all', action: 'out', cut: true }], source);
    state.elements = freshElements();
    state.hidden = null; state.notice = null;
    state.look = { profile: profiles[config.defaultProfile] ? config.defaultProfile : 'normal', variation: 'normal', overrides: {} };
    if (state.saved.logo) state.elements.logo.data = S.mergeData(state.elements.logo.data, state.saved.logo);
    for (const [el, fx] of Object.entries(state.saved.effects)) state.elements[el].data = S.mergeData(state.elements[el].data, fx);
    for (const t of Object.values(timers)) clearTimeout(t);
    persist();
    broadcast('sync', publicState());
    addLog(source, { note: 'reset geral' });
    return json(res, 200, { ok: true, state: publicState() });
  } else if (p0 === 'variation' && parts.length === 2) {
    // /api/variation/{normal|urgente|critico}[?profile=id&stinger=1&delay=ms]
    cmds = withStinger([{ variation: parts[1], profile: params.profile || undefined, keepOverrides: true, delay: params.delay }], params.stinger);
  } else if (p0 === 'group' && parts.length === 3) {
    cmds = [{ ...common, group: parts[1], action: parts[2], data: splitParams(params) }];
  } else if (p0 === 'all' && parts.length === 2) {
    cmds = [{ ...common, group: 'all', action: parts[1], data: splitParams(params) }];
  } else if (parts.length === 1 && ['in', 'out', 'toggle'].includes(p0)) {
    if (!params.elements) throw new ApiError(400, 'informe "elements" (ex.: elements=title,headline)');
    cmds = [{ ...common, elements: params.elements, action: p0, data: params.data || {} }];
  } else if (parts.length === 2 && S.ELEMENTS.includes(p0)) {
    cmds = [{ ...common, element: p0, action: parts[1], data: splitParams(params) }];
  } else if (parts.length === 2 && !S.ELEMENTS.includes(p0) && !['group', 'all', 'profiles', 'presets', 'layout', 'status', 'productions', 'variation'].includes(p0)) {
    throw new ApiError(404, `elemento inexistente: "${p0}". Use: ${S.ELEMENTS.join(', ')}`);
  } else {
    throw new ApiError(404, 'rota não encontrada. Veja GET /api/schema e o README.');
  }

  const executed = run(cmds, source);
  return json(res, 200, { ok: true, executed, status: status() });
}

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') { const s0 = AUTH.sessionFromReq(req); res.writeHead(302, { Location: s0 ? s0.home : AUTH.cfg().enabled ? '/login' : '/control' }); return res.end(); }
  // endereços sem extensão: /producao → producao.html (e alguns apelidos)
  const ALIAS = { '/controle': '/control', '/painel': '/control', '/producão': '/producao', '/produção': '/producao', '/entrar': '/login', '/conta': '/usuarios', '/sair': '/logout', '/marca-dagua': '/marcadagua', '/watermark': '/marcadagua', '/marca': '/marcadagua', '/redator': '/ia', '/ai': '/ia', '/redator-ia': '/ia' };
  if (p.length > 2 && p.endsWith('/') && !p.slice(1, -1).includes('/')) {
    // "/producao/" quebraria os caminhos relativos (css/, js/): redireciona
    res.writeHead(301, { Location: p.slice(0, -1) + url.search }); return res.end();
  }
  if (ALIAS[p.toLowerCase()]) p = ALIAS[p.toLowerCase()];
  if (p === '/logout') {
    AUTH.logout(req);
    res.writeHead(302, { Location: '/login', 'Set-Cookie': AUTH.clearCookie() }); return res.end();
  }
  if (!path.extname(p) && fs.existsSync(path.join(PUBLIC_DIR, p.toLowerCase() + '.html'))) p = p.toLowerCase() + '.html';
  // páginas protegidas: só o playout (e a tela de login) abrem sem sessão
  const page = path.basename(p).toLowerCase();
  if (page.endsWith('.html') && AUTH.cfg().enabled) {
    const sess = AUTH.sessionFromReq(req);
    const nextUrl = url.searchParams.get('next') || '';
    const safeNext = /^\/(?!\/)[^\s]*$/.test(nextUrl) && !/^\/(login|logout)/.test(nextUrl) ? nextUrl : '';
    if (page === 'login.html' && sess) { res.writeHead(302, { Location: safeNext || sess.home }); return res.end(); }
    if (!AUTH.PUBLIC_PAGES.has(page)) {
      if (!sess) { res.writeHead(302, { Location: '/login?next=' + encodeURIComponent(url.pathname + url.search) }); return res.end(); }
      if (!AUTH.canOpen(page, sess.role)) { res.writeHead(302, { Location: sess.home + (sess.home.includes('?') ? '&' : '?') + 'semacesso=' + encodeURIComponent(page.replace('.html', '')) }); return res.end(); }
    }
  }
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

AUTH.init({ root: ROOT, config, addLog, ApiError });
GB.init({ root: ROOT, config, ApiError, changed: () => { broadcast('guestbook', { updatedAt: Date.now() }); scheduleBackup(); } });
VT.init({
  root: ROOT, config, S, P, GB, ApiError, run, broadcast, asRun, localParts, R, lookFor, port: () => config.port,
  getState: () => state, takeoverActive: () => !!state.takeover,
  changed: () => { broadcast('vtprograms', { updatedAt: Date.now() }); scheduleBackup(); },
});
R.init({ root: ROOT, config, notify: (j) => broadcast('render', j.status === 'deleted' ? { id: j.id, status: 'deleted' } : R.jobView(j)) });
WM.init({ root: ROOT, config, R, ApiError, addLog });
AI.init({ root: ROOT, config, ApiError, addLog, broadcast, addProductionItem, updateProductionItem });
setInterval(() => R.expireJobs(((config.render && config.render.keepHours) || 48) * 3600000), 3600000).unref();
if (AUTH.cfg().enabled && !config.token) {
  // automação e RC Controle precisam de um token quando o login está ligado
  config.token = crypto.randomBytes(18).toString('base64url');
  try {
    const raw = readJson(FILES.config, {});
    raw.token = config.token;
    fs.writeFileSync(FILES.config, JSON.stringify(raw, null, 2));
    console.log(`\n  [segurança] token da API gerado e gravado no config.json: ${config.token}\n  Use-o no RC Controle e nos sistemas de automação (cabeçalho X-API-Key).\n`);
  } catch (e) { console.error('[segurança] não foi possível gravar o token no config.json:', e.message); }
}

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { ok: false, error: 'método não permitido' });
    return serveStatic(req, res, url);
  } catch (e) {
    const code = e.status || 500;
    if (code === 500) console.error(e);
    if (!res.headersSent) json(res, code, { ok: false, error: e.message, ...(e.extra || {}) });
  }
});

server.listen(config.port, config.host, () => {
  if (state.takeover && state.takeover.endsAt) {
    timers.takeover = setTimeout(() => { try { takeoverEnd('tempo esgotado', 'timer'); } catch (e) { /* ok */ } }, Math.max(1000, state.takeover.endsAt - Date.now()));
  }
  const base = `http://localhost:${config.port}`;
  console.log('');
  console.log(`  RC HEADLINE — Playout GC v${S.VERSION}`);
  console.log('  ─────────────────────────────────────────────');
  console.log(`  Playout (vMix Browser Input): ${base}/playout`);
  console.log(`  Painel de controle:           ${base}/control`);
  console.log(`  Produção (operação rápida):   ${base}/producao`);
  console.log(`  Login:                        ${base}/login  · ${AUTH.loadUsers().length} usuário(s) em users.json · sessão de ${AUTH.cfg().hours} h${AUTH.cfg().enabled ? '' : ' · LOGIN DESLIGADO'}`);
  console.log(`  Campo (celular):              ${base}/campo`);
  console.log(`  Usuários:                     ${base}/usuarios`);
  console.log(`  Comerciais (clientes e GCs):  ${base}/comerciais  · ${commercialClients().length} cliente(s) em commercials.json`);
  console.log(`  Programador de GC (VTs):      ${base}/programador  · ${VT.summary().count} VT(s) em vtprograms.json · relatório do vMix: POST ${base}/api/vmix/report`);
  { const c = AI._cfg(); console.log(`  Redator IA (admin configura): ${base}/ia  · ${c.enabled ? AI.PROVIDERS[c.provider].short + (c.provider === 'demo' ? ' (modo de teste — escolha uma IA em /ia)' : '') : 'desligado'}`); }
  console.log(`  Pastas de mídia (prévia):     ${path.join(ROOT, 'media')}${((config.vtauto || {}).mediaDirs || []).map((d) => ' · ' + d).join('')}`);
  console.log(`  API:                          ${base}/api   (esquema: ${base}/api/schema)`);
  console.log(`  Perfil ativo: ${state.look.profile} (${S.VARIATION_LABELS[state.look.variation]}) · Token: ${config.token ? 'ativado' : 'desativado'}`);
  console.log(`  As-run: ${ASRUN_DIR} · Backups: ${BACKUP_DIR}`);
  if (config.backups !== false) backupNow('início do servidor');
  console.log('');
});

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
const PUBLIC_DIR = path.join(ROOT, 'public');
const FILES = {
  config: path.join(ROOT, 'config.json'),
  state: path.join(ROOT, 'state.json'),
  profiles: path.join(ROOT, 'profiles.json'),
  presets: path.join(ROOT, 'presets.json'),
  productions: path.join(ROOT, 'productions.json'),
};
const NAME_ANIM_MARGIN_MS = 800;
const PLAYOUT_STALE_MS = 15000;
const LOG_SIZE = 300;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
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
  return out;
}

let profiles = {};
(function loadProfiles() {
  const raw = readJson(FILES.profiles, {});
  for (const [id, p] of Object.entries(raw)) {
    try { profiles[id] = sanitizeProfile(id, p); } catch (e) { console.error('[perfis]', id, e.message); }
  }
  if (!profiles.normal) profiles.normal = sanitizeProfile('normal', { name: 'Normal', description: 'Tema padrão do theme.css' });
})();
const saveProfiles = () => writeJson(FILES.profiles, profiles);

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
const savePresets = () => writeJson(FILES.presets, presets);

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
const saveProductions = () => writeJson(FILES.productions, productions);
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
  look: { profile: profiles[config.defaultProfile] ? config.defaultProfile : 'normal', overrides: {} },
  updatedAt: Date.now(),
};

if (config.persistState) {
  const saved = readJson(FILES.state, null);
  if (saved && saved.elements) {
    for (const el of S.ELEMENTS) {
      const s = saved.elements[el];
      if (!s) continue;
      state.elements[el].data = S.mergeData(state.elements[el].data, S.normalizeData(el, s.data, { internal: true }));
      state.elements[el].visible = el === 'name' ? false : !!s.visible;
    }
    if (saved.look) {
      if (profiles[saved.look.profile]) state.look.profile = saved.look.profile;
      for (const scope of S.LAYOUT_SCOPES) {
        const st = S.toStyle((saved.look.overrides || {})[scope]);
        if (Object.keys(st).length) state.look.overrides[scope] = st;
      }
    }
    console.log('[state] estado anterior restaurado de state.json');
  }
}
function persist() {
  state.updatedAt = Date.now();
  if (config.persistState) writeJson(FILES.state, state);
}

/** Layout efetivo: variáveis do perfil + ajustes ao vivo. */
function effectiveLook() {
  const p = profiles[state.look.profile] || profiles.normal;
  const vars = {};
  for (const scope of S.LAYOUT_SCOPES) {
    const merged = { ...((p && p.vars[scope]) || {}), ...(state.look.overrides[scope] || {}) };
    if (Object.keys(merged).length) vars[scope] = merged;
  }
  return { profile: p.id, profileName: p.name, overrides: state.look.overrides, vars };
}

function publicState() {
  return {
    elements: state.elements,
    look: effectiveLook(),
    groups: config.groups,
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
  if (Object.keys(resolved.patch).length) st.data = S.mergeData(st.data, resolved.patch);

  const delay = Math.max(0, Number(opts.delay) || 0);
  const cut = !!opts.cut;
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
 *   { profile: "id", keepOverrides }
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
  if (cmd.profile) {
    const pid = String(cmd.profile);
    if (!profiles[pid]) throw new ApiError(404, `perfil inexistente: "${pid}"`);
    const keep = S.toBool(cmd.keepOverrides || false);
    const d = Math.max(0, Number(cmd.delay) || 0);
    if (d > 0) { setTimeout(() => { try { run([{ profile: pid, keepOverrides: keep }], 'agendado'); } catch (e) { console.error(e.message); } }, d); return []; }
    return applyProfile(pid, { keepOverrides: keep });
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
  state.look.profile = id;
  if (!opts.keepOverrides) state.look.overrides = {};
  const events = [{ type: 'look', profile: id }];
  // dados padrão do perfil (textos, efeitos, variantes) — sem tirar nada do ar
  for (const [el, d] of Object.entries(p.data || {})) {
    const st = state.elements[el];
    const patch = S.normalizeData(el, d);
    // a posição/escala da logo é do operador: perfis nunca a alteram
    if (el === 'logo') ['anchor', 'x', 'y', 'scale'].forEach((k) => delete patch[k]);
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
  const events = [];
  for (const c of cmds) events.push(...execute(c));
  let lookChanged = false;
  for (const ev of events) {
    if (ev.type === 'look') { lookChanged = true; continue; }
    const { type, ...cmd } = ev;
    broadcast('command', cmd);
    addLog(source, { element: cmd.element, action: cmd.action, requested: cmd.requested, delay: cmd.delay, cut: cmd.cut, text: S.summaryText(cmd.element, cmd.data) });
    console.log(`[cmd] ${cmd.element.padEnd(9)} ${cmd.action.padEnd(6)}${cmd.requested !== cmd.action ? ' (' + cmd.requested + ')' : ''}${cmd.delay ? ' +' + cmd.delay + 'ms' : ''}${cmd.cut ? ' cut' : ''}`);
  }
  if (lookChanged) {
    broadcast('look', effectiveLook());
    addLog(source, { look: effectiveLook().profile, note: 'layout/perfil alterado' });
  }
  persist();
  broadcastState();
  return events.filter((e) => e.type === 'command').map(({ element, action, requested, delay, cut }) => ({ element, action, requested, delay, cut }));
}

/* ============================================================== Status */
function elementStatus(el, now) {
  const st = state.elements[el];
  const out = { visible: st.visible, text: S.summaryText(el, st.data, now), data: st.data };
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
    profile: { id: look.profile, name: look.profileName, hasOverrides: Object.keys(look.overrides).length > 0 },
    onAir: S.ELEMENTS.filter((el) => state.elements[el].visible),
    elements,
    playouts: livePlayouts().map(({ id, ua, ip, lastSeen, ageMs, states }) => ({ id, ua, ip, lastSeen: new Date(lastSeen).toISOString(), ageMs, states })),
    clients: kinds,
  };
}

function lookCss() {
  const look = effectiveLook();
  const lines = [`/* RC Headline — layout exportado (perfil: ${look.profile}) em ${new Date().toISOString()} */`];
  for (const [scope, vars] of Object.entries(look.vars)) {
    lines.push(`${scope === 'global' ? ':root' : '#gc-' + scope} {`);
    for (const [k, val] of Object.entries(vars)) lines.push(`  ${k}: ${val};`);
    lines.push('}', '');
  }
  return lines.join('\n');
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
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
}
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) { reject(new ApiError(413, 'corpo da requisição muito grande')); req.destroy(); return; }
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

async function handleApi(req, res, url) {
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const p0 = parts[0];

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
  if (p0 === 'effects' && req.method === 'GET') return json(res, 200, { ok: true, effects: S.EFFECTS, swaps: S.SWAPS });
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
    if (!parts[1]) return json(res, 200, { ok: true, active: state.look.profile, profiles: Object.values(profiles).map(({ id, name, description }) => ({ id, name, description, active: id === state.look.profile })) });
    if (parts.length === 2) {
      const p = profiles[parts[1]];
      if (!p) throw new ApiError(404, `perfil inexistente: "${parts[1]}"`);
      return json(res, 200, { ok: true, profile: p });
    }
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
  const params = await readParams(req, url);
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

  /* ------------------------------------------------- Comandos (token) */
  if (!authorized(req, url, params)) return json(res, 401, { ok: false, error: 'token inválido ou ausente' });
  const source = clientIp(req);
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

  // ----- Perfis
  if (p0 === 'profiles' && parts[1]) {
    const id = parts[1];
    const op = parts[2] || (req.method === 'DELETE' ? 'delete' : 'save');
    if (op === 'apply') {
      const executed = run([{ profile: id, keepOverrides: params.keepOverrides }], source);
      return json(res, 200, { ok: true, profile: id, executed, look: effectiveLook() });
    }
    if (op === 'delete') {
      if (id === 'normal') throw new ApiError(400, 'o perfil "normal" não pode ser excluído');
      if (!profiles[id]) throw new ApiError(404, `perfil inexistente: "${id}"`);
      delete profiles[id]; saveProfiles();
      if (state.look.profile === id) run([{ profile: 'normal' }], source);
      return json(res, 200, { ok: true, deleted: id });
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
      profiles[id] = sanitizeProfile(id, { name: params.name || id, description: params.description || '', vars: look.vars, data: Object.keys(data).length ? data : base.data });
      saveProfiles();
      if (S.toBool(params.apply || false)) run([{ profile: id }], source);
      return json(res, 200, { ok: true, profile: profiles[id] });
    }
    if (op === 'save') {
      profiles[id] = sanitizeProfile(id, params);
      saveProfiles();
      if (state.look.profile === id) run([{ profile: id, keepOverrides: true }], source);
      return json(res, 200, { ok: true, profile: profiles[id] });
    }
    throw new ApiError(404, 'operação de perfil inválida (apply, delete, capture)');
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
      const keep = new Set([].concat(...p.groups.filter((g) => g.structural).map((g) => P.elementsOf(g))));
      const els = S.ELEMENTS.filter((e) => state.elements[e].visible && !keep.has(e));
      const executed = els.length ? run([{ elements: els, action: 'out', stagger: 60, cut: params.cut }], source) : [];
      return json(res, 200, { ok: true, kept: [...keep], executed });
    }
    if (a === 'next' && !b) {
      if (!p.items.length) throw new ApiError(400, 'o espelho está vazio');
      const idx = p.items.findIndex((i) => i.id === p.lastTaken);
      const item = p.items[(idx + 1) % p.items.length];
      const executed = run(P.takeCommands(item), source);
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
      const executed = run(op === 'take' ? P.takeCommands(item) : P.outCommands(item), source);
      if (op === 'take' && !isGuest && !isGroup) { p.lastTaken = item.id; productionChanged(p); }
      else broadcast('production', { id: p.id, updatedAt: p.updatedAt });
      return json(res, 200, { ok: true, action: op, executed });
    }
    throw new ApiError(404, `operação inválida: "${c}" (use take, out, toggle, move, delete)`);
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
    cmds = [{ group: 'all', action: 'out', cut: true }];
  } else if (p0 === 'reset') {
    run([{ group: 'all', action: 'out', cut: true }], source);
    state.elements = freshElements();
    state.look = { profile: profiles[config.defaultProfile] ? config.defaultProfile : 'normal', overrides: {} };
    for (const t of Object.values(timers)) clearTimeout(t);
    persist();
    broadcast('sync', publicState());
    addLog(source, { note: 'reset geral' });
    return json(res, 200, { ok: true, state: publicState() });
  } else if (p0 === 'group' && parts.length === 3) {
    cmds = [{ ...common, group: parts[1], action: parts[2], data: splitParams(params) }];
  } else if (p0 === 'all' && parts.length === 2) {
    cmds = [{ ...common, group: 'all', action: parts[1], data: splitParams(params) }];
  } else if (parts.length === 1 && ['in', 'out', 'toggle'].includes(p0)) {
    if (!params.elements) throw new ApiError(400, 'informe "elements" (ex.: elements=title,headline)');
    cmds = [{ ...common, elements: params.elements, action: p0, data: params.data || {} }];
  } else if (parts.length === 2 && S.ELEMENTS.includes(p0)) {
    cmds = [{ ...common, element: p0, action: parts[1], data: splitParams(params) }];
  } else if (parts.length === 2 && !S.ELEMENTS.includes(p0) && !['group', 'all', 'profiles', 'presets', 'layout', 'status', 'productions'].includes(p0)) {
    throw new ApiError(404, `elemento inexistente: "${p0}". Use: ${S.ELEMENTS.join(', ')}`);
  } else {
    throw new ApiError(404, 'rota não encontrada. Veja GET /api/schema e o README.');
  }

  const executed = run(cmds, source);
  return json(res, 200, { ok: true, executed, status: status() });
}

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') { res.writeHead(302, { Location: '/control.html' }); return res.end(); }
  if (p === '/playout') p = '/playout.html';
  if (p === '/control') p = '/control.html';
  if (p === '/producao') p = '/producao.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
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
    if (!res.headersSent) json(res, code, { ok: false, error: e.message });
  }
});

server.listen(config.port, config.host, () => {
  const base = `http://localhost:${config.port}`;
  console.log('');
  console.log(`  RC HEADLINE — Playout GC v${S.VERSION}`);
  console.log('  ─────────────────────────────────────────────');
  console.log(`  Playout (vMix Browser Input): ${base}/playout.html`);
  console.log(`  Painel de controle:           ${base}/control.html`);
  console.log(`  Produção (operação rápida):   ${base}/producao.html`);
  console.log(`  API:                          ${base}/api   (esquema: ${base}/api/schema)`);
  console.log(`  Perfil ativo: ${state.look.profile} · Token: ${config.token ? 'ativado' : 'desativado'}`);
  console.log('');
});

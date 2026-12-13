#!/usr/bin/env node
/* ==========================================================================
   RC HEADLINE — Servidor do Playout + API de Controle
   Node.js >= 18, sem dependências externas.

   • Serve a pasta /public (playout.html para o vMix e control.html).
   • API REST em /api/... (GET com query string ou POST com JSON).
   • Envia os comandos aos playouts em tempo real por Server-Sent Events
     (/api/events) e mantém o estado (o que está no ar e com qual conteúdo),
     para que um Browser Input recarregado volte exatamente como estava.
   ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const S = require('./public/js/gc-schema.js');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const STATE_FILE = path.join(ROOT, 'state.json');
const NAME_ANIM_MARGIN_MS = 800; // folga para a animação de entrada do entrevistado

/* ---------------------------------------------------------------- Config */
function loadConfig() {
  let user = {};
  try { user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') console.error('[config] erro ao ler config.json:', e.message); }
  const cfg = {
    port: 8088,
    host: '0.0.0.0',
    token: '',
    persistState: true,
    stagger: 150,
    ...user,
  };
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

/* ----------------------------------------------------------------- State */
function freshState() {
  const elements = {};
  for (const el of S.ELEMENTS) elements[el] = { visible: false, data: S.clone(config.defaults[el]) };
  return { elements, updatedAt: Date.now() };
}

let state = freshState();
if (config.persistState) {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    for (const el of S.ELEMENTS) {
      if (!saved.elements || !saved.elements[el]) continue;
      state.elements[el].data = S.mergeData(state.elements[el].data, S.normalizeData(el, saved.elements[el].data));
      state.elements[el].visible = el === 'name' ? false : !!saved.elements[el].visible;
    }
    console.log('[state] estado anterior restaurado de state.json');
  } catch (e) { /* primeira execução */ }
}

let saveTimer = null;
function persist() {
  state.updatedAt = Date.now();
  if (!config.persistState) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), (err) => err && console.error('[state]', err.message));
  }, 250);
}

function publicState() {
  return {
    elements: state.elements,
    updatedAt: state.updatedAt,
    groups: config.groups,
    serverTime: Date.now(),
  };
}

/* ------------------------------------------------------------------- SSE */
const clients = new Set();
let msgId = 0;

function send(res, event, payload) {
  res.write(`id: ${++msgId}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}
function broadcast(event, payload) {
  for (const c of clients) send(c.res, event, payload);
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 15000).unref();

/* -------------------------------------------------------------- Comandos */
let nameTimer = null;

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Aplica um comando de elemento ao estado e devolve o comando resolvido. */
function applyElementCommand(element, action, patch, opts) {
  const st = state.elements[element];
  if (action === 'toggle') action = st.visible ? 'out' : 'in';

  const norm = S.normalizeData(element, patch);
  if (Object.keys(norm).length) st.data = S.mergeData(st.data, norm);

  const delay = Math.max(0, Number(opts.delay) || 0);
  const cut = !!opts.cut;

  if (action === 'in') st.visible = true;
  if (action === 'out') st.visible = false;

  if (element === 'name') {
    clearTimeout(nameTimer);
    st.until = 0;
    if (action === 'in' && st.data.duration > 0) {
      const ms = delay + st.data.duration * 1000 + (cut ? 0 : NAME_ANIM_MARGIN_MS);
      st.until = Date.now() + ms;
      nameTimer = setTimeout(() => {
        st.visible = false; st.until = 0;
        persist();
        broadcast('state', publicState());
      }, ms);
    } else if (action === 'update' && st.visible && st.data.duration > 0) {
      // atualizar o entrevistado no ar reinicia o tempo em tela
      const ms = st.data.duration * 1000 + NAME_ANIM_MARGIN_MS;
      st.until = Date.now() + ms;
      nameTimer = setTimeout(() => { st.visible = false; st.until = 0; persist(); broadcast('state', publicState()); }, ms);
    }
  }

  return { element, action, data: st.data, cut, delay, until: st.until || 0 };
}

/**
 * Executa um comando genérico.
 *  { element, action, data, cut, delay }                -> elemento
 *  { group, action, data:{title:{...}}, stagger, cut }  -> grupo
 *  { elements:[...], action, ... }                      -> grupo ad-hoc
 */
function execute(cmd) {
  const action = String(cmd.action || '').toLowerCase();
  if (!S.ACTIONS.includes(action)) throw new ApiError(400, `ação inválida: "${cmd.action}". Use: ${S.ACTIONS.join(', ')}`);
  const baseDelay = Math.max(0, Number(cmd.delay) || 0);
  const cut = S.toBool(cmd.cut || false);

  // ---- Elemento individual
  if (cmd.element && cmd.element !== 'all') {
    if (!S.ELEMENTS.includes(cmd.element)) throw new ApiError(404, `elemento inexistente: "${cmd.element}". Use: ${S.ELEMENTS.join(', ')}`);
    return [applyElementCommand(cmd.element, action, cmd.data || {}, { delay: baseDelay, cut })];
  }

  // ---- Grupo
  let list;
  if (cmd.element === 'all') cmd.group = 'all';
  if (cmd.group) {
    list = config.groups[cmd.group];
    if (!list) throw new ApiError(404, `grupo inexistente: "${cmd.group}". Grupos: ${Object.keys(config.groups).join(', ')}`);
  } else if (cmd.elements) {
    list = (Array.isArray(cmd.elements) ? cmd.elements : String(cmd.elements).split(','))
      .map((s) => String(s).trim()).filter(Boolean);
    const bad = list.find((e) => !S.ELEMENTS.includes(e));
    if (bad) throw new ApiError(404, `elemento inexistente: "${bad}"`);
  } else {
    throw new ApiError(400, 'informe element, group ou elements');
  }
  if (action === 'update') throw new ApiError(400, 'update não se aplica a grupos; use /api/batch ou o elemento');

  const groupData = (cmd.data && typeof cmd.data === 'object') ? cmd.data : {};
  // Dados por elemento dentro do grupo: { title:{text:..}, headline:{text:..} }
  for (const el of list) {
    if (groupData[el] && typeof groupData[el] === 'object') {
      const norm = S.normalizeData(el, groupData[el]);
      state.elements[el].data = S.mergeData(state.elements[el].data, norm);
    }
  }

  let resolved = action;
  if (action === 'toggle') {
    const anyVisible = list.some((el) => !S.TRANSIENT.includes(el) && state.elements[el].visible);
    resolved = anyVisible ? 'out' : 'in';
  }

  let targets;
  if (resolved === 'in') {
    targets = list.filter((el) => !S.TRANSIENT.includes(el) && S.hasContent(el, state.elements[el].data));
  } else {
    targets = list.filter((el) => state.elements[el].visible).reverse();
  }

  const stagger = cmd.stagger !== undefined ? Math.max(0, Number(cmd.stagger) || 0) : config.stagger;
  return targets.map((el, i) => applyElementCommand(el, resolved, {}, { delay: baseDelay + (cut ? 0 : i * stagger), cut }));
}

function run(cmds) {
  const done = [];
  for (const c of cmds) done.push(...execute(c));
  for (const d of done) {
    broadcast('command', d);
    console.log(`[cmd] ${d.element.padEnd(8)} ${d.action.padEnd(6)}${d.delay ? ' +' + d.delay + 'ms' : ''}${d.cut ? ' (cut)' : ''}`);
  }
  persist();
  broadcast('state', publicState());
  return done.map(({ element, action, delay, cut }) => ({ element, action, delay, cut }));
}

/* ------------------------------------------------------------------ HTTP */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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
  for (const [k, v] of url.searchParams) {
    if (k in params) params[k] = [].concat(params[k], v); else params[k] = v;
  }
  if (req.method === 'POST') {
    const raw = await readBody(req);
    if (raw.trim()) {
      const type = String(req.headers['content-type'] || '');
      if (type.includes('application/x-www-form-urlencoded')) {
        for (const [k, v] of new URLSearchParams(raw)) {
          if (k in params) params[k] = [].concat(params[k], v); else params[k] = v;
        }
      } else {
        let body;
        try { body = JSON.parse(raw); } catch (e) { throw new ApiError(400, 'JSON inválido no corpo da requisição'); }
        if (Array.isArray(body)) params.commands = body;
        else Object.assign(params, body);
      }
    }
  }
  return params;
}

const RESERVED = ['cut', 'delay', 'stagger', 'token', 'elements', 'data', 'commands'];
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

async function handleApi(req, res, url) {
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);

  // ----- Leitura
  if (parts[0] === 'events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1000\n\n');
    const client = { res, kind: url.searchParams.get('client') || 'unknown' };
    clients.add(client);
    send(res, 'sync', publicState());
    req.on('close', () => clients.delete(client));
    return;
  }
  if (parts.length === 0 || parts[0] === 'health') {
    return json(res, 200, { ok: true, name: 'RC Headline Playout', clients: clients.size, uptime: process.uptime() });
  }
  if (parts[0] === 'state') return json(res, 200, { ok: true, state: publicState() });
  if (parts[0] === 'config') {
    return json(res, 200, { ok: true, elements: S.ELEMENTS, actions: S.ACTIONS, groups: config.groups, defaults: config.defaults, stagger: config.stagger });
  }
  if (parts.length === 1 && S.ELEMENTS.includes(parts[0]) && req.method === 'GET' && !url.search) {
    return json(res, 200, { ok: true, element: parts[0], ...state.elements[parts[0]] });
  }

  // ----- Comandos
  const params = await readParams(req, url);
  if (!authorized(req, url, params)) return json(res, 401, { ok: false, error: 'token inválido ou ausente' });

  const common = { cut: params.cut, delay: params.delay, stagger: params.stagger };
  let cmds;

  if (parts[0] === 'batch') {
    const list = params.commands;
    if (!Array.isArray(list)) throw new ApiError(400, 'envie { "commands": [ ... ] }');
    cmds = list.map((c) => ({ ...c, data: c.data || splitParams(c) }));
  } else if (parts[0] === 'clear') {
    cmds = [{ group: 'all', action: 'out', cut: true }];
  } else if (parts[0] === 'reset') {
    run([{ group: 'all', action: 'out', cut: true }]);
    state = freshState(); persist();
    broadcast('sync', publicState());
    return json(res, 200, { ok: true, state: publicState() });
  } else if (parts[0] === 'group' && parts.length === 3) {
    cmds = [{ ...common, group: parts[1], action: parts[2], data: splitParams(params) }];
  } else if (parts[0] === 'all' && parts.length === 2) {
    cmds = [{ ...common, group: 'all', action: parts[1], data: splitParams(params) }];
  } else if (parts.length === 1 && S.ACTIONS.includes(parts[0])) {
    if (!params.elements) throw new ApiError(400, 'informe "elements" (ex.: elements=title,headline)');
    cmds = [{ ...common, elements: params.elements, action: parts[0], data: params.data || {} }];
  } else if (parts.length === 2) {
    cmds = [{ ...common, element: parts[0], action: parts[1], data: splitParams(params) }];
  } else {
    throw new ApiError(404, 'rota não encontrada. Veja o README para a lista de rotas.');
  }

  const executed = run(cmds);
  return json(res, 200, { ok: true, executed, state: publicState() });
}

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') { res.writeHead(302, { Location: '/control.html' }); return res.end(); }
  if (p === '/playout') p = '/playout.html';
  if (p === '/control') p = '/control.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('não encontrado'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store', // edições no CSS aparecem ao recarregar o input no vMix
    });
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
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) json(res, status, { ok: false, error: e.message });
  }
});

server.listen(config.port, config.host, () => {
  const base = `http://localhost:${config.port}`;
  console.log('');
  console.log('  RC HEADLINE — Playout GC');
  console.log('  ─────────────────────────────────────────────');
  console.log(`  Playout (vMix Browser Input): ${base}/playout.html`);
  console.log(`  Painel de controle:           ${base}/control.html`);
  console.log(`  API:                          ${base}/api`);
  console.log(`  Token: ${config.token ? 'ativado' : 'desativado'}`);
  console.log('');
});

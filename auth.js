/* ==========================================================================
   RC HEADLINE — AUTENTICAÇÃO
   Usuários (users.json), senhas com hash scrypt, captcha próprio (SVG gerado
   no servidor, sem serviços externos), sessões por cookie que sobrevivem a
   reinícios (sessions.json) e perfis de acesso.

   users.json
     { "users": [ { "name": "Ana Lima", "user": "ana", "role": "campo",
                    "password": "senha-inicial" } ] }
   Senhas escritas em "password" (texto) são convertidas em "hash" na
   primeira leitura e o arquivo é regravado sem a senha em texto.

   Perfis (role): admin · operador · comercial · campo
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROLES = {
  admin:     { label: 'Administrador', home: '/producao', desc: 'Tudo, inclusive usuários' },
  operador:  { label: 'Operador',      home: '/producao', desc: 'Produção, painel, programador, comerciais e campo' },
  comercial: { label: 'Comercial',     home: '/comerciais', desc: 'Cadastro e disparo de comerciais; programação de VTs comerciais; marca d\'água' },
  campo:     { label: 'Campo',         home: '/campo', desc: 'Página de campo e marca d\'água (celular)' },
};
/** Páginas protegidas e quem pode abrir cada uma (playout e login são livres). */
const PAGES = {
  'producao.html':   ['admin', 'operador'],
  'control.html':    ['admin', 'operador'],
  'comerciais.html': ['admin', 'operador', 'comercial'],
  'programador.html': ['admin', 'operador', 'comercial'],
  'campo.html':      ['admin', 'operador', 'campo'],
  'marcadagua.html': ['admin', 'operador', 'comercial', 'campo'],
  'ia.html':         ['admin'],
  'usuarios.html':   ['admin', 'operador', 'comercial', 'campo'],
};
const PUBLIC_PAGES = new Set(['playout.html', 'login.html']);
const COOKIE = 'rc_session';

let C = null;            // configuração e dependências (init)
let USERS_FILE = '', SESS_FILE = '';
let usersCache = { mtime: -1, list: [] };
const sessions = new Map();     // sha256(token) → sessão
let lastLogin = {};             // usuário → timestamp
const captchas = new Map();     // id → { answer, exp }
const failsIp = new Map();      // ip → { count, until }
const failsUser = new Map();    // usuário → { count, until }

function init(opts) {
  C = opts;
  USERS_FILE = path.join(opts.root, 'users.json');
  SESS_FILE = path.join(opts.root, 'sessions.json');
  loadSessions();
  loadUsers();
  setInterval(cleanup, 60000).unref();
}
const cfg = () => {
  const a = (C.config && C.config.auth) || {};
  return {
    enabled: a.enabled !== false,
    hours: Math.max(5, Number(a.sessionHours) || 12),            // mínimo de 5 h
    captcha: a.captcha !== false,
  };
};
const now = () => Date.now();
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const normUser = (u) => String(u || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40);

/* ================================================================ Senhas */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt:16384:8:1:${salt.toString('base64')}:${key.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  try {
    const [alg, N, r, p, salt, key] = String(stored || '').split(':');
    if (alg !== 'scrypt') return false;
    const want = Buffer.from(key, 'base64');
    const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), want.length, { N: Number(N), r: Number(r), p: Number(p) });
    return crypto.timingSafeEqual(want, got);
  } catch (e) { return false; }
}
// para usuário inexistente: gasta o mesmo tempo (não revela quem existe)
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));

/* ============================================================== Usuários */
function sanitizeUser(u) {
  const role = ROLES[u.role] ? u.role : 'campo';
  const out = { name: String(u.name || u.user || '').trim().slice(0, 80), user: normUser(u.user), role, active: u.active !== false };
  if (u.hash) out.hash = String(u.hash);
  if (u.password !== undefined && u.password !== null && String(u.password) !== '') out.password = String(u.password);
  if (!out.name) out.name = out.user;
  return out;
}
function writeUsers(list) {
  const tmp = USERS_FILE + '.tmp';
  const data = { users: list.map((u) => ({ name: u.name, user: u.user, role: u.role, active: u.active, hash: u.hash })) };
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, USERS_FILE);
  usersCache = { mtime: fs.statSync(USERS_FILE).mtimeMs, list };
}
/** Lê users.json (relido quando muda no disco); converte senhas em texto. */
function loadUsers() {
  let mtime = 0;
  try { mtime = fs.statSync(USERS_FILE).mtimeMs; } catch (e) { mtime = 0; }
  if (mtime === usersCache.mtime) return usersCache.list;
  if (!mtime) {
    // primeira execução sem arquivo: cria um administrador com senha aleatória
    const pw = crypto.randomBytes(6).toString('base64url');
    const list = [{ name: 'Administrador', user: 'admin', role: 'admin', active: true, hash: hashPassword(pw) }];
    writeUsers(list);
    console.log(`\n  [usuários] users.json criado. Usuário: admin · senha: ${pw}  (troque em /usuarios)\n`);
    return list;
  }
  let raw;
  try { raw = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); }
  catch (e) { console.error('[usuários] users.json inválido — mantendo a versão anterior:', e.message); return usersCache.list; }
  const src = Array.isArray(raw) ? raw : Array.isArray(raw.users) ? raw.users : [];
  const seen = new Set();
  let changed = !Array.isArray(raw.users);
  const list = [];
  for (const x of src) {
    if (!x || !x.user) continue;
    const u = sanitizeUser(x);
    if (!u.user || seen.has(u.user)) continue;
    seen.add(u.user);
    if (u.password) { u.hash = hashPassword(u.password); delete u.password; changed = true; }
    if (!u.hash) { u.active = false; }            // sem senha: não entra
    list.push(u);
  }
  if (changed) { writeUsers(list); console.log(`[usuários] senhas em texto convertidas em hash (${USERS_FILE})`); }
  else usersCache = { mtime, list };
  return list;
}
const findUser = (user) => loadUsers().find((u) => u.user === normUser(user));
function publicUser(u) {
  const s = Array.from(sessions.values()).filter((x) => x.user === u.user && x.exp > now());
  return { name: u.name, user: u.user, role: u.role, roleLabel: ROLES[u.role].label, active: u.active, sessions: s.length, lastLogin: lastLogin[u.user] || 0 };
}
function listUsers() { return loadUsers().map(publicUser); }
function saveUser(params, actor) {
  const list = loadUsers().slice();
  const id = normUser(params.user);
  if (!id) throw new C.ApiError(400, 'usuário inválido (letras, números, ponto, hífen)');
  const i = list.findIndex((u) => u.user === id);
  const prev = i >= 0 ? list[i] : null;
  const u = sanitizeUser({ ...(prev || {}), ...params, user: id });
  delete u.password;
  if (params.password) {
    if (String(params.password).length < 6) throw new C.ApiError(400, 'a senha precisa de pelo menos 6 caracteres');
    u.hash = hashPassword(params.password);
  }
  if (!prev && !u.hash) throw new C.ApiError(400, 'defina uma senha para o novo usuário');
  if (prev && prev.role === 'admin' && (u.role !== 'admin' || !u.active) && list.filter((x) => x.role === 'admin' && x.active).length <= 1)
    throw new C.ApiError(409, 'é preciso manter pelo menos um administrador ativo');
  if (actor && actor.user === id && (u.role !== prev.role || !u.active)) throw new C.ApiError(409, 'você não pode mudar o próprio perfil nem se desativar');
  if (i >= 0) list[i] = u; else list.push(u);
  writeUsers(list);
  if (params.password || !u.active) revokeUser(id, params.password && actor && actor.user === id ? actor.sid : null);
  return publicUser(u);
}
function deleteUser(id, actor) {
  id = normUser(id);
  const list = loadUsers();
  const u = list.find((x) => x.user === id);
  if (!u) throw new C.ApiError(404, `usuário inexistente: "${id}"`);
  if (actor && actor.user === id) throw new C.ApiError(409, 'você não pode excluir o próprio usuário');
  if (u.role === 'admin' && list.filter((x) => x.role === 'admin' && x.active).length <= 1) throw new C.ApiError(409, 'é preciso manter pelo menos um administrador');
  writeUsers(list.filter((x) => x.user !== id));
  revokeUser(id);
  return true;
}
function changeOwnPassword(sess, current, next) {
  const u = findUser(sess.user);
  if (!u || !verifyPassword(current, u.hash)) throw new C.ApiError(403, 'senha atual incorreta');
  if (String(next || '').length < 6) throw new C.ApiError(400, 'a nova senha precisa de pelo menos 6 caracteres');
  saveUser({ user: u.user, password: next }, sess);
  return true;
}

/* =============================================================== Captcha */
// Letras desenhadas como traços vetoriais (grade 10×14): o texto não existe
// no SVG, só caminhos distorcidos. Caracteres sem ambiguidade (sem 0/O, 1/I…).
const GLYPHS = {
  A: [[[0, 14], [5, 0], [10, 14]], [[2, 9], [8, 9]]],
  C: [[[10, 2], [7, 0], [3, 0], [0, 4], [0, 10], [3, 14], [7, 14], [10, 12]]],
  D: [[[0, 0], [0, 14], [6, 14], [10, 10], [10, 4], [6, 0], [0, 0]]],
  E: [[[10, 0], [0, 0], [0, 14], [10, 14]], [[0, 7], [7, 7]]],
  F: [[[10, 0], [0, 0], [0, 14]], [[0, 7], [7, 7]]],
  H: [[[0, 0], [0, 14]], [[10, 0], [10, 14]], [[0, 7], [10, 7]]],
  J: [[[8, 0], [8, 10], [6, 14], [2, 14], [0, 11]]],
  K: [[[0, 0], [0, 14]], [[10, 0], [0, 8]], [[3, 6], [10, 14]]],
  L: [[[0, 0], [0, 14], [10, 14]]],
  M: [[[0, 14], [0, 0], [5, 8], [10, 0], [10, 14]]],
  N: [[[0, 14], [0, 0], [10, 14], [10, 0]]],
  P: [[[0, 14], [0, 0], [7, 0], [10, 2], [10, 5], [7, 7], [0, 7]]],
  R: [[[0, 14], [0, 0], [7, 0], [10, 2], [10, 5], [7, 7], [0, 7]], [[5, 7], [10, 14]]],
  T: [[[0, 0], [10, 0]], [[5, 0], [5, 14]]],
  U: [[[0, 0], [0, 10], [3, 14], [7, 14], [10, 10], [10, 0]]],
  V: [[[0, 0], [5, 14], [10, 0]]],
  W: [[[0, 0], [2, 14], [5, 5], [8, 14], [10, 0]]],
  X: [[[0, 0], [10, 14]], [[10, 0], [0, 14]]],
  Y: [[[0, 0], [5, 7], [10, 0]], [[5, 7], [5, 14]]],
  3: [[[0, 1], [3, 0], [8, 0], [10, 3], [8, 6], [4, 7], [8, 8], [10, 11], [8, 14], [3, 14], [0, 13]]],
  4: [[[7, 14], [7, 0], [0, 10], [10, 10]]],
  6: [[[9, 1], [6, 0], [3, 0], [0, 4], [0, 11], [3, 14], [7, 14], [10, 11], [10, 9], [7, 7], [3, 7], [0, 9]]],
  7: [[[0, 0], [10, 0], [4, 14]]],
  9: [[[10, 5], [7, 7], [3, 7], [0, 5], [0, 3], [3, 0], [7, 0], [10, 3], [10, 10], [7, 14], [3, 14], [1, 13]]],
};
const ALPHABET = Object.keys(GLYPHS);
const rnd = (a, b) => a + crypto.randomInt(0, 1e6) / 1e6 * (b - a);
const pick = (arr) => arr[crypto.randomInt(0, arr.length)];
function captchaSvg(text) {
  const W = 230, H = 76;
  const inks = ['#1d3557', '#7b2cbf', '#9d0208', '#005f73', '#3a5a40', '#6a040f', '#1b263b'];
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`);
  const bg = `hsl(${crypto.randomInt(0, 360)},35%,92%)`;
  out.push(`<rect width="${W}" height="${H}" fill="${bg}"/>`);
  // ruído de fundo: pontos e arcos claros
  for (let i = 0; i < 46; i++) out.push(`<circle cx="${rnd(0, W).toFixed(1)}" cy="${rnd(0, H).toFixed(1)}" r="${rnd(0.6, 1.8).toFixed(1)}" fill="${pick(inks)}" opacity="${rnd(0.15, 0.45).toFixed(2)}"/>`);
  for (let i = 0; i < 3; i++) out.push(`<path d="M${rnd(-10, 30).toFixed(1)} ${rnd(0, H).toFixed(1)} Q${rnd(60, 170).toFixed(1)} ${rnd(-30, H + 30).toFixed(1)} ${rnd(200, 245).toFixed(1)} ${rnd(0, H).toFixed(1)}" fill="none" stroke="${pick(inks)}" stroke-width="${rnd(1, 2).toFixed(1)}" opacity="${rnd(0.25, 0.5).toFixed(2)}"/>`);
  const ph = rnd(0, Math.PI * 2), fq = rnd(0.035, 0.06), amp = rnd(2, 4);
  const step = (W - 30) / text.length;
  [...text].forEach((ch, i) => {
    const s = rnd(2.5, 3.1), rot = rnd(-0.38, 0.38);
    const cx = 18 + step * (i + 0.5) + rnd(-4, 4), cy = H / 2 + rnd(-6, 6);
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const ink = pick(inks), sw = rnd(2.4, 3.4).toFixed(1);
    for (const stroke of GLYPHS[ch]) {
      const pts = stroke.map(([x, y]) => {
        const gx = (x + rnd(-0.55, 0.55) - 5) * s, gy = (y + rnd(-0.55, 0.55) - 7) * s;
        let X = cx + gx * cos - gy * sin, Y = cy + gx * sin + gy * cos;
        Y += Math.sin(X * fq + ph) * amp;
        return `${X.toFixed(1)} ${Y.toFixed(1)}`;
      });
      out.push(`<path d="M${pts.join(' L')}" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
  });
  // riscos por cima das letras
  for (let i = 0; i < 2; i++) {
    const y0 = rnd(15, H - 15);
    out.push(`<path d="M${rnd(0, 20).toFixed(1)} ${y0.toFixed(1)} C${rnd(50, 90).toFixed(1)} ${rnd(0, H).toFixed(1)} ${rnd(130, 180).toFixed(1)} ${rnd(0, H).toFixed(1)} ${rnd(210, 230).toFixed(1)} ${rnd(15, H - 15).toFixed(1)}" fill="none" stroke="${pick(inks)}" stroke-width="${rnd(1.2, 2).toFixed(1)}" opacity=".7"/>`);
  }
  out.push('</svg>');
  return out.join('');
}
function newCaptcha() {
  const text = Array.from({ length: 5 }, () => pick(ALPHABET)).join('');
  const id = crypto.randomBytes(16).toString('hex');
  if (captchas.size > 5000) cleanup(true);
  captchas.set(id, { answer: text, exp: now() + 5 * 60000 });
  return { id, svg: captchaSvg(text), expiresIn: 300 };
}
/** Confere e consome o captcha (vale uma única tentativa). */
function checkCaptcha(id, answer) {
  const c = captchas.get(String(id || ''));
  captchas.delete(String(id || ''));
  if (!c || c.exp < now()) return false;
  const a = String(answer || '').toUpperCase().replace(/\s+/g, '');
  return a.length === c.answer.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(c.answer));
}

/* =============================================================== Sessões */
function loadSessions() {
  try {
    const raw = JSON.parse(fs.readFileSync(SESS_FILE, 'utf8'));
    for (const s of raw.sessions || []) if (s && s.id && s.exp > now()) sessions.set(s.id, s);
    lastLogin = raw.lastLogin || {};
  } catch (e) { /* sem sessões salvas */ }
}
let saveT = null, saveAt = 0;
function saveSessions(soon) {
  const at = now() + (soon ? 200 : 5000);
  if (saveT && saveAt <= at) return;          // já há uma gravação marcada antes
  clearTimeout(saveT);
  saveAt = at;
  saveT = setTimeout(() => {
    saveT = null; saveAt = 0;
    try {
      const tmp = SESS_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ sessions: Array.from(sessions.values()), lastLogin }));
      fs.renameSync(tmp, SESS_FILE);
    } catch (e) { console.error('[sessões]', e.message); }
  }, soon ? 200 : 5000);
}
function cleanup(force) {
  const t = now();
  for (const [k, s] of sessions) if (s.exp < t) sessions.delete(k);
  for (const [k, c] of captchas) if (c.exp < t || force) captchas.delete(k);
  for (const m of [failsIp, failsUser]) for (const [k, f] of m) if (f.until < t && f.at < t - 3600000) m.delete(k);
}
function throttle(map, key, limit, ms) {
  const f = map.get(key);
  if (f && f.until > now()) return Math.ceil((f.until - now()) / 1000);
  return 0;
}
function fail(map, key, limit, ms) {
  const f = map.get(key) || { count: 0, until: 0, at: 0 };
  if (f.until && f.until <= now()) f.count = 0;
  f.count++; f.at = now();
  f.until = f.count >= limit ? now() + ms : 0;
  map.set(key, f);
}
function login(params, ip, ua) {
  const c = cfg();
  const user = normUser(params.user);
  const wait = Math.max(throttle(failsIp, ip), throttle(failsUser, user));
  if (wait) throw new C.ApiError(429, `muitas tentativas — aguarde ${wait} s`, { captcha: true });
  if (c.captcha && !checkCaptcha(params.captchaId, params.captcha)) {
    fail(failsIp, ip, 30, 60000);
    throw new C.ApiError(400, 'código de verificação incorreto ou expirado', { captcha: true });
  }
  const u = findUser(user);
  const ok = verifyPassword(params.password || '', u ? u.hash : DUMMY_HASH) && u && u.active;
  if (!ok) {
    // por usuário: 8 erros → 5 min; por IP (redação inteira pode sair pelo mesmo IP): 20 → 1 min
    fail(failsIp, ip, 20, 60000); fail(failsUser, user, 8, 5 * 60000);
    C.addLog(ip, { note: `login recusado (${user || '?'})` });
    throw new C.ApiError(401, 'usuário ou senha inválidos', { captcha: true });
  }
  failsIp.delete(ip); failsUser.delete(user);
  const token = crypto.randomBytes(32).toString('hex');
  const sid = hashToken(token);
  const t = now();
  const s = { id: sid, user: u.user, created: t, lastSeen: t, exp: t + c.hours * 3600000, ip, ua: String(ua || '').slice(0, 160) };
  sessions.set(sid, s);
  lastLogin[u.user] = t;
  saveSessions(true);
  C.addLog(ip, { note: `${u.name} entrou (${ROLES[u.role].label})` });
  return { token, maxAge: c.hours * 3600, user: { name: u.name, user: u.user, role: u.role, roleLabel: ROLES[u.role].label, home: ROLES[u.role].home } };
}
function tokenFromReq(req) {
  const ck = String(req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(COOKIE + '='));
  if (ck) return decodeURIComponent(ck.slice(COOKIE.length + 1));
  return String(req.headers['x-session'] || req.headers['x-field-session'] || '');
}
/** Sessão do pedido (renova a validade a cada uso) ou null. */
function sessionFromReq(req) {
  const tok = tokenFromReq(req);
  if (!tok) return null;
  const sid = hashToken(tok);
  const s = sessions.get(sid);
  if (!s) return null;
  const t = now();
  if (s.exp < t) { sessions.delete(sid); saveSessions(); return null; }
  const u = findUser(s.user);
  if (!u || !u.active) { sessions.delete(sid); saveSessions(); return null; }
  s.lastSeen = t; s.exp = t + cfg().hours * 3600000;    // validade renovada a cada uso
  saveSessions();
  return { sid, token: tok, user: u.user, name: u.name, role: u.role, roleLabel: ROLES[u.role].label, home: ROLES[u.role].home, expiresAt: s.exp, via: req.headers.cookie && req.headers.cookie.includes(COOKIE + '=') ? 'cookie' : 'header' };
}
function logout(req) {
  const tok = tokenFromReq(req);
  if (!tok) return false;
  const ok = sessions.delete(hashToken(tok));
  saveSessions(true);
  return ok;
}
function revokeUser(user, keepSid) {
  for (const [k, s] of sessions) if (s.user === user && k !== keepSid) sessions.delete(k);
  saveSessions(true);
}
function listSessions() {
  const t = now();
  return Array.from(sessions.values()).filter((s) => s.exp > t)
    .map((s) => ({ id: s.id.slice(0, 12), user: s.user, created: s.created, lastSeen: s.lastSeen, exp: s.exp, ip: s.ip, ua: s.ua }));
}
function revokeSession(shortId) {
  for (const k of sessions.keys()) if (k.startsWith(String(shortId)) && String(shortId).length >= 8) { sessions.delete(k); saveSessions(true); return true; }
  return false;
}
function cookie(token, maxAge, req) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || (req.socket && req.socket.encrypted) ? '; Secure' : '';
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
/** Pedido feito por outro site com o cookie de sessão (CSRF)? */
function crossSite(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return true;
  const o = req.headers.origin;
  if (!o || o === 'null') return false;
  try { return new URL(o).host !== req.headers.host; } catch (e) { return true; }
}
const canOpen = (page, role) => !PAGES[page] || PAGES[page].includes(role);

module.exports = {
  init, cfg, ROLES, PAGES, PUBLIC_PAGES,
  newCaptcha, login, logout, sessionFromReq, cookie, clearCookie, crossSite, canOpen,
  listUsers, saveUser, deleteUser, changeOwnPassword, listSessions, revokeSession, loadUsers,
};
// somente para testes automatizados no mesmo processo (não é acessível pela rede)
module.exports._test = { captchas, sessions };

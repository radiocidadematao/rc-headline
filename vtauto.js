'use strict';
/* ==========================================================================
   RC HEADLINE — Programador de GC automático (VT no PGM do vMix)

   O RC Controle consulta a API local do vMix (no máximo a cada 1 s) e envia
   para POST /api/vmix/report o XML (ou um JSON) com o input que está no PGM,
   o estado (Running/Paused/Completed) e a posição. Quando o arquivo é um VT
   cadastrado aqui, os gráficos programados entram e saem nos tempos exatos
   do VT — seguindo pausa, retorno, avanço e retrocesso.

   Regras com o operador:
   - o que o operador colocou ANTES do VT e o VT precisa usar é tirado do ar,
     guardado e devolvido depois quando faz sentido (ticker, relógio, logo,
     redes, contagem); manchete, título, GC, ao vivo, crédito… não voltam;
   - o que o operador colocar DURANTE o VT tem prioridade: o programa não
     mexe naquele elemento enquanto ele estiver no ar;
   - quando a execução volta para o operador (fim, saída do PGM, suspensão,
     cancelamento), a manchete fica desligada e o ticker que já rodava antes
     continua.

   Arquivos: vtprograms.json (cadastro), vt-history.json (versões),
   vtlog/AAAA-MM-DD.jsonl (registro de tudo).
   ========================================================================== */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let C = null;                 // dependências (init)
const SRC = 'programador';    // origem dos comandos do programa (as-run, log)

const CATEGORIES = [
  { id: 'materia', label: 'Matéria jornalística', short: 'MATÉRIA', color: '#3e63dd' },
  { id: 'comercial', label: 'Comercial', short: 'COMERCIAL', color: '#f76b15' },
  { id: 'institucional', label: 'Institucional', short: 'INSTITUC.', color: '#30a46c' },
  { id: 'outros', label: 'Outros', short: 'OUTROS', color: '#8e4ec6' },
];
const CAT_IDS = CATEGORIES.map((c) => c.id);
const ENTRY_MODES = {
  keep: 'Manter os gráficos do operador (só sai o que o VT precisar)',
  hideHeadline: 'Tirar a manchete, o título e o GC do operador',
  hideAll: 'Tirar todos os gráficos do operador',
};
const DEFAULT_ENTRY = { materia: 'keep', comercial: 'hideAll', institucional: 'keep', outros: 'keep' };
/** Duração padrão de cada tipo de gráfico (s). */
const DEFAULT_DUR = { gc: 6, manchete: 10, live: 10, credit: 6, title: 8, tag: 8, clock: 30, logo: 30, ticker: 30, breaking: 10, infobox: 10, quote: 10, social: 10, countdown: 15 };
const DEFAULT_RETURN = ['ticker', 'clock', 'logo', 'social', 'countdown'];

/* --------------------------------------------------------------- utilitários */
const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r1 = (v) => Math.round(v * 10) / 10;
const newId = (p) => p + '-' + crypto.randomBytes(4).toString('hex');
const slug = (x) => String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
const clone = (o) => JSON.parse(JSON.stringify(o));
const vcfg = () => Object.assign({ leadMs: 0, staleMs: 2500, signalEndMs: 10000, minRemainingMs: 1000, restore: DEFAULT_RETURN, tickMs: 50 }, (C.config && C.config.vtauto) || {});

/** "mm:ss", "hh:mm:ss", "mm:ss.d", "75", 75 → segundos. */
function parseTime(v) {
  if (typeof v === 'number') return v;
  const s = String(v == null ? '' : v).trim().replace(',', '.');
  if (!s) return 0;
  if (!s.includes(':')) return num(s);
  const p = s.split(':').map((x) => num(x));
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
}
function fmtTime(sec) {
  sec = Math.max(0, num(sec));
  const m = Math.floor(sec / 60), s = sec - m * 60;
  const h = Math.floor(m / 60);
  const ss = (s < 10 ? '0' : '') + s.toFixed(1).replace(/\.0$/, '');
  return h ? `${h}:${String(m % 60).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

/* -------------------------------------------- nome do arquivo → padrão */
const normName = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^.*[\\/]/, '').toLowerCase().replace(/\s+/g, ' ').trim();
const stripExt = (s) => s.replace(/\.[a-z0-9]{2,5}$/i, '');
const patternsOf = (match) => String(match || '').split(/[\n;]+/).map(normName).filter(Boolean);
function nameMatches(name, pattern) {
  const n = stripExt(normName(name));
  const p = stripExt(pattern);
  if (!n || !p) return false;
  if (!p.includes('*') && !p.includes('?')) return n === p;
  const rx = new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
  return rx.test(n);
}

/* ======================================================= Cadastro (VTs) */
let db = { version: 1, settings: { enabled: true }, vts: [] };
let FILE = '', HIST_FILE = '', LOG_DIR = '';
let saveT = null, history = {};

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const vts = [];
    for (const v of raw.vts || []) { try { vts.push(normVt(v, v, true)); } catch (e) { console.warn('[programador] VT ignorado:', e.message); } }
    db = { version: 1, settings: Object.assign({ enabled: true }, raw.settings || {}), vts };
  } catch (e) {
    if (fs.existsSync(FILE)) console.error('[programador] vtprograms.json inválido:', e.message);
    db = { version: 1, settings: { enabled: true }, vts: [] };
  }
  try { history = JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')) || {}; } catch (e) { history = {}; }
}
function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
function save(now) {
  clearTimeout(saveT);
  const go = () => { try { writeAtomic(FILE, db); } catch (e) { console.error('[programador] erro ao gravar:', e.message); } };
  if (now) return go();
  saveT = setTimeout(go, 150);
}
function saveHistory() { try { writeAtomic(HIST_FILE, history); } catch (e) { console.error('[programador] histórico:', e.message); } }

function normCue(c, keepId) {
  c = c || {};
  const kind = String(c.kind || '').toLowerCase();
  if (kind !== 'gc' && !C.P.KINDS[kind]) throw new C.ApiError(400, `tipo de gráfico inválido: "${c.kind}" (use gc, ${Object.keys(C.P.KINDS).join(', ')})`);
  let data;
  if (kind === 'gc') {
    const d = Object.assign({}, c.data || {});
    data = { name: clean(d.name !== undefined ? d.name : c.name).slice(0, 200), role: clean(d.role !== undefined ? d.role : c.role).slice(0, 200) };
  } else {
    data = C.P.normalizeItem({ kind, data: c.data || {} }).data;
    // o programa nunca troca perfil/variação do operador nem toca stinger
    if ('profile' in data) data.profile = '';
    if ('variation' in data) data.variation = '';
    if ('stinger' in data) data.stinger = false;
  }
  const dur = c.dur === undefined && c.duration === undefined ? DEFAULT_DUR[kind] || 6 : parseTime(c.dur !== undefined ? c.dur : c.duration);
  return {
    id: keepId && c.id ? String(c.id).replace(/[^\w-]/g, '').slice(0, 40) || newId('cue') : newId('cue'),
    kind,
    start: r1(clamp(parseTime(c.start), 0, 36000)),
    dur: r1(clamp(dur, 0, 36000)),
    label: clean(c.label).slice(0, 120),
    enabled: c.enabled !== false,
    gb: kind === 'gc' ? String(c.gb || '').slice(0, 40) : '',
    notes: String(c.notes || '').slice(0, 500),
    data,
  };
}
function normVt(input, prev, keepIds) {
  input = input || {};
  const name = clean(input.name).slice(0, 160);
  if (!name) throw new C.ApiError(400, 'informe o nome do VT');
  const match = String(input.match !== undefined ? input.match : (prev && prev.match) || '').split(/[\n;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 20).join('\n');
  if (!match) throw new C.ApiError(400, 'informe o nome do arquivo do VT (como aparece no vMix)');
  const category = CAT_IDS.includes(input.category) ? input.category : 'materia';
  const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : '');
  const cues = (Array.isArray(input.cues) ? input.cues : []).slice(0, 500).map((c) => normCue(c, keepIds !== false)).sort((a, b) => a.start - b.start);
  const seen = new Set();
  for (const c of cues) { while (seen.has(c.id)) c.id = newId('cue'); seen.add(c.id); }
  return {
    id: (prev && prev.id) || slug(input.id) || slug(name) || newId('vt'),
    name, category, match,
    duration: r1(clamp(parseTime(input.duration), 0, 36000)),
    active: input.active !== false,
    validFrom: day(input.validFrom), validUntil: day(input.validUntil),
    entry: ENTRY_MODES[input.entry] ? input.entry : DEFAULT_ENTRY[category],
    endHideHeadline: input.endHideHeadline !== false,
    offset: r1(clamp(num(input.offset), -10, 10)),
    client: String(input.client || '').slice(0, 60),
    notes: String(input.notes || '').slice(0, 2000),
    media: normMedia(input.media),
    cues,
    markers: (Array.isArray(input.markers) ? input.markers : []).slice(0, 200).map((m) => ({ t: r1(clamp(parseTime(m.t), 0, 36000)), label: clean(m.label).slice(0, 80) })).sort((a, b) => a.t - b.t),
    rev: (prev && prev.rev) || num(input.rev, 0) || 0,
    createdAt: (prev && prev.createdAt) || input.createdAt || new Date().toISOString(),
    createdBy: (prev && prev.createdBy) || input.createdBy || '',
    updatedAt: input.updatedAt || (prev && prev.updatedAt) || new Date().toISOString(),
    updatedBy: input.updatedBy || (prev && prev.updatedBy) || '',
  };
}
const getVt = (id) => db.vts.find((v) => v.id === id) || null;
/** Mídia de referência do projeto (só para a prévia no editor; o vMix usa o arquivo dele). */
function normMedia(m) {
  if (!m || typeof m !== 'object' || !(m.name || m.path)) return null;
  const p = String(m.path || '').trim().slice(0, 1000);
  return {
    name: clean(m.name || p.replace(/\\/g, '/').split('/').pop()).slice(0, 260),
    path: p,
    size: Math.max(0, num(m.size)), lastModified: Math.max(0, num(m.lastModified)),
    duration: r1(Math.max(0, num(m.duration))), type: clean(m.type).slice(0, 80),
    source: ['server', 'local', 'upload'].includes(m.source) ? m.source : (p ? 'server' : 'local'),
    addedAt: m.addedAt || new Date().toISOString(), addedBy: clean(m.addedBy).slice(0, 80),
  };
}
function todayStr() { return C.localParts(Date.now()).date; }
function validNow(vt) {
  if (!vt.active) return false;
  const d = todayStr();
  if (vt.validFrom && d < vt.validFrom) return false;
  if (vt.validUntil && d > vt.validUntil) return false;
  return true;
}
/** Qual VT corresponde a um nome de arquivo (exato vence curinga; o padrão mais longo vence). */
function findVt(names, opts = {}) {
  names = [].concat(names).filter(Boolean);
  let best = null;
  for (const vt of db.vts) {
    if (!opts.all && !validNow(vt)) continue;
    for (const p of patternsOf(vt.match)) {
      if (!names.some((n) => nameMatches(n, p))) continue;
      const score = (p.includes('*') || p.includes('?') ? 0 : 1000) + p.length;
      if (!best || score > best.score || (score === best.score && vt.updatedAt > best.vt.updatedAt)) best = { vt, score, pattern: p };
    }
  }
  return best;
}
/** VTs que disputam o mesmo nome de arquivo. */
function conflicts() {
  const out = {};
  for (const a of db.vts) for (const b of db.vts) {
    if (a.id >= b.id) continue;
    const pa = patternsOf(a.match), pb = patternsOf(b.match);
    if (pa.some((x) => pb.includes(x))) { (out[a.id] = out[a.id] || []).push(b.id); (out[b.id] = out[b.id] || []).push(a.id); }
  }
  return out;
}

/* ================================================================ Registro */
const recent = [];
function log(type, info = {}) {
  const at = Date.now();
  const e = { at, type, ...info };
  recent.unshift(e); if (recent.length > 300) recent.pop();
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFile(path.join(LOG_DIR, C.localParts(at).date + '.jsonl'), JSON.stringify(e) + '\n', () => {});
  } catch (err) { /* sem disco: segue */ }
  C.broadcast('vtlog', e);
  return e;
}
const vtRef = (vt) => (vt ? { id: vt.id, name: vt.name, category: vt.category } : null);
const cueRef = (c) => (c ? { id: c.id, kind: c.kind, label: cueLabel(c), start: c.start, dur: c.dur } : null);
function cueLabel(c) {
  if (c.label) return c.label;
  if (c.kind === 'gc') return [c.data.name, c.data.role].filter(Boolean).join(' — ') || 'GC';
  const s = C.P.summary({ kind: c.kind, data: c.data });
  return clean(s.main || s.sub || (C.P.KINDS[c.kind] || {}).label || c.kind).slice(0, 120);
}
function logDays() {
  try { return fs.readdirSync(LOG_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse(); } catch (e) { return []; }
}
function readLog(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new C.ApiError(400, 'data inválida (use AAAA-MM-DD)');
  try {
    return fs.readFileSync(path.join(LOG_DIR, day + '.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { return []; }
}
const LOG_LABEL = {
  create: 'VT criado', save: 'VT alterado', delete: 'VT excluído', restore: 'versão restaurada', import: 'importação',
  detect: 'VT detectado no PGM', start: 'execução iniciada', 'cue-in': 'gráfico no ar', 'cue-out': 'gráfico saiu',
  'cue-skip': 'gráfico não entrou', 'operator': 'operador assumiu', seek: 'posição alterada', pause: 'VT pausado', play: 'VT rodando',
  suspend: 'execução suspensa', resume: 'execução retomada', cancel: 'programação cancelada', rearm: 'programação reativada',
  end: 'execução encerrada', signal: 'sinal do vMix', enabled: 'automação', simulate: 'simulação', media: 'mídia', export: 'exportação',
};

/* ================================================================== Motor */
const eng = {
  report: null,       // último relatório do vMix { at, pgm, preview, source, ip, count }
  count: 0,
  seen: new Map(),    // nome → { name, file, type, duration, lastAt, count }
  session: null,
  cancelled: null,    // { vtId, key } — não reativa até o VT sair do PGM
  done: null,         // { vtId, key } — VT chegou ao fim e continua parado no PGM
  sim: null,          // simulação: { vtId, title, base, at, state, duration, by }
  lastEnd: null,
  lastBroadcast: 0,
  signalLost: false,
};
const RET = () => new Set(vcfg().restore || DEFAULT_RETURN);
const isOwned = (el) => !!(eng.session && eng.session.owned[el]);

/* ---------------------------------------------- relatório do vMix (XML/JSON) */
function decode(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'quot') return '"'; if (k === 'apos') return "'";
    return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
  });
}
function attrsOf(s) { const o = {}; String(s || '').replace(/([\w:-]+)\s*=\s*"([^"]*)"/g, (m, k, v) => { o[k] = decode(v); return m; }); return o; }
/** Lê o XML de http://127.0.0.1:8088/api do vMix: input ativo (PGM), preview e lista de inputs. */
function parseVmixXml(xml) {
  xml = String(xml || '');
  if (!/<vmix[\s>]/i.test(xml)) throw new C.ApiError(400, 'XML do vMix inválido (esperado <vmix>…</vmix>)');
  const tag = (t) => { const m = xml.match(new RegExp(`<${t}>\\s*([^<]*?)\\s*</${t}>`, 'i')); return m ? decode(m[1]) : ''; };
  const inputs = [];
  const rx = /<input\b([^>]*?)(?:\/>|>([\s\S]*?)<\/input>)/gi;
  let m;
  while ((m = rx.exec(xml))) {
    const a = attrsOf(m[1]);
    const inner = m[2] || '';
    const textOnly = decode(inner.replace(/<[\s\S]*?>/g, '')).trim();
    let file = '';
    const sel = inner.match(/<item\b[^>]*selected\s*=\s*"true"[^>]*>([\s\S]*?)<\/item>/i);
    if (sel) file = decode(sel[1]).trim();
    inputs.push({ number: num(a.number), key: a.key || '', type: a.type || '', title: a.title || textOnly, shortTitle: a.shortTitle || '', state: a.state || '', position: num(a.position), duration: num(a.duration), loop: /true/i.test(a.loop || ''), file });
  }
  const byNum = (n) => inputs.find((i) => i.number === num(n)) || null;
  return { version: tag('version'), edition: tag('edition'), active: byNum(tag('active')), preview: byNum(tag('preview')), inputs: inputs.length, recording: /true/i.test(tag('recording')), streaming: /true/i.test(tag('streaming')) };
}
function normPgm(x) {
  if (!x || typeof x !== 'object') return null;
  const title = clean(x.title || x.name || x.file || '');
  const file = clean(x.file || x.filename || x.path || '');
  if (!title && !file) return null;
  let st = String(x.state || '').toLowerCase();
  st = st.startsWith('run') || st === 'playing' || st === 'play' ? 'Running' : st.startsWith('pause') ? 'Paused' : st.startsWith('compl') || st === 'ended' || st === 'stopped' ? 'Completed' : x.playing === true ? 'Running' : 'Paused';
  return {
    number: num(x.number), key: String(x.key || x.number || title || file).slice(0, 80), type: clean(x.type || ''),
    title, shortTitle: clean(x.shortTitle || ''), file, state: st,
    position: Math.max(0, num(x.position)), duration: Math.max(0, num(x.duration)), loop: !!x.loop,
  };
}
const namesOf = (p) => (p ? [p.file, p.title, p.shortTitle].filter(Boolean) : []);

/** POST /api/vmix/report — chamado pelo RC Controle a cada ≤ 1 s. */
function ingest(params, meta) {
  const now = Date.now();
  let parsed;
  if (params.xml) parsed = parseVmixXml(params.xml);
  else if (params.active || params.title || params.file) parsed = { active: params.active || params, preview: params.preview || null, version: params.version || '' };
  else throw new C.ApiError(400, 'envie o XML do vMix (corpo XML ou {"xml":"…"}) ou {"active":{"title","state","position","duration"}}');
  const ageMs = clamp(num(params.ageMs), 0, 5000);
  const pgm = normPgm(parsed.active);
  const pvw = normPgm(parsed.preview);
  if (pgm) pgm.at = now - ageMs;
  if (eng.report) { const d = now - eng.report.at; if (d < 10000) eng.iv = eng.iv ? eng.iv * 0.8 + d * 0.2 : d; }
  const wasLost = !eng.report || now - eng.report.at > vcfg().staleMs;
  eng.count++;
  eng.report = { at: now, pgm, preview: pvw, version: parsed.version || '', source: clean(params.source || meta.source || 'RC Controle').slice(0, 60), ip: meta.ip || '', count: eng.count };
  if (wasLost && eng.signalLost) { eng.signalLost = false; log('signal', { note: 'sinal do vMix restabelecido', source: eng.report.source }); }
  for (const p of [pgm, pvw]) {
    if (!p || !(p.duration > 0)) continue;
    const nm = p.file ? p.file.replace(/^.*[\\/]/, '') : p.title;
    const s = eng.seen.get(nm) || { name: nm, count: 0 };
    Object.assign(s, { title: p.title, file: p.file, type: p.type, duration: Math.round(p.duration / 100) / 10, lastAt: now }); s.count++;
    eng.seen.set(nm, s);
    if (eng.seen.size > 60) eng.seen.delete([...eng.seen.values()].sort((a, b) => a.lastAt - b.lastAt)[0].name);
  }
  evaluate(now);
  const sig = [pgm ? (pgm.file || pgm.title) + pgm.state : '', pvw ? pvw.file || pvw.title : '', eng.signalLost].join('|');
  if (sig !== eng.lastSig || now - eng.lastBroadcast > 3000) { eng.lastSig = sig; publish(true); }
  const st = status(now);
  return { session: st.session ? { vt: st.session.vtName, state: st.session.state, pos: st.session.pos, next: st.session.next } : null, match: st.match, enabled: st.enabled };
}

/* --------------------------------------------------------------- simulação */
function simPgm(now) {
  const s = eng.sim;
  let pos = s.state === 'Running' ? s.base + (now - s.at) : s.base;
  let state = s.state;
  if (s.duration && pos >= s.duration) { pos = s.duration; state = 'Completed'; if (!s.endAt) s.endAt = now; }
  return { number: 0, key: 'sim:' + s.vtId, type: 'Simulação', title: s.title, file: s.title, shortTitle: '', state, position: pos, duration: s.duration, at: now };
}
function simulate(params, by) {
  const action = String(params.action || 'play');
  if (action === 'stop') {
    if (eng.sim) { log('simulate', { vt: vtRef(getVt(eng.sim.vtId)), note: 'simulação encerrada', by }); eng.sim = null; evaluate(Date.now()); }
    return { sim: null };
  }
  const now = Date.now();
  const vt = getVt(params.vt || (eng.sim && eng.sim.vtId));
  if (!vt) throw new C.ApiError(404, 'VT não encontrado');
  const pos = Math.max(0, parseTime(params.position !== undefined ? params.position : params.from) * 1000);
  const cur = eng.sim && eng.sim.vtId === vt.id ? simPgm(now) : null;
  const base = params.position !== undefined || params.from !== undefined || !cur ? pos : cur.position;
  const durMs = (vt.duration || Math.max(10, ...vt.cues.map((c) => c.start + (c.dur || 10)))) * 1000;
  eng.sim = { vtId: vt.id, title: patternsOf(vt.match)[0].replace(/\*/g, '') || vt.name, base, at: now, state: action === 'pause' ? 'Paused' : 'Running', duration: durMs, by };
  if (!cur) { eng.cancelled = null; eng.done = null; log('simulate', { vt: vtRef(vt), note: `simulação no ar a partir de ${fmtTime(base / 1000)}`, by }); }
  evaluate(now);
  return { sim: simInfo(now) };
}
function simInfo(now) {
  if (!eng.sim) return null;
  const p = simPgm(now);
  return { vtId: eng.sim.vtId, state: p.state, position: p.position, duration: p.duration, by: eng.sim.by };
}

/* ------------------------------------------------------------- avaliação */
function currentSource(now) {
  if (eng.sim) return { pgm: simPgm(now), fresh: true, sim: true };
  const r = eng.report;
  if (!r) return { pgm: null, fresh: false };
  return { pgm: r.pgm, fresh: now - r.at <= vcfg().staleMs, age: now - r.at };
}
function rawPos(pgm, now) {
  const cfg = vcfg();
  const run = pgm.state === 'Running' ? Math.min(now - pgm.at, cfg.staleMs) : 0;
  let ms = pgm.position + run;
  if (pgm.duration > 0) ms = Math.min(ms, pgm.duration);
  return ms / 1000;
}

function evaluate(now = Date.now()) {
  const cfg = vcfg();
  const src = currentSource(now);
  const s = eng.session;
  if (!src.fresh) {
    if (eng.report && !eng.signalLost && now - eng.report.at > cfg.staleMs) {
      eng.signalLost = true;
      log('signal', { note: `sem sinal do vMix há ${Math.round((now - eng.report.at) / 1000)} s`, vt: s ? vtRef(getVt(s.vtId)) : null });
      if (s) s.state = 'signal';
      publish(true);
    }
    if (s && eng.report && now - eng.report.at > cfg.signalEndMs) endSession('sem sinal do vMix', now);
    return;
  }
  const pgm = src.pgm;
  const hit = pgm ? findVt(namesOf(pgm)) : null;
  const key = pgm ? pgm.key + '|' + (pgm.file || pgm.title) : '';
  // VT saiu do PGM (ou trocou)
  if (!hit) {
    if (s) endSession(pgm ? `saiu do PGM (entrou ${pgm.title || pgm.file})` : 'saiu do PGM', now);
    eng.cancelled = null; eng.done = null;
    if (src.sim && eng.sim && eng.sim.endAt && now - eng.sim.endAt > 1500) eng.sim = null;
    return;
  }
  const vt = hit.vt;
  if (eng.cancelled && (eng.cancelled.vtId !== vt.id || eng.cancelled.key !== key)) eng.cancelled = null;
  if (eng.done && (eng.done.vtId !== vt.id || eng.done.key !== key)) eng.done = null;
  if (s && (s.vtId !== vt.id || s.key !== key)) endSession(`trocou para ${vt.name}`, now);
  const pos = rawPos(pgm, now) + vt.offset + cfg.leadMs / 1000;
  // fim do VT: gráficos saem; não recomeça até voltar a rodar do início ou sair do PGM
  const ended = pgm.state === 'Completed' || (pgm.duration > 0 && pgm.position >= pgm.duration - 40 && pgm.state !== 'Running');
  if (eng.done) {
    if (!ended && pgm.state === 'Running' && pos < (pgm.duration / 1000 || vt.duration || 1e9) - 1.5) eng.done = null;
    else return;
  }
  if (ended) {
    if (eng.session) endSession('fim do VT', now);
    eng.done = { vtId: vt.id, key };
    if (src.sim && eng.sim && now - (eng.sim.endAt || now) > 1500) eng.sim = null;
    return;
  }
  if (eng.cancelled) return;
  if (!db.settings.enabled) { if (eng.session) endSession('automação desligada', now); return; }
  if (C.takeoverActive()) return;
  if (!eng.session) startSession(vt, pgm, key, pos, now, !!src.sim);
  const ss = eng.session;
  if (!ss) return;
  // estado e posição
  const prevState = ss.state;
  ss.vstate = pgm.state;
  if (ss.suspended) ss.state = 'suspended';
  else ss.state = pgm.state === 'Running' ? 'running' : 'paused';
  if (prevState !== ss.state && !ss.suspended && (prevState === 'running' || prevState === 'paused')) log(ss.state === 'running' ? 'play' : 'pause', { vt: vtRef(vt), pos: r1(pos) });
  if (prevState === 'signal' && ss.state !== 'signal') publish(true);
  const predicted = ss.lastPos + (ss.lastVstate === 'Running' ? (now - ss.lastAt) / 1000 : 0);
  if (ss.lastAt && Math.abs(pos - predicted) > 1.2) log('seek', { vt: vtRef(vt), from: r1(predicted), pos: r1(pos), note: `de ${fmtTime(predicted)} para ${fmtTime(pos)}` });
  ss.lastPos = pos; ss.lastAt = now; ss.lastVstate = pgm.state;
  ss.maxPos = Math.max(ss.maxPos, pos);
  ss.duration = pgm.duration ? pgm.duration / 1000 : vt.duration;
  if (!ss.suspended) reconcile(vt, ss, pos, now);
  if (now - eng.lastBroadcast > 1000) publish();
}

/* ------------------------------------------------------- início e fim */
function startSession(vt, pgm, key, pos, now, sim) {
  const st = C.getState();
  const snapshot = {};
  for (const el of C.S.ELEMENTS) snapshot[el] = { visible: st.elements[el].visible, data: clone(st.elements[el].data) };
  const s = eng.session = {
    id: newId('ex'), vtId: vt.id, vtName: vt.name, category: vt.category, key, file: pgm.file || pgm.title, input: pgm.number, sim,
    startedAt: now, state: pgm.state === 'Running' ? 'running' : 'paused', vstate: pgm.state, lastPos: pos, lastAt: 0, lastVstate: pgm.state, maxPos: pos, duration: pgm.duration / 1000 || vt.duration,
    snapshot, owned: {}, borrowed: {}, assumed: new Set(), opOut: new Set(), done: new Set(), suppressed: new Set(), skipLogged: new Set(),
    fired: new Set(), skipped: new Set(), suspended: null,
  };
  log('start', { vt: vtRef(vt), file: s.file, input: pgm.number, pos: r1(pos), sim, note: `${vt.name} no PGM${sim ? ' (simulação)' : ''} a partir de ${fmtTime(pos)}` });
  C.asRun(SRC, 'vt', 'in', `${vt.name} (${s.file})${sim ? ' — simulação' : ''}`, 0);
  // gráficos do operador na entrada do VT
  const cmds = [];
  const take = (el) => { if (st.elements[el].visible && el !== 'stinger') { s.borrowed[el] = { data: clone(st.elements[el].data), at: now }; cmds.push({ element: el, action: 'out' }); } };
  if (vt.entry === 'hideAll') C.S.ELEMENTS.forEach(take);
  else if (vt.entry === 'hideHeadline') ['name', 'title', 'headline', 'tag'].forEach(take);
  if (cmds.length) C.run(cmds, SRC);
  publish(true);
}
/** Devolve a tela para o operador: tira os gráficos do programa, devolve o que faz sentido, desliga a manchete. */
function returnToOperator(s, reason) {
  const st = C.getState();
  const vt = getVt(s.vtId) || {};
  const ret = RET();
  const cmds = [];
  const restoring = new Set();
  for (const el of Object.keys(s.owned)) {
    const b = s.borrowed[el];
    if (b && ret.has(el)) { cmds.push({ element: el, action: 'in', data: b.data }); restoring.add(el); }
    else {
      cmds.push({ element: el, action: 'out' });
      const back = b ? b.data : s.snapshot[el] && s.snapshot[el].data;
      if (back) cmds.push({ element: el, action: 'update', data: back, delay: 900 });
    }
  }
  for (const [el, b] of Object.entries(s.borrowed)) {
    if (s.owned[el]) continue;
    if (ret.has(el)) { if (!st.elements[el].visible) { cmds.push({ element: el, action: 'in', data: b.data, delay: 250 }); restoring.add(el); } }
    else cmds.push({ element: el, action: 'update', data: b.data });
  }
  // a manchete fica desligada quando a execução volta para o operador
  if (vt.endHideHeadline !== false) {
    const hlOn = st.elements.headline.visible && !s.owned.headline;
    for (const el of ['title', 'headline']) if (st.elements[el].visible && !s.owned[el]) cmds.push({ element: el, action: 'out', delay: el === 'headline' ? 120 : 0 });
    const flagTexts = Object.values(C.S.FLAGS || {}).map((f) => String(f.text).toUpperCase());
    if (hlOn && st.elements.tag.visible && !s.owned.tag && flagTexts.includes(String(st.elements.tag.data.text || '').toUpperCase())) cmds.push({ element: 'tag', action: 'out' });
  }
  // o ticker que já rodava antes continua
  const tk = s.snapshot.ticker;
  if (tk && tk.visible && !st.elements.ticker.visible && !restoring.has('ticker') && !s.owned.ticker && !s.opOut.has('ticker')) cmds.push({ element: 'ticker', action: 'in', data: (s.borrowed.ticker || tk).data, delay: 250 });
  s.owned = {}; s.borrowed = {};
  if (cmds.length) C.run(cmds, SRC);
  return cmds.length;
}
function endSession(reason, now = Date.now(), opts = {}) {
  const s = eng.session;
  if (!s) return;
  if (!opts.silent) returnToOperator(s, reason);
  eng.session = null;
  const vt = getVt(s.vtId);
  const summary = { fired: s.fired.size, skipped: s.skipped.size, total: vt ? vt.cues.filter((c) => c.enabled).length : 0, seconds: Math.round((now - s.startedAt) / 1000), maxPos: r1(s.maxPos) };
  eng.lastEnd = { vtId: s.vtId, vtName: s.vtName, reason, at: now, ...summary };
  log('end', { vt: vtRef(vt) || { id: s.vtId, name: s.vtName }, reason, ...summary, sim: s.sim, note: `${s.vtName}: ${reason} — ${summary.fired} gráfico(s) no ar${summary.skipped ? `, ${summary.skipped} não entraram` : ''}` });
  C.asRun(SRC, 'vt', 'out', `${s.vtName} (${reason}; ${summary.fired}/${summary.total} gráficos)`, 0);
  C.broadcast('vtauto-end', eng.lastEnd);
  publish(true);
}

/* ---------------------------------------------------- reconciliação */
function cueEnd(vt, c) { return c.dur > 0 ? c.start + c.dur : (vt.duration > 0 ? vt.duration : 1e9); }
function cueCommands(c) {
  let item;
  if (c.kind === 'gc') {
    let name = c.data.name, role = c.data.role;
    if (c.gb) { try { const g = C.GB.find(c.gb); if (g) { name = g.name; role = g.role; } } catch (e) { /* usa o texto salvo */ } }
    item = { kind: 'gc', name, role, duration: 0 };
  } else item = { kind: c.kind, data: c.data };
  return C.P.takeCommands(item).filter((x) => x.element && !x.profile && !x.variation).map((x) => {
    const d = { ...x };
    if (d.element === 'name' && d.data) d.data = { ...d.data, duration: 0 };      // o programa controla a saída
    if (d.data && d.data.autoOut) d.data = { ...d.data, autoOut: 0 };
    return d;
  });
}
const elementsOfCue = (c) => [...new Set(c.kind === 'gc' ? ['name'] : C.P.elementsOf({ kind: c.kind, data: c.data }))];

function reconcile(vt, s, pos, now) {
  const st = C.getState();
  const cfg = vcfg();
  const minRem = cfg.minRemainingMs / 1000;
  const shownCues = new Set(Object.values(s.owned));
  const desired = {};       // elemento → cue
  for (const c of vt.cues) {
    if (!c.enabled) continue;
    const end = cueEnd(vt, c);
    // volta para antes do início: libera o gráfico para entrar de novo
    if (pos < c.start - 0.35) { s.done.delete(c.id); s.suppressed.delete(c.id); s.skipLogged.delete(c.id); }
    if (pos >= end) { if (shownCues.has(c.id) || s.fired.has(c.id)) s.done.add(c.id); continue; }
    if (s.done.has(c.id) || s.suppressed.has(c.id)) continue;
    const shown = shownCues.has(c.id);
    if (shown ? pos < c.start - 0.35 : pos < c.start) continue;
    if (!shown && pos - c.start > 0.5 && end - pos < minRem) continue;     // entraria só por um instante
    for (const el of elementsOfCue(c)) { const cur = desired[el]; if (!cur || c.start >= cur.start) desired[el] = c; }
  }
  // um gráfico só entra se ganhou todos os seus elementos
  const winners = new Map();
  for (const c of new Set(Object.values(desired))) { const els = elementsOfCue(c); if (els.every((el) => desired[el] === c)) winners.set(c.id, { c, els }); }
  const outs = [], ins = [];
  // saem: elementos do programa sem gráfico desejado (ou trocando)
  for (const [el, cid] of Object.entries(s.owned)) {
    const w = desired[el] && winners.has(desired[el].id) ? desired[el] : null;
    if (w && w.id === cid) continue;
    if (w) continue;                       // troca direto (o "in" do novo faz a troca)
    outs.push(el);
  }
  const cmds = [];
  const ret = RET();
  for (const el of outs) {
    const cid = s.owned[el]; delete s.owned[el];
    const b = s.borrowed[el];
    if (b && ret.has(el)) { cmds.push({ element: el, action: 'in', data: b.data }); delete s.borrowed[el]; }
    else {
      cmds.push({ element: el, action: 'out' });
      const back = b ? b.data : s.snapshot[el] && s.snapshot[el].data;
      if (back) cmds.push({ element: el, action: 'update', data: back, delay: 900 });
      delete s.borrowed[el];
    }
    if (![...Object.values(s.owned)].includes(cid)) {
      const c = vt.cues.find((x) => x.id === cid);
      if (c) log('cue-out', { vt: vtRef(vt), cue: cueRef(c), pos: r1(pos) });
    }
  }
  // entram
  for (const { c, els } of winners.values()) {
    if (els.every((el) => s.owned[el] === c.id)) continue;
    const busy = els.filter((el) => s.assumed.has(el) && st.elements[el].visible && !s.owned[el]);
    if (busy.length) {
      if (!s.skipLogged.has(c.id)) { s.skipLogged.add(c.id); s.skipped.add(c.id); log('cue-skip', { vt: vtRef(vt), cue: cueRef(c), pos: r1(pos), reason: 'operador', note: `não entrou: o operador está usando ${busy.map((e) => C.S.ELEMENT_LABELS[e] || e).join(', ')}` }); }
      continue;
    }
    const replaced = new Set();
    for (const el of els) {
      if (!s.owned[el] && st.elements[el].visible && !s.borrowed[el]) s.borrowed[el] = { data: clone(st.elements[el].data), at: now };
      if (s.owned[el] && s.owned[el] !== c.id) replaced.add(s.owned[el]);
      s.owned[el] = c.id;
    }
    for (const rid of replaced) {
      if (Object.values(s.owned).includes(rid)) continue;
      const rc = vt.cues.find((x) => x.id === rid);
      if (rc) log('cue-out', { vt: vtRef(vt), cue: cueRef(rc), pos: r1(pos), note: `substituído por ${cueLabel(c)}` });
    }
    ins.push(c);
  }
  for (const c of ins) {
    const els = new Set(elementsOfCue(c));
    for (const x of cueCommands(c)) if (els.has(x.element)) cmds.push(x);
    const late = pos - c.start;
    s.fired.add(c.id); s.skipped.delete(c.id);
    log('cue-in', { vt: vtRef(vt), cue: cueRef(c), pos: r1(pos), late: r1(Math.max(0, late)), note: late > 0.6 ? `entrou atrasado ${late.toFixed(1)} s (retomada)` : '' });
  }
  if (cmds.length) { C.run(cmds, SRC); publish(true); }
}

/* ============================================ exportação dos gráficos */
// Renderiza só os gráficos do VT (fundo transparente) quadro a quadro, com o
// motor do playout num Chrome/Edge sem janela, e grava ProRes 4444 (.mov com
// alfa) ou WebM VP9 com alfa. Opcional: um MP4 com os gráficos sobre o vídeo.
const FPS = { '23.976': ['24000/1001', 24000 / 1001], '24': ['24', 24], '25': ['25', 25], '29.97': ['30000/1001', 30000 / 1001], '30': ['30', 30], '50': ['50', 50], '59.94': ['60000/1001', 60000 / 1001], '60': ['60', 60] };
const EXPORT_FORMATS = {
  prores: { label: 'ProRes 4444 com alfa (.mov)', ext: 'mov', type: 'video/quicktime', args: ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0'] },
  webm: { label: 'WebM VP9 com alfa (.webm)', ext: 'webm', type: 'video/webm', args: ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '24', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-auto-alt-ref', '0'] },
};
function graphicsAt(vt, pos) {
  const want = {};
  for (const c of vt.cues) {
    if (!c.enabled || pos < c.start || pos >= cueEnd(vt, c)) continue;
    for (const el of elementsOfCue(c)) if (!want[el] || c.start >= want[el].start) want[el] = c;
  }
  const out = {};
  for (const c of new Set(Object.values(want))) { const els = elementsOfCue(c); if (els.every((el) => want[el] === c)) els.forEach((el) => { out[el] = c; }); }
  return out;
}
function exportGraphics(vt, params, by, who) {
  if (!C.R.toolsStatus().graphics) throw new C.ApiError(503, 'exportação indisponível: o servidor precisa do ffmpeg e do Chrome ou Edge instalados (veja o README, seção Render)');
  if (!(vt.duration > 0)) throw new C.ApiError(400, 'defina a duração do VT antes de exportar');
  const fpsKey = FPS[String(params.fps)] ? String(params.fps) : '29.97';
  const [fpsRaw, fps] = FPS[fpsKey];
  const fmt = EXPORT_FORMATS[params.format] ? params.format : 'prores';
  const from = clamp(parseTime(params.from || 0), 0, vt.duration);
  const to = clamp(params.to ? parseTime(params.to) : vt.duration, from + 0.1, vt.duration + 10);
  const frames = Math.max(1, Math.round((to - from) * fps));
  const look = C.lookFor(params.profile, params.variation);
  const withVideo = S_bool(params.withVideo) && vt.media && vt.media.path ? statMedia(vt.media.path) : null;
  if (S_bool(params.withVideo) && !(withVideo && withVideo.exists)) throw new C.ApiError(400, 'o vídeo do VT não está nas pastas de mídia do servidor — envie ou localize a mídia no editor, ou exporte só os gráficos');
  const base = (slug(vt.name) || vt.id).replace(/-/g, '_').toUpperCase();
  const tag = `${look.look.profile}${look.look.variation !== 'normal' ? '_' + look.look.variation : ''}`.toUpperCase();
  const name = `${base}_GC_${tag}_${fpsKey.replace('.', '')}.${EXPORT_FORMATS[fmt].ext}`;
  const dir = path.join(C.root, 'exports');
  const snap = clone(vt);
  const title = `${vt.name} — gráficos (${EXPORT_FORMATS[fmt].label}, ${fpsKey} fps${from > 0 || to < vt.duration ? `, ${fmtTime(from)}–${fmtTime(to)}` : ''})`;
  const job = C.R.addJob('vt-graphics', title, async (j, progress) => {
    const out = path.join(dir, j.id); fs.mkdirSync(out, { recursive: true }); j.dir = out;
    const file = path.join(out, name);
    let shown = {};
    const cmdsAt = (i) => {
      const pos = from + i / fps;
      const want = graphicsAt(snap, pos);
      const cmds = [];
      const els = new Set([...Object.keys(want), ...Object.keys(shown)]);
      const done = new Set();
      for (const el of els) {
        const c = want[el];
        const sig = c ? c.id : '';
        if ((shown[el] || '') === sig) continue;
        if (!c) cmds.push({ element: el, action: 'out' });
        else if (!done.has(c.id)) {
          done.add(c.id);
          const cut = i === 0 && pos - c.start > 0.05;        // já estava no ar no início do trecho
          const mine = new Set(elementsOfCue(c));
          for (const x of cueCommands(c)) if (mine.has(x.element)) cmds.push(cut ? { ...x, cut: true } : x);
        }
        if (sig) shown[el] = sig; else delete shown[el];
      }
      return cmds;
    };
    const setup = `(GC.sync(${JSON.stringify(look.snapshot)}), true)`;
    const gfxShare = withVideo ? 0.8 : 1;
    const r = await C.R.renderPage({
      url: `http://127.0.0.1:${C.port()}/playout.html?standalone=1&noreport=1`, width: 1920, height: 1080, fps, fpsRaw, frames, setup, cmdsAt,
      ffArgs: [...EXPORT_FORMATS[fmt].args, '-metadata', `title=${vt.name}`, '-metadata', 'comment=RC Headline — gráficos do programador', file],
      job: j, progress: (p, st) => progress(p * gfxShare, st),
    });
    const st = fs.statSync(file);
    j.outputs.push({ name, label: EXPORT_FORMATS[fmt].label, size: st.size, type: EXPORT_FORMATS[fmt].type, path: file });
    j.meta.frames = r.frames;
    if (withVideo) {
      const mp4 = name.replace(/\.[a-z]+$/, '_COM_VIDEO.mp4');
      const res = await C.R.runFfmpeg([
        ...(from > 0 ? ['-ss', String(from)] : []), '-i', withVideo.path, ...(fmt === 'webm' ? ['-c:v', 'libvpx-vp9'] : []), '-i', file,
        '-filter_complex', `[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fpsRaw}[b];[b][1:v]overlay=0:0:format=auto,format=yuv420p[v]`,
        '-map', '[v]', '-map', '0:a?', '-t', String(to - from), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', path.join(out, mp4),
      ], { duration: to - from, onProgress: (p) => progress(gfxShare + p * (1 - gfxShare), 'prévia com o vídeo do VT'), signal: j.signal });
      if (res.code !== 0) throw new Error('ffmpeg (prévia com vídeo): ' + C.R.lastError(res.err));
      j.outputs.push({ name: mp4, label: 'Prévia com o vídeo do VT (.mp4)', size: fs.statSync(path.join(out, mp4)).size, type: 'video/mp4', path: path.join(out, mp4) });
    }
    log('export', { vt: vtRef(vt), by, note: `gráficos exportados: ${name} (${r.frames} quadros${withVideo ? ', com prévia em MP4' : ''})` });
  }, { by, owner: who && who.kind === 'session' ? who.user : 'api', meta: { vt: vt.id, vtName: vt.name, fps: fpsKey, format: fmt, from, to, profile: look.look.profileName, variation: look.look.variationLabel } });
  log('export', { vt: vtRef(vt), by, note: `exportação dos gráficos na fila (${EXPORT_FORMATS[fmt].label}, ${fpsKey} fps)` });
  return job;
}
const S_bool = (v) => v === true || v === 1 || v === '1' || v === 'true';

/* --------------------------------------- comandos do operador (gancho) */
function onRun(events, source) {
  if (!C) return;
  const s = eng.session;
  if (!s || source === SRC) return;
  const st = C.getState();
  const vt = getVt(s.vtId);
  for (const ev of events) {
    const el = ev.element;
    if (!el || el === 'stinger') continue;
    const vis = st.elements[el] && st.elements[el].visible;
    const cid = s.owned[el];
    if (ev.action === 'out' || !vis) {
      if (cid) {
        delete s.owned[el]; s.suppressed.add(cid);
        const c = vt && vt.cues.find((x) => x.id === cid);
        log('operator', { vt: vtRef(vt), cue: cueRef(c), element: el, by: source, note: `o operador tirou ${C.S.ELEMENT_LABELS[el] || el} do ar (o gráfico programado não volta nesta exibição)` });
        publish(true);
      }
      s.assumed.delete(el); delete s.borrowed[el]; s.opOut.add(el);
    } else {
      if (cid) {
        delete s.owned[el]; s.suppressed.add(cid);
        const c = vt && vt.cues.find((x) => x.id === cid);
        log('operator', { vt: vtRef(vt), cue: cueRef(c), element: el, by: source, note: `o operador assumiu ${C.S.ELEMENT_LABELS[el] || el}` });
        publish(true);
      }
      if (!s.assumed.has(el)) { s.assumed.add(el); publish(true); }
      delete s.borrowed[el]; s.opOut.delete(el);
    }
  }
}
/** LIMPAR TUDO / LIMPAR CONTEÚDO: a programação fica suspensa (Retomar na Produção). */
function onClear(source, what) {
  const s = eng.session;
  if (!s) return;
  s.owned = {}; s.borrowed = {};
  s.suspended = { by: source, at: Date.now(), reason: what };
  s.state = 'suspended';
  log('suspend', { vt: vtRef(getVt(s.vtId)), by: source, reason: what, note: `suspensa por ${what}` });
  publish(true);
}
function beforeTakeover(source) { if (eng.session) endSession('exibição externa (VT comercial ou campo)', Date.now()); }
function onReset() { eng.session = null; eng.sim = null; eng.cancelled = null; eng.done = null; publish(true); }

/* ----------------------------------------------------- controle manual */
function control(op, params, by) {
  const s = eng.session;
  const now = Date.now();
  if (op === 'suspend') {
    if (!s) throw new C.ApiError(400, 'nenhum VT programado em execução');
    if (s.suspended) return;
    returnToOperator(s, 'suspensa');
    s.suspended = { by, at: now, reason: clean(params.reason) || 'pelo operador' };
    s.state = 'suspended';
    log('suspend', { vt: vtRef(getVt(s.vtId)), by, pos: r1(s.lastPos), note: `suspensa por ${by}` });
  } else if (op === 'resume') {
    if (!s) throw new C.ApiError(400, 'nenhum VT programado em execução');
    if (!s.suspended) return;
    s.suspended = null;
    // quem estava no ar agora é do operador: o programa respeita
    const st = C.getState();
    s.assumed = new Set(C.S.ELEMENTS.filter((el) => st.elements[el].visible));
    s.suppressed.clear(); s.skipLogged.clear();
    log('resume', { vt: vtRef(getVt(s.vtId)), by, pos: r1(s.lastPos), note: `retomada por ${by}` });
    evaluate(now);
  } else if (op === 'cancel') {
    if (String(params.confirm || '').toUpperCase() !== 'CANCELAR') throw new C.ApiError(400, 'para cancelar, confirme com {"confirm":"CANCELAR"}');
    if (!s) throw new C.ApiError(400, 'nenhum VT programado em execução');
    eng.cancelled = { vtId: s.vtId, key: s.key, by, at: now, vtName: s.vtName };
    log('cancel', { vt: vtRef(getVt(s.vtId)), by, pos: r1(s.lastPos), note: `cancelada por ${by} — volta só quando o VT sair e entrar de novo no PGM` });
    endSession(`cancelada por ${by}`, now);
  } else if (op === 'rearm') {
    if (!eng.cancelled && !eng.done) throw new C.ApiError(400, 'não há programação cancelada para reativar');
    const vt = getVt((eng.cancelled || eng.done).vtId);
    eng.cancelled = null; eng.done = null;
    log('rearm', { vt: vtRef(vt), by, note: `reativada por ${by}` });
    evaluate(now);
  } else if (op === 'enabled') {
    const on = C.S.toBool(params.enabled);
    if (db.settings.enabled === on) return;
    db.settings.enabled = on; save();
    log('enabled', { by, note: on ? `automação ligada por ${by}` : `automação desligada por ${by}` });
    if (!on && eng.session) endSession(`automação desligada por ${by}`, now);
    evaluate(now);
  } else throw new C.ApiError(404, 'use suspend, resume, cancel, rearm ou enabled');
  publish(true);
}

/* ------------------------------------------------------------- estado */
function sessionInfo(now) {
  const s = eng.session;
  if (!s) return null;
  const vt = getVt(s.vtId);
  const pos = s.lastPos + (s.state === 'running' ? (now - s.lastAt) / 1000 : 0);
  const onAirIds = [...new Set(Object.values(s.owned))];
  const cues = vt ? vt.cues.filter((c) => c.enabled) : [];
  const onAir = onAirIds.map((id) => cues.find((c) => c.id === id)).filter(Boolean).map((c) => ({ ...cueRef(c), end: cueEnd(vt, c), elements: elementsOfCue(c) }));
  const nxt = cues.filter((c) => c.start > pos && !s.suppressed.has(c.id) && !onAirIds.includes(c.id)).sort((a, b) => a.start - b.start)[0];
  return {
    id: s.id, vtId: s.vtId, vtName: s.vtName, category: s.category, file: s.file, input: s.input, sim: s.sim,
    state: s.state, vstate: s.vstate, pos: r1(pos), duration: s.duration ? r1(s.duration) : 0, startedAt: s.startedAt,
    suspended: s.suspended, onAir, next: nxt ? { ...cueRef(nxt), in: r1(nxt.start - pos) } : null,
    counts: { total: cues.length, fired: s.fired.size, skipped: s.skipped.size },
    assumed: [...s.assumed].filter((el) => C.getState().elements[el].visible), borrowed: Object.keys(s.borrowed),
  };
}
function status(now = Date.now()) {
  if (!C) return null;
  const r = eng.report;
  const src = currentSource(now);
  const pgm = src.pgm;
  const hit = pgm ? findVt(namesOf(pgm)) : null;
  const pvw = r && !eng.sim ? r.preview : null;
  const pvHit = pvw ? findVt(namesOf(pvw)) : null;
  const pgmOut = pgm ? { title: pgm.title, file: pgm.file, type: pgm.type, number: pgm.number, state: pgm.state, position: Math.round(rawPos(pgm, now) * 1000), duration: pgm.duration } : null;
  return {
    enabled: db.settings.enabled !== false,
    signal: { ok: !!src.fresh, sim: !!src.sim, lastAt: r ? r.at : 0, age: r ? now - r.at : null, source: r ? r.source : '', ip: r ? r.ip : '', count: eng.count, version: r ? r.version : '', interval: Math.round(eng.iv || 0) },
    pgm: pgmOut,
    match: hit ? { id: hit.vt.id, name: hit.vt.name, category: hit.vt.category, cues: hit.vt.cues.filter((c) => c.enabled).length } : null,
    preview: pvw ? { title: pvw.title, file: pvw.file, state: pvw.state, match: pvHit ? { id: pvHit.vt.id, name: pvHit.vt.name, category: pvHit.vt.category, cues: pvHit.vt.cues.filter((c) => c.enabled).length } : null } : null,
    session: sessionInfo(now),
    cancelled: eng.cancelled ? { vtId: eng.cancelled.vtId, vtName: eng.cancelled.vtName, by: eng.cancelled.by, at: eng.cancelled.at } : null,
    done: eng.done ? { vtId: eng.done.vtId } : null,
    sim: simInfo(now),
    lastEnd: eng.lastEnd,
    serverTime: now,
  };
}
function publish(force) {
  const now = Date.now();
  if (!force && now - eng.lastBroadcast < 900) return;
  eng.lastBroadcast = now;
  C.broadcast('vtauto', status(now));
}

/* ============================================================ rotas da API */
function canEditCat(who, cat) { return !(who && who.kind === 'session' && who.role === 'comercial') || cat === 'comercial'; }
function visibleTo(who) { return (vt) => canEditCat(who, vt.category); }
function pushHistory(prev, by) {
  if (!prev) return;
  const list = history[prev.id] = history[prev.id] || [];
  list.unshift({ rev: prev.rev, at: prev.updatedAt, by: prev.updatedBy, vt: prev });
  if (list.length > 20) list.length = 20;
  saveHistory();
}
function vtView(vt, cf) {
  return { ...vt, cueCount: vt.cues.length, validNow: validNow(vt), conflicts: (cf || {})[vt.id] || [], onAir: !!(eng.session && eng.session.vtId === vt.id), mediaStatus: mediaStatus(vt.media) };
}

/* ============================================ mídia dos projetos (prévia) */
// Pastas onde o servidor procura e de onde entrega os vídeos de referência:
// a pasta media/ do RC Headline (envios pelo navegador) + config.json → vtauto.mediaDirs
// (ex.: ["D:\\VTs", "\\\\servidor\\jornalismo\\VTs"]). Fora delas nada é servido.
const MEDIA_EXT = /\.(mp4|m4v|mov|webm|mkv|mxf|avi|mpg|mpeg|ts|m2ts|mts|wmv|mp3|wav|aac|m4a|ogg)$/i;
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', ogg: 'video/ogg', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ts: 'video/mp2t', mts: 'video/mp2t', m2ts: 'video/mp2t' };
const WIN = process.platform === 'win32';
const uploadDir = () => path.join(C.root, 'media');
function mediaRoots() {
  const list = [uploadDir()].concat((vcfg().mediaDirs || []).map(String).filter(Boolean));
  return [...new Set(list.map((p) => path.resolve(p)))];
}
const cmpPath = (p) => (WIN ? p.toLowerCase() : p);
function insideRoots(p) {
  if (!p) return null;
  const abs = path.resolve(String(p));
  const a = cmpPath(abs);
  for (const r of mediaRoots()) { const rr = cmpPath(r); if (a === rr || a.startsWith(rr.endsWith(path.sep) ? rr : rr + path.sep)) return abs; }
  return null;
}
function statMedia(p) {
  const abs = insideRoots(p);
  if (!abs) return { path: String(p || ''), allowed: false, exists: false };
  try { const st = fs.statSync(abs); return { path: abs, allowed: true, exists: st.isFile(), size: st.size, mtime: st.mtimeMs }; }
  catch (e) { return { path: abs, allowed: true, exists: false }; }
}
function mediaStatus(m) {
  if (!m) return 'none';
  if (!m.path) return 'local';
  const st = statMedia(m.path);
  return st.exists ? 'ok' : st.allowed ? 'missing' : 'outside';
}
let mediaCache = { at: 0, files: [] };
function scanMedia(force) {
  if (!force && Date.now() - mediaCache.at < 20000) return mediaCache.files;
  const files = [];
  const walk = (dir, depth, root) => {
    if (files.length >= 5000 || depth > 4) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1, root);
      else if (MEDIA_EXT.test(e.name)) { try { const st = fs.statSync(full); files.push({ name: e.name, path: full, dir: path.dirname(full), root, size: st.size, mtime: st.mtimeMs }); } catch (err) { /* sem acesso */ } }
    }
  };
  for (const r of mediaRoots()) walk(r, 0, r);
  mediaCache = { at: Date.now(), files };
  return files;
}
function resolveMedia(name, size) {
  const n = normName(name);
  const exact = scanMedia().filter((f) => normName(f.name) === n);
  const hits = exact.length ? exact : scanMedia().filter((f) => stripExt(normName(f.name)) === stripExt(n));
  return hits.find((f) => size && f.size === Number(size)) || (size ? null : hits[0]) || hits[0] || null;
}
function streamMedia(req, res, abs) {
  const st = fs.statSync(abs);
  const ext = path.extname(abs).slice(1).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const range = String(req.headers.range || '');
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m && (m[1] || m[2])) {
    let start = m[1] ? parseInt(m[1], 10) : st.size - parseInt(m[2], 10);
    let end = m[1] && m[2] ? parseInt(m[2], 10) : st.size - 1;
    start = Math.max(0, start); end = Math.min(st.size - 1, end);
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'private, max-age=60' });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=60' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(abs).pipe(res);
}
/** Recebe o vídeo enviado pelo navegador (corpo cru, sem passar pela memória) para a pasta media/. */
function uploadMedia(req, res, params, by, json) {
  let name = String(params.name || '').replace(/\\/g, '/').split('/').pop().replace(/[^\w .()\-À-ÿ]/g, '_').trim().slice(0, 180);
  if (!name || !MEDIA_EXT.test(name)) throw new C.ApiError(400, 'envie um arquivo de vídeo/áudio (mp4, mov, webm, mxf…)');
  const max = (Number(vcfg().maxUploadMB) || 4096) * 1024 * 1024;
  const declared = Number(req.headers['content-length'] || params.size || 0);
  if (declared > max) throw new C.ApiError(413, `arquivo maior que o limite (${vcfg().maxUploadMB || 4096} MB — config.json → vtauto.maxUploadMB)`);
  const dir = uploadDir();
  fs.mkdirSync(dir, { recursive: true });
  let dest = path.join(dir, name);
  try { const st = fs.statSync(dest); if (declared && st.size === declared) { req.resume(); return json(res, 200, { ok: true, path: dest, name, size: st.size, existed: true }); } } catch (e) { /* novo */ }
  const ext = path.extname(name), base = name.slice(0, -ext.length);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(dir, `${base} (${i})${ext}`);
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  let size = 0, failed = false;
  const fail = (code, msg) => { if (failed) return; failed = true; out.destroy(); fs.unlink(tmp, () => {}); try { json(res, code, { ok: false, error: msg }); } catch (e) { /* já respondeu */ } req.destroy(); };
  req.on('data', (c) => { size += c.length; if (size > max) fail(413, 'arquivo maior que o limite'); });
  req.on('aborted', () => fail(400, 'envio interrompido'));
  out.on('error', (e) => fail(500, 'erro ao gravar: ' + e.message));
  out.on('finish', () => {
    if (failed) return;
    fs.rename(tmp, dest, (err) => {
      if (err) return fail(500, 'erro ao gravar: ' + err.message);
      mediaCache.at = 0;
      log('media', { by, note: `mídia enviada: ${path.basename(dest)} (${Math.round(size / 1048576)} MB)` });
      json(res, 200, { ok: true, path: dest, name: path.basename(dest), size });
    });
  });
  req.pipe(out);
}
function csv(rows) {
  const cell = (v) => { const x = String(v == null ? '' : v).replace(/\r?\n/g, ' '); return /[;"]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
  return '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}

/**
 * Rotas: /api/vt*, /api/vtauto*, /api/vmix/report, /api/vtlog*.
 * Devolve true quando atendeu o pedido.
 */
function handle(ctx) {
  const { req, res, parts, params, who, source, json, gate, ip } = ctx;
  const p0 = parts[0];
  const isGet = req.method === 'GET';
  const need = (area) => gate(area);
  const by = who && who.kind === 'session' ? who.name : source;

  if (p0 === 'vmix') {
    if (parts[1] !== 'report') throw new C.ApiError(404, 'use /api/vmix/report');
    need('vmix');
    const out = ingest(params, { ip, source: params.source });
    json(res, 200, { ok: true, ...out, serverTime: Date.now() });
    return true;
  }
  if (p0 === 'vtauto') {
    const op = parts[1] || '';
    if (!op || op === 'status') { need('read'); json(res, 200, { ok: true, status: status() }); return true; }
    if (op === 'seen') { need('read'); json(res, 200, { ok: true, seen: [...eng.seen.values()].sort((a, b) => b.lastAt - a.lastAt) }); return true; }
    if (op === 'match') { need('read'); const h = findVt([params.name || params.file || ''], { all: S_toBool(params.all) }); json(res, 200, { ok: true, match: h ? { id: h.vt.id, name: h.vt.name, pattern: h.pattern, validNow: validNow(h.vt) } : null }); return true; }
    if (op === 'recent') { need('read'); json(res, 200, { ok: true, entries: recent.slice(0, clamp(num(params.limit, 80), 1, 300)) }); return true; }
    if (isGet) throw new C.ApiError(405, 'use POST');
    if (op === 'simulate') { need('command'); const out = simulate(params, by); publish(true); json(res, 200, { ok: true, ...out, status: status() }); return true; }
    need('command');
    control(op, params, by);
    json(res, 200, { ok: true, status: status() });
    return true;
  }
  if (p0 === 'vtlog') {
    need('read');
    if (!parts[1]) { json(res, 200, { ok: true, days: logDays(), labels: LOG_LABEL }); return true; }
    let list = readLog(parts[1]);
    if (params.vt) list = list.filter((e) => e.vt && e.vt.id === params.vt);
    if (params.type) { const t = String(params.type).split(','); list = list.filter((e) => t.includes(e.type)); }
    if (params.format === 'csv') {
      const rows = [['data', 'hora', 'tipo', 'vt', 'categoria', 'grafico', 'inicio', 'duracao', 'posicao', 'por', 'detalhe']];
      for (const e of list) { const lp = C.localParts(e.at); rows.push([lp.date, lp.time, LOG_LABEL[e.type] || e.type, e.vt ? e.vt.name : '', e.vt ? e.vt.category : '', e.cue ? e.cue.label : '', e.cue ? fmtTime(e.cue.start) : '', e.cue ? e.cue.dur : '', e.pos !== undefined ? fmtTime(e.pos) : '', e.by || '', e.note || e.reason || '']); }
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="programador-${parts[1]}.csv"`, 'Cache-Control': 'no-store' });
      res.end(csv(rows));
      return true;
    }
    json(res, 200, { ok: true, day: parts[1], entries: list.reverse(), labels: LOG_LABEL });
    return true;
  }
  if (p0 === 'vtmedia') {
    const op = parts[1] || 'roots';
    if (op === 'upload') { if (req.method !== 'POST') throw new C.ApiError(405, 'use POST'); need('vt'); uploadMedia(req, res, params, by, json); return true; }
    need('read');
    if (op === 'roots') { json(res, 200, { ok: true, roots: mediaRoots().map((r) => ({ path: r, exists: fs.existsSync(r), upload: r === path.resolve(uploadDir()) })), maxUploadMB: Number(vcfg().maxUploadMB) || 4096 }); return true; }
    if (op === 'list') {
      const q = normName(params.q || '');
      let files = scanMedia(S_toBool(params.refresh));
      if (q) files = files.filter((f) => normName(f.name).includes(q) || normName(f.dir).includes(q));
      json(res, 200, { ok: true, files: files.slice().sort((a, b) => b.mtime - a.mtime).slice(0, clamp(num(params.limit, 300), 1, 2000)), total: files.length, roots: mediaRoots() });
      return true;
    }
    if (op === 'check') { json(res, 200, { ok: true, ...statMedia(params.path) }); return true; }
    if (op === 'resolve') { const f = resolveMedia(params.name, params.size); json(res, 200, { ok: true, file: f }); return true; }
    if (op === 'file') {
      const st = statMedia(params.path);
      if (!st.allowed) throw new C.ApiError(403, 'caminho fora das pastas de mídia (config.json → vtauto.mediaDirs)');
      if (!st.exists) throw new C.ApiError(404, 'mídia não encontrada: ' + st.path);
      streamMedia(req, res, st.path);
      return true;
    }
    throw new C.ApiError(404, 'use /api/vtmedia/roots, list, check, resolve, file ou upload');
  }
  if (p0 !== 'vt') return false;

  /* ---------------------------------------------------------- /api/vt */
  const id = parts[1];
  const op = parts[2];
  if (isGet) {
    need('read');
    const cf = conflicts();
    if (!id) {
      json(res, 200, { ok: true, vts: db.vts.filter(visibleTo(who)).map((v) => vtView(v, cf)), categories: CATEGORIES, entryModes: ENTRY_MODES, defaultDur: DEFAULT_DUR, defaultEntry: DEFAULT_ENTRY, settings: db.settings, returnable: [...RET()] });
      return true;
    }
    if (id === 'export') {
      const body = JSON.stringify({ format: 'rc-headline-vtprograms', version: C.S.VERSION, exportedAt: new Date().toISOString(), vts: db.vts.filter(visibleTo(who)) }, null, 2);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="vtprograms.json"', 'Cache-Control': 'no-store' });
      res.end(body);
      return true;
    }
    const vt = getVt(id);
    if (!vt || !canEditCat(who, vt.category)) throw new C.ApiError(404, 'VT não encontrado');
    if (op === 'history') { json(res, 200, { ok: true, versions: (history[id] || []).map((x) => ({ rev: x.rev, at: x.at, by: x.by, cues: x.vt.cues.length, name: x.vt.name })) }); return true; }
    json(res, 200, { ok: true, vt: vtView(vt, cf) });
    return true;
  }
  need('vt');
  if (id === 'import') {
    const list = Array.isArray(params.vts) ? params.vts : [];
    let n = 0;
    const merge = params.merge !== false;
    if (!merge) { for (const v of db.vts) if (canEditCat(who, v.category)) pushHistory(v, by); db.vts = db.vts.filter((v) => !canEditCat(who, v.category)); }
    for (const raw of list) {
      try {
        const prev = getVt(slug(raw.id) || slug(raw.name));
        const vt = normVt({ ...raw, updatedAt: new Date().toISOString(), updatedBy: by }, prev, true);
        if (!canEditCat(who, vt.category) || (prev && !canEditCat(who, prev.category))) continue;
        vt.rev = (prev ? prev.rev : 0) + 1;
        if (prev) { pushHistory(prev, by); db.vts[db.vts.indexOf(prev)] = vt; } else db.vts.push(vt);
        n++;
      } catch (e) { /* ignora inválido */ }
    }
    save();
    log('import', { by, note: `${n} VT(s) importados (${merge ? 'mesclar' : 'substituir'})` });
    C.changed();
    json(res, 200, { ok: true, imported: n });
    return true;
  }
  if (!id) throw new C.ApiError(400, 'informe o id do VT: /api/vt/{id}');
  let prev = getVt(id);
  if (prev && !canEditCat(who, prev.category)) throw new C.ApiError(403, 'o perfil comercial só altera VTs da categoria Comercial');
  if (op === 'export') {
    if (!prev) throw new C.ApiError(404, 'VT não encontrado');
    const job = exportGraphics(prev, params, by, who);
    json(res, 200, { ok: true, job: C.R.jobView(job) });
    return true;
  }
  if (op === 'delete') {
    if (!prev) throw new C.ApiError(404, 'VT não encontrado');
    if (eng.session && eng.session.vtId === id) endSession('VT excluído do cadastro');
    pushHistory(prev, by);
    db.vts = db.vts.filter((v) => v.id !== id); save();
    log('delete', { vt: vtRef(prev), by, note: `${prev.name} excluído por ${by}` });
    C.changed();
    json(res, 200, { ok: true });
    return true;
  }
  if (op === 'duplicate') {
    if (!prev) throw new C.ApiError(404, 'VT não encontrado');
    const copy = clone(prev);
    copy.name = clean(params.name) || prev.name + ' (cópia)';
    copy.match = params.match || prev.match;
    copy.id = slug(copy.name) || newId('vt');
    while (getVt(copy.id)) copy.id = slug(copy.name).slice(0, 40) + '-' + crypto.randomBytes(2).toString('hex');
    const vt = normVt({ ...copy, createdAt: new Date().toISOString(), createdBy: by, updatedAt: new Date().toISOString(), updatedBy: by }, null, false);
    vt.id = copy.id; vt.rev = 1; vt.createdBy = by;
    db.vts.push(vt); save();
    log('create', { vt: vtRef(vt), by, note: `${vt.name} criado a partir de ${prev.name}` });
    C.changed();
    json(res, 200, { ok: true, vt: vtView(vt, conflicts()) });
    return true;
  }
  if (op === 'restore') {
    if (!prev) throw new C.ApiError(404, 'VT não encontrado');
    const ver = (history[id] || []).find((x) => x.rev === num(params.rev));
    if (!ver) throw new C.ApiError(404, 'versão não encontrada');
    pushHistory(prev, by);
    const vt = normVt({ ...ver.vt, updatedAt: new Date().toISOString(), updatedBy: by }, prev, true);
    vt.rev = prev.rev + 1;
    db.vts[db.vts.indexOf(prev)] = vt; save();
    log('restore', { vt: vtRef(vt), by, note: `versão ${ver.rev} restaurada por ${by}` });
    C.changed();
    json(res, 200, { ok: true, vt: vtView(vt, conflicts()) });
    return true;
  }
  if (op) throw new C.ApiError(404, 'use /api/vt/{id}, /delete, /duplicate, /restore, /history');
  // criar / gravar
  if (params.baseRev !== undefined && prev && num(params.baseRev) !== prev.rev) {
    throw new C.ApiError(409, `este VT foi alterado por ${prev.updatedBy || 'outra pessoa'} enquanto você editava (versão ${prev.rev}). Recarregue antes de gravar.`);
  }
  if (!prev && params.create === false) throw new C.ApiError(404, 'VT não encontrado');
  const input = { ...params, id };
  delete input.baseRev; delete input.create;
  const vt = normVt({ ...input, updatedAt: new Date().toISOString(), updatedBy: by, createdBy: prev ? prev.createdBy : by }, prev, true);
  if (!prev) vt.id = slug(id) || vt.id;
  if (!canEditCat(who, vt.category)) throw new C.ApiError(403, 'o perfil comercial só cadastra VTs da categoria Comercial');
  vt.rev = (prev ? prev.rev : 0) + 1;
  if (prev) { pushHistory(prev, by); db.vts[db.vts.indexOf(prev)] = vt; } else db.vts.push(vt);
  save();
  const diff = prev ? summarizeDiff(prev, vt) : `${vt.cues.length} gráfico(s)`;
  log(prev ? 'save' : 'create', { vt: vtRef(vt), by, rev: vt.rev, note: `${vt.name} ${prev ? 'alterado' : 'criado'} por ${by}${diff ? ' — ' + diff : ''}` });
  C.changed();
  if (eng.session && eng.session.vtId === vt.id) publish(true);
  json(res, 200, { ok: true, vt: vtView(vt, conflicts()) });
  return true;
}
const S_toBool = (v) => C.S.toBool(v || false);
function summarizeDiff(a, b) {
  const out = [];
  const ia = new Map(a.cues.map((c) => [c.id, c])), ib = new Map(b.cues.map((c) => [c.id, c]));
  const added = b.cues.filter((c) => !ia.has(c.id)).length, removed = a.cues.filter((c) => !ib.has(c.id)).length;
  const changed = b.cues.filter((c) => ia.has(c.id) && JSON.stringify(ia.get(c.id)) !== JSON.stringify(c)).length;
  if (added) out.push(`+${added} gráfico(s)`);
  if (removed) out.push(`−${removed}`);
  if (changed) out.push(`${changed} alterado(s)`);
  for (const k of ['name', 'match', 'category', 'duration', 'active', 'entry', 'offset', 'validFrom', 'validUntil', 'endHideHeadline', 'media']) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(k === 'media' ? 'mídia' : k);
  return out.join(', ');
}

/* ================================================================ init */
let tickT = null;
function init(ctx) {
  C = ctx;
  FILE = path.join(ctx.root, 'vtprograms.json');
  HIST_FILE = path.join(ctx.root, 'vt-history.json');
  LOG_DIR = path.join(ctx.root, 'vtlog');
  load();
  const tick = () => {
    try {
      const now = Date.now();
      if (eng.session || eng.sim || (eng.report && now - eng.report.at < vcfg().signalEndMs + 2000)) evaluate(now);
    } catch (e) { console.error('[programador]', e.stack || e.message); }
    tickT = setTimeout(tick, eng.session && eng.session.state === 'running' ? vcfg().tickMs : 200);
    if (tickT.unref) tickT.unref();
  };
  tick();
}
function all() { return db.vts; }
function replaceAll(list) {
  const vts = [];
  for (const v of list || []) { try { vts.push(normVt(v, v, true)); } catch (e) { /* ignora */ } }
  db.vts = vts; save();
}
function summary() { return { count: db.vts.length, enabled: db.settings.enabled !== false }; }

module.exports = {
  init, handle, onRun, onClear, onReset, beforeTakeover, isOwned, status, all, replaceAll, summary,
  CATEGORIES, ENTRY_MODES, SRC, FPS, EXPORT_FORMATS, graphicsAt, parseVmixXml, nameMatches, parseTime, fmtTime, findVt,
  _eng: eng,
};

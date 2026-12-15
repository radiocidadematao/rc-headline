/* ==========================================================================
   RC HEADLINE — BANCO DE GCs (guestbook.json)
   Cadastro de todas as pessoas que já foram (ou vão) ao ar, separado das
   produções: categorias automáticas pela função, favoritos, contagem de
   uso, busca rápida sem acento e aprendizado automático — todo GC que entra
   no ar, de qualquer lugar, é registrado ou atualizado aqui.

   { "guests": [ { id, name, role, category, tags: [], notes, favorite,
                   duration, uses, lastUsed, createdAt, auto } ] }
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** Categorias e palavras da função que as identificam (ordem = prioridade). */
const CATEGORIES = [
  { id: 'autoridades', label: 'Autoridades', icon: '🏛', words: ['prefeit', 'vice-prefeit', 'vereador', 'deputad', 'senador', 'governador', 'secretari', 'ministr', 'presidente da camara', 'presidente da assembleia', 'subprefeit', 'administrador regional', 'chefe de gabinete', 'ouvidor'] },
  { id: 'seguranca', label: 'Segurança', icon: '🛡', words: ['policia', 'policial', 'delegad', 'pm ', 'guarda', 'bombeir', 'defesa civil', 'militar', 'sargento', 'tenente', 'coronel', 'capitao', 'cabo ', 'soldado', 'comandante', 'perito', 'investigador', 'agente de transito', 'transito', 'samu', 'socorrista'] },
  { id: 'justica', label: 'Justiça', icon: '⚖', words: ['juiz', 'juiza', 'promotor', 'advogad', 'defensor', 'desembargador', 'oab', 'procurador', 'magistrad', 'tribunal'] },
  { id: 'saude', label: 'Saúde', icon: '✚', words: ['medic', 'enfermeir', 'hospital', 'saude', 'psicolog', 'nutricionist', 'dentist', 'fisioterapeut', 'farmaceutic', 'infectologist', 'pediatra', 'cardiologist', 'veterinari', 'ubs', 'upa'] },
  { id: 'educacao', label: 'Educação', icon: '✎', words: ['professor', 'diretor de escola', 'diretora de escola', 'diretora da escola', 'diretor da escola', 'reitor', 'educacao', 'pedagog', 'estudante', 'aluno', 'aluna', 'coordenador pedagog', 'universidade'] },
  { id: 'especialistas', label: 'Especialistas', icon: '◆', words: ['especialista', 'engenheir', 'pesquisador', 'meteorolog', 'biolog', 'arquitet', 'analista', 'consultor', 'economista', 'geolog', 'cientista', 'sociolog', 'historiador', 'urbanista', 'climatolog'] },
  { id: 'economia', label: 'Economia', icon: '¤', words: ['empresari', 'comerciante', 'lojista', 'cdl', 'associacao comercial', 'gerente', 'sindicato', 'industria', 'produtor rural', 'agricultor', 'feirante', 'microempreendedor', 'dono de', 'dona de', 'proprietari'] },
  { id: 'esporte', label: 'Esporte', icon: '⚽', words: ['tecnico', 'treinador', 'jogador', 'atleta', 'arbitro', 'esporte', 'goleiro', 'atacante', 'zagueiro', 'lutador', 'maratonista', 'clube'] },
  { id: 'cultura', label: 'Cultura', icon: '♫', words: ['artista', 'cantor', 'cantora', 'music', 'ator', 'atriz', 'escritor', 'escritora', 'cultura', 'diretor de teatro', 'produtor cultural', 'poeta', 'banda', 'dj '] },
  { id: 'religiao', label: 'Religião', icon: '✝', words: ['padre', 'pastor', 'pastora', 'bispo', 'reverendo', 'frei', 'irma ', 'paroco', 'rabino', 'pai de santo', 'mae de santo', 'igreja'] },
  { id: 'comunidade', label: 'Comunidade', icon: '⌂', words: ['morador', 'moradora', 'testemunha', 'vitima', 'familiar', 'mae de', 'pai de', 'filho de', 'filha de', 'motorista', 'pedestre', 'passageir', 'vizinh', 'lider comunitari', 'presidente do bairro', 'associacao de moradores', 'aposentad', 'populares', 'ciclista', 'consumidor'] },
  { id: 'equipe', label: 'Equipe', icon: '🎙', words: ['reporter', 'cinegrafista', 'apresentador', 'apresentadora', 'jornalista', 'produtor', 'produtora', 'editor', 'editora', 'comentarista', 'correspondente', 'ancora'] },
  { id: 'outros', label: 'Outros', icon: '•', words: [] },
];
const CAT_IDS = CATEGORIES.map((c) => c.id);

let FILE = '', C = null;
let db = { guests: [] };
let saveT = null;

const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const clean = (x, n) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, n || 200);
const keyOf = (name, role) => norm(name) + '|' + norm(role);

/** Categoria pela função (e pelo nome, para "Dr.", "Sgt." etc.). */
function categorize(role, name) {
  const t = ' ' + norm(role) + ' ';
  for (const c of CATEGORIES) if (c.words.some((w) => t.includes(w))) return c.id;
  // sem função reconhecida: pistas no nome ("Dr.", "Sgt.", "Pe."...)
  const n = norm(name);
  if (/^(sgt|ten|cel|cap|cb|sd|maj)\.?\s/.test(n)) return 'seguranca';
  if (/^(pe|pr|frei)\.?\s/.test(n)) return 'religiao';
  if (/^(dr|dra)\.?\s/.test(n)) return 'saude';
  return 'outros';
}

function sanitize(g, prev) {
  const name = clean(g.name, 200);
  const role = clean(g.role, 200);
  let category = String(g.category || '').toLowerCase();
  const auto = !category || category === 'auto';
  if (auto) category = categorize(role, name);
  if (!CAT_IDS.includes(category)) category = 'outros';
  const tags = (Array.isArray(g.tags) ? g.tags : String(g.tags || '').split(','))
    .map((x) => clean(x, 40).toLowerCase()).filter(Boolean).slice(0, 12);
  return {
    id: (prev && prev.id) || String(g.id || '').slice(0, 40) || 'gb-' + crypto.randomBytes(5).toString('hex'),
    name, role, category, autoCategory: auto,
    tags, notes: clean(g.notes, 500),
    favorite: !!(g.favorite === undefined ? prev && prev.favorite : g.favorite === true || g.favorite === 'true'),
    duration: Math.max(0, Math.min(3600, Number(g.duration !== undefined ? g.duration : prev ? prev.duration : 8) || 0)),
    uses: Math.max(0, Number(g.uses !== undefined ? g.uses : prev ? prev.uses : 0) || 0),
    lastUsed: Number(g.lastUsed !== undefined ? g.lastUsed : prev ? prev.lastUsed : 0) || 0,
    createdAt: Number((prev && prev.createdAt) || g.createdAt) || Date.now(),
    auto: g.auto !== undefined ? !!g.auto : prev ? prev.auto : false,
  };
}

function init(opts) {
  C = opts;
  FILE = path.join(opts.root, 'guestbook.json');
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.guests || [];
    db.guests = list.filter((g) => g && g.name).map((g) => sanitize(g, g));
  } catch (e) { db.guests = []; }
}
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try { const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db, null, 2)); fs.renameSync(tmp, FILE); }
    catch (e) { console.error('[banco de GCs]', e.message); }
    if (C && C.changed) C.changed();
  }, 300);
}

/** Busca: todas as palavras precisam aparecer; nome vale mais que função. */
function search(q, opts = {}) {
  const words = norm(q).split(' ').filter(Boolean);
  let list = db.guests;
  if (opts.category === 'favoritos') list = list.filter((g) => g.favorite);
  else if (opts.category === 'recentes') list = list.filter((g) => g.lastUsed).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, 40);
  else if (opts.category === 'frequentes') list = list.filter((g) => g.uses).sort((a, b) => b.uses - a.uses).slice(0, 40);
  else if (opts.category && CAT_IDS.includes(opts.category)) list = list.filter((g) => g.category === opts.category);
  const scored = [];
  for (const g of list) {
    let score = 0;
    if (words.length) {
      const n = norm(g.name), r = norm(g.role), extra = norm(g.tags.join(' ') + ' ' + g.notes + ' ' + (CATEGORIES.find((c) => c.id === g.category) || {}).label);
      let ok = true;
      for (const w of words) {
        if (n.startsWith(w) || n.includes(' ' + w)) score += 10;
        else if (n.includes(w)) score += 6;
        else if (r.split(' ').some((x) => x.startsWith(w))) score += 5;
        else if (r.includes(w)) score += 3;
        else if (extra.includes(w)) score += 2;
        else { ok = false; break; }
      }
      if (!ok) continue;
    }
    score += (g.favorite ? 4 : 0) + Math.min(6, Math.log2(1 + g.uses)) + (g.lastUsed > Date.now() - 86400000 ? 2 : 0);
    scored.push({ g, score });
  }
  const sorted = words.length || !opts.category || ['favoritos'].includes(opts.category) || CAT_IDS.includes(opts.category)
    ? scored.sort((a, b) => b.score - a.score || a.g.name.localeCompare(b.g.name, 'pt-BR'))
    : scored;
  return sorted.slice(0, Math.max(1, Math.min(500, Number(opts.limit) || 200))).map((x) => x.g);
}
function counts() {
  const out = { total: db.guests.length, favoritos: 0, recentes: 0, frequentes: 0 };
  for (const c of CAT_IDS) out[c] = 0;
  for (const g of db.guests) { out[g.category] = (out[g.category] || 0) + 1; if (g.favorite) out.favoritos++; if (g.lastUsed) out.recentes++; if (g.uses) out.frequentes++; }
  out.recentes = Math.min(40, out.recentes); out.frequentes = Math.min(40, out.frequentes);
  return out;
}
const find = (id) => db.guests.find((g) => g.id === id);
function upsert(input) {
  const prev = input.id ? find(input.id) : db.guests.find((g) => keyOf(g.name, g.role) === keyOf(input.name, input.role));
  const g = sanitize({ ...(prev || {}), ...input }, prev);
  if (!g.name) throw new C.ApiError(400, 'informe o nome');
  if (prev) Object.assign(prev, g); else db.guests.push(g);
  save();
  return prev || g;
}
function remove(id) {
  const i = db.guests.findIndex((g) => g.id === id);
  if (i < 0) throw new C.ApiError(404, 'GC inexistente no banco');
  db.guests.splice(i, 1); save();
  return true;
}
/** Registra uso (GC foi ao ar). Cria a entrada se ainda não existir. */
function learn(name, role, duration) {
  name = clean(name, 200); role = clean(role, 200);
  if (!name || (C.config.guestbook && C.config.guestbook.autoLearn === false)) return null;
  let g = db.guests.find((x) => keyOf(x.name, x.role) === keyOf(name, role));
  if (!g) { g = sanitize({ name, role, duration: duration || 8, auto: true }); db.guests.push(g); }
  g.uses = (g.uses || 0) + 1;
  g.lastUsed = Date.now();
  save();
  return g;
}
/** Importa linhas "Nome — Função" (ou "Nome | Função" / "Nome, Função"). */
function importLines(text) {
  let n = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const m = t.split(/\s+[—–-]\s+|\s*\|\s*|\t|;\s*/);
    const name = m[0], role = m.slice(1).join(' — ');
    if (!clean(name)) continue;
    upsert({ name, role }); n++;
  }
  return n;
}
function all() { return db.guests; }
function replaceAll(list) {
  db.guests = (Array.isArray(list) ? list : []).filter((g) => g && g.name).map((g) => sanitize(g, g));
  save();
}

module.exports = { CATEGORIES: CATEGORIES.map(({ id, label, icon }) => ({ id, label, icon })), init, search, counts, find, upsert, remove, learn, importLines, categorize, all, replaceAll };

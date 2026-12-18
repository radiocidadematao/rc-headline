'use strict';
/* ==========================================================================
   RC HEADLINE — Redator IA
   Transforma o relato de uma notícia em sugestões de manchete para o GC
   (título + manchete em 1 ou 2 linhas + selo), além de itens de ticker, GCs
   de entrevistados e alertas editoriais. Funciona com várias IAs:
     ChatGPT (OpenAI), Claude (Anthropic), Gemini (Google), Azure OpenAI,
     Mistral, DeepSeek, Groq, Grok (xAI), OpenRouter, Ollama (local) e
     qualquer API compatível com a da OpenAI — mais um modo de teste sem IA.
   As chaves ficam só no servidor (ai.json, nunca servido pela web nem
   incluído no projeto exportado). As páginas só recebem a chave mascarada.
   ========================================================================== */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let C = null;
const FILE = () => path.join(C.root, 'ai.json');
const LOGDIR = () => path.join(C.root, 'ailog');
const FLAGS = ['', 'urgente', 'exclusivo', 'aovivo', 'plantao'];
const TONES = {
  auto: { label: 'Automático', prompt: 'Escolha o tom pelo conteúdo: sóbrio em mortes, crimes e tragédias; urgente em fatos graves acontecendo agora; informativo nos demais.' },
  informativo: { label: 'Informativo', prompt: 'Tom informativo, claro e direto.' },
  urgente: { label: 'Urgente / plantão', prompt: 'Tom de plantão: direto, com urgência e verbos fortes, sem exagero nem alarmismo.' },
  sobrio: { label: 'Sóbrio (tragédias)', prompt: 'Tom sóbrio e respeitoso: sem adjetivos, sem detalhes chocantes, foco na informação de serviço.' },
  popular: { label: 'Popular', prompt: 'Linguagem simples e próxima do público, sem gírias e sem perder a precisão.' },
};
const REFINES = {
  curta: 'Deixe as opções mais curtas (menos caracteres por linha), sem perder a informação principal.',
  urgente: 'Deixe as opções com tom mais urgente, de plantão.',
  sobria: 'Deixe as opções mais sóbrias e respeitosas.',
  uma: 'Faça todas as opções em UMA linha (linha2 vazia).',
  duas: 'Faça todas as opções em DUAS linhas (linha1 e linha2 preenchidas).',
  outras: 'Crie opções novas, com enfoques diferentes das anteriores.',
  formal: 'Deixe as opções mais formais.',
};

/* ============================================================ fornecedores */
// kind: como falar com a API. base: endereço padrão. models: sugestões (dá para
// listar os modelos da conta pela própria API). env: variável de ambiente que
// também serve como chave.
const PROVIDERS = {
  openai: { label: 'ChatGPT (OpenAI)', short: 'ChatGPT', kind: 'openai', base: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', models: ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna'], env: 'OPENAI_API_KEY', keyUrl: 'https://platform.openai.com/api-keys', fields: ['apiKey', 'model', 'organization', 'project', 'api', 'baseUrl'] },
  anthropic: { label: 'Claude (Anthropic)', short: 'Claude', kind: 'anthropic', base: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'], env: 'ANTHROPIC_API_KEY', keyUrl: 'https://console.anthropic.com/settings/keys', fields: ['apiKey', 'model', 'baseUrl'] },
  gemini: { label: 'Gemini (Google)', short: 'Gemini', kind: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.8-flash', models: ['gemini-3.8-flash', 'gemini-4-argon', 'gemini-3.5-flash-lite', 'gemini-flash-latest'], env: 'GEMINI_API_KEY', keyUrl: 'https://aistudio.google.com/apikey', fields: ['apiKey', 'model', 'baseUrl'] },
  azure: { label: 'Azure OpenAI', short: 'Azure', kind: 'azure', base: '', model: '', models: [], env: 'AZURE_OPENAI_API_KEY', keyUrl: 'https://portal.azure.com/', fields: ['endpoint', 'deployment', 'apiKey', 'apiVersion'] },
  mistral: { label: 'Mistral', short: 'Mistral', kind: 'chat', base: 'https://api.mistral.ai/v1', model: 'mistral-large-latest', models: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest'], env: 'MISTRAL_API_KEY', keyUrl: 'https://console.mistral.ai/api-keys', jsonMode: true, fields: ['apiKey', 'model', 'baseUrl'] },
  deepseek: { label: 'DeepSeek', short: 'DeepSeek', kind: 'chat', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat', models: ['deepseek-chat'], env: 'DEEPSEEK_API_KEY', keyUrl: 'https://platform.deepseek.com/api_keys', jsonMode: true, fields: ['apiKey', 'model', 'baseUrl'] },
  groq: { label: 'Groq', short: 'Groq', kind: 'chat', base: 'https://api.groq.com/openai/v1', model: '', models: [], env: 'GROQ_API_KEY', keyUrl: 'https://console.groq.com/keys', jsonMode: true, fields: ['apiKey', 'model', 'baseUrl'] },
  xai: { label: 'Grok (xAI)', short: 'Grok', kind: 'chat', base: 'https://api.x.ai/v1', model: '', models: [], env: 'XAI_API_KEY', keyUrl: 'https://console.x.ai/', jsonMode: true, fields: ['apiKey', 'model', 'baseUrl'] },
  openrouter: { label: 'OpenRouter (várias IAs)', short: 'OpenRouter', kind: 'chat', base: 'https://openrouter.ai/api/v1', model: '', models: [], env: 'OPENROUTER_API_KEY', keyUrl: 'https://openrouter.ai/keys', jsonMode: false, fields: ['apiKey', 'model', 'baseUrl'] },
  ollama: { label: 'Ollama (no computador, sem chave)', short: 'Ollama', kind: 'chat', base: 'http://127.0.0.1:11434/v1', model: '', models: [], noKey: true, jsonMode: false, keyUrl: 'https://ollama.com/library', fields: ['model', 'baseUrl'] },
  custom: { label: 'Outra compatível com a API da OpenAI', short: 'Compatível', kind: 'chat', base: '', model: '', models: [], optionalKey: true, jsonMode: false, fields: ['baseUrl', 'apiKey', 'model', 'headers'] },
  demo: { label: 'Modo de teste (sem IA)', short: 'Teste', kind: 'demo', base: '', model: 'regras simples', models: [], noKey: true, fields: [] },
};
const FIELD_LABELS = {
  apiKey: 'Chave da API', model: 'Modelo', baseUrl: 'Endereço da API (opcional)', organization: 'Organização (opcional)', project: 'Projeto (opcional)',
  api: 'Tipo de chamada', endpoint: 'Endpoint do recurso', deployment: 'Nome da implantação (deployment)', apiVersion: 'Versão da API', headers: 'Cabeçalhos extras (um por linha: Nome: valor)',
};

/* ============================================================ configuração */
const DEFAULTS = {
  enabled: true,
  provider: 'demo',
  fallback: '',
  providers: {},
  style: {
    titleMax: 30, lineMax: 40, lines: 'auto', suggestions: 3, tone: 'auto', upper: false,
    ticker: true, gcs: true, alerts: true, guide: '', avoid: '', context: '',
  },
  limits: { perMinute: 12, perDay: 0, maxInput: 6000, timeoutMs: 35000 },
  access: { operador: true, campo: true, comercial: false },
  logText: true,
};
let cfg = null;
const clone = (o) => JSON.parse(JSON.stringify(o));
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const str = (v, max = 2000) => String(v == null ? '' : v).slice(0, max);
function load() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch (e) { /* primeira vez */ }
  cfg = normConfig(raw);
}
function normConfig(raw) {
  const c = clone(DEFAULTS);
  raw = raw || {};
  c.enabled = raw.enabled !== false;
  c.provider = PROVIDERS[raw.provider] ? raw.provider : (raw.provider ? 'demo' : DEFAULTS.provider);
  c.fallback = PROVIDERS[raw.fallback] && raw.fallback !== c.provider ? raw.fallback : '';
  for (const id of Object.keys(PROVIDERS)) {
    const p = (raw.providers || {})[id] || {};
    c.providers[id] = {};
    for (const f of PROVIDERS[id].fields) c.providers[id][f] = str(p[f], f === 'headers' ? 2000 : 600).trim();
    if (id === 'openai' && !['responses', 'chat'].includes(c.providers[id].api)) c.providers[id].api = 'responses';
    if (id === 'azure' && !c.providers[id].apiVersion) c.providers[id].apiVersion = '2024-10-21';
  }
  const s = raw.style || {};
  c.style = {
    titleMax: clamp(Math.round(num(s.titleMax, 30)), 10, 80), lineMax: clamp(Math.round(num(s.lineMax, 40)), 15, 120),
    lines: ['auto', '1', '2'].includes(String(s.lines)) ? String(s.lines) : 'auto', suggestions: clamp(Math.round(num(s.suggestions, 3)), 1, 5),
    tone: TONES[s.tone] ? s.tone : 'auto', upper: !!s.upper, ticker: s.ticker !== false, gcs: s.gcs !== false, alerts: s.alerts !== false,
    guide: str(s.guide, 4000), avoid: str(s.avoid, 1000), context: str(s.context, 300),
  };
  const l = raw.limits || {};
  c.limits = { perMinute: clamp(Math.round(num(l.perMinute, 12)), 1, 120), perDay: clamp(Math.round(num(l.perDay, 0)), 0, 100000), maxInput: clamp(Math.round(num(l.maxInput, 6000)), 200, 30000), timeoutMs: clamp(Math.round(num(l.timeoutMs, 35000)), 5000, 120000) };
  const a = raw.access || {};
  c.access = { operador: a.operador !== false, campo: a.campo !== false, comercial: !!a.comercial };
  c.logText = raw.logText !== false;
  return c;
}
function save() { const tmp = FILE() + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 }); fs.renameSync(tmp, FILE()); }
const keyOf = (id) => (cfg.providers[id] && cfg.providers[id].apiKey) || (PROVIDERS[id].env && process.env[PROVIDERS[id].env]) || (id === 'gemini' && process.env.GOOGLE_API_KEY) || '';
const mask = (k) => (k ? (k.length > 10 ? k.slice(0, 3) + '…' + k.slice(-4) : '••••') : '');
const modelOf = (id) => (id === 'azure' ? cfg.providers.azure.deployment : (cfg.providers[id] && cfg.providers[id].model) || PROVIDERS[id].model || '');
function readyOf(id) {
  const P = PROVIDERS[id]; const p = cfg.providers[id] || {};
  if (!P) return 'fornecedor desconhecido';
  if (id === 'demo') return '';
  if (id === 'azure') return !p.endpoint ? 'falta o endpoint' : !p.deployment ? 'falta o nome da implantação' : !keyOf(id) ? 'falta a chave' : '';
  if (!P.noKey && !P.optionalKey && !keyOf(id)) return 'falta a chave da API';
  if ((id === 'custom') && !p.baseUrl) return 'falta o endereço da API';
  if (!modelOf(id)) return 'falta escolher o modelo';
  return '';
}
function publicConfig() {
  const c = clone(cfg);
  for (const id of Object.keys(c.providers)) {
    const k = keyOf(id);
    c.providers[id].apiKey = '';
    c.providers[id].hasKey = !!k; c.providers[id].keyMask = mask(k);
    c.providers[id].keyFromEnv = !cfg.providers[id].apiKey && !!k;
    c.providers[id].ready = !readyOf(id); c.providers[id].problem = readyOf(id);
  }
  return c;
}
function providersInfo() {
  return Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [id, {
    id, label: p.label, short: p.short, kind: p.kind, base: p.base, model: p.model, models: p.models, keyUrl: p.keyUrl, env: p.env || '', noKey: !!p.noKey, optionalKey: !!p.optionalKey,
    fields: p.fields.map((f) => ({ key: f, label: FIELD_LABELS[f] || f, secret: f === 'apiKey' })),
  }]));
}

/* =============================================================== HTTP */
class AIError extends Error { constructor(msg, status, retry) { super(msg); this.status = status || 502; this.retry = !!retry; } }
async function http(url, { method = 'POST', headers = {}, body, timeoutMs }) {
  if (typeof fetch !== 'function') throw new AIError('o Node.js deste servidor é antigo demais para chamar a IA (use a versão 18 ou mais nova)', 500);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs || cfg.limits.timeoutMs);
  let r, text;
  try {
    r = await fetch(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    text = await r.text();
  } catch (e) {
    clearTimeout(t);
    if (e.name === 'AbortError') throw new AIError(`a IA não respondeu em ${Math.round((timeoutMs || cfg.limits.timeoutMs) / 1000)} s`, 504, false);
    const code = (e.cause && (e.cause.code || e.cause.errno)) || e.code || '';
    if (/ENOTFOUND|EAI_AGAIN/.test(code)) throw new AIError('o servidor não encontrou o endereço da IA (sem internet ou DNS bloqueado)', 502, true);
    if (/ECONNREFUSED/.test(code)) throw new AIError('a conexão com a IA foi recusada (' + new URL(url).host + ')', 502, true);
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) throw new AIError('certificado HTTPS inválido no caminho até a IA (proxy da rede?)', 502);
    throw new AIError('falha de rede ao chamar a IA: ' + (code || e.message), 502, true);
  }
  clearTimeout(t);
  let j = null; try { j = JSON.parse(text); } catch (e) { /* não é JSON */ }
  if (!r.ok) {
    const m = (j && ((j.error && (j.error.message || j.error.msg || (typeof j.error === 'string' && j.error))) || j.message || j.detail)) || text.slice(0, 200) || r.statusText;
    const msg = r.status === 401 || r.status === 403 ? 'chave da API inválida ou sem permissão' : r.status === 404 ? 'modelo ou endereço não encontrado' : r.status === 429 ? 'limite de uso ou cota do fornecedor atingido' : r.status >= 500 ? 'o fornecedor da IA está com instabilidade' : 'pedido recusado pela IA';
    const err = new AIError(`${msg} (HTTP ${r.status}${m ? ': ' + String(m).slice(0, 220) : ''})`, r.status === 401 || r.status === 403 ? 502 : r.status === 429 ? 429 : 502, r.status === 429 || r.status >= 500);
    err.http = r.status; err.detail = String(m || '');
    throw err;
  }
  if (!j) throw new AIError('a IA respondeu algo que não é JSON', 502);
  return j;
}
const trimSlash = (u) => String(u || '').replace(/\/+$/, '');
function extraHeaders(txt) {
  const out = {};
  for (const line of String(txt || '').split(/\r?\n/)) { const m = /^\s*([\w-]+)\s*:\s*(.+)$/.exec(line); if (m) out[m[1]] = m[2].trim(); }
  return out;
}

/* ============================================================ adaptadores */
// Cada adaptador recebe { system, user } e devolve { text, usage, model }.
const ADAPTERS = {
  async openai(id, p, msg, opts) {
    const base = trimSlash(p.baseUrl || PROVIDERS[id].base);
    const headers = { Authorization: 'Bearer ' + keyOf(id) };
    if (p.organization) headers['OpenAI-Organization'] = p.organization;
    if (p.project) headers['OpenAI-Project'] = p.project;
    if (p.api === 'chat') return chatCall(base, headers, modelOf(id), msg, opts, { jsonMode: true, maxField: 'max_completion_tokens', noTemp: true });
    const j = await http(base + '/responses', { headers, timeoutMs: opts.timeoutMs, body: { model: modelOf(id), instructions: msg.system, input: msg.user, text: { format: { type: 'json_object' } }, max_output_tokens: 4000, store: false } });
    let text = j.output_text || '';
    if (!text && Array.isArray(j.output)) text = j.output.flatMap((o) => (o.content || []).filter((c) => c.type === 'output_text' || c.type === 'text').map((c) => c.text)).join('');
    if (!text && j.status === 'incomplete') throw new AIError('a resposta da IA veio incompleta (' + ((j.incomplete_details && j.incomplete_details.reason) || 'limite') + ')', 502, true);
    return { text, model: j.model || modelOf(id), usage: j.usage ? { input: j.usage.input_tokens, output: j.usage.output_tokens } : null };
  },
  async anthropic(id, p, msg, opts) {
    const base = trimSlash(p.baseUrl || PROVIDERS[id].base);
    const j = await http(base + '/messages', {
      headers: { 'x-api-key': keyOf(id), 'anthropic-version': '2023-06-01' }, timeoutMs: opts.timeoutMs,
      body: { model: modelOf(id), max_tokens: 2000, system: msg.system, messages: [{ role: 'user', content: msg.user }] },
    });
    const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    return { text, model: j.model || modelOf(id), usage: j.usage ? { input: j.usage.input_tokens, output: j.usage.output_tokens } : null };
  },
  async gemini(id, p, msg, opts) {
    const base = trimSlash(p.baseUrl || PROVIDERS[id].base);
    const model = modelOf(id).replace(/^models\//, '');
    const j = await http(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
      headers: { 'x-goog-api-key': keyOf(id) }, timeoutMs: opts.timeoutMs,
      body: { systemInstruction: { parts: [{ text: msg.system }] }, contents: [{ role: 'user', parts: [{ text: msg.user }] }], generationConfig: { responseMimeType: 'application/json' } },
    });
    if (j.promptFeedback && j.promptFeedback.blockReason) throw new AIError('o Gemini bloqueou o texto (' + j.promptFeedback.blockReason + ')', 422);
    const cand = (j.candidates || [])[0] || {};
    const text = ((cand.content && cand.content.parts) || []).filter((x) => !x.thought && x.text).map((x) => x.text).join('');
    if (!text && cand.finishReason) throw new AIError('o Gemini não devolveu texto (' + cand.finishReason + ')', 502, cand.finishReason !== 'SAFETY');
    return { text, model: j.modelVersion || model, usage: j.usageMetadata ? { input: j.usageMetadata.promptTokenCount, output: j.usageMetadata.candidatesTokenCount } : null };
  },
  async azure(id, p, msg, opts) {
    const url = `${trimSlash(p.endpoint)}/openai/deployments/${encodeURIComponent(p.deployment)}/chat/completions?api-version=${encodeURIComponent(p.apiVersion || '2024-10-21')}`;
    return chatCall(null, { 'api-key': keyOf(id) }, null, msg, opts, { url, jsonMode: true, maxField: 'max_completion_tokens', noTemp: true });
  },
  async chat(id, p, msg, opts) {
    const base = trimSlash(p.baseUrl || PROVIDERS[id].base);
    const headers = { ...extraHeaders(p.headers) };
    const k = keyOf(id); if (k) headers.Authorization = 'Bearer ' + k;
    if (id === 'openrouter') { headers['HTTP-Referer'] = headers['HTTP-Referer'] || 'https://rc-headline.local'; headers['X-Title'] = headers['X-Title'] || 'RC Headline'; }
    return chatCall(base, headers, modelOf(id), msg, opts, { jsonMode: !!PROVIDERS[id].jsonMode });
  },
  async demo(id, p, msg, opts) { return { text: JSON.stringify(demoWriter(opts.input, opts.style, opts.count, opts.refine)), model: 'regras simples', usage: null }; },
};
async function chatCall(base, headers, model, msg, opts, o) {
  const url = o.url || base + '/chat/completions';
  const body = { messages: [{ role: 'system', content: msg.system }, { role: 'user', content: msg.user }] };
  if (model) body.model = model;
  body[o.maxField || 'max_tokens'] = 2500;
  if (!o.noTemp) body.temperature = 0.6;
  if (o.jsonMode) body.response_format = { type: 'json_object' };
  let j;
  try { j = await http(url, { headers, body, timeoutMs: opts.timeoutMs }); }
  catch (e) {
    // alguns modelos não aceitam o modo JSON, a temperatura ou o nome do limite: tenta de novo sem eles
    if (e.http === 400 && /response_format|json|temperature|max_tokens|max_completion_tokens|unsupported|not supported/i.test(e.detail || '')) {
      delete body.response_format; delete body.temperature;
      if (/max_tokens|max_completion_tokens/i.test(e.detail)) { const v = body.max_tokens || body.max_completion_tokens; delete body.max_tokens; delete body.max_completion_tokens; body[o.maxField === 'max_completion_tokens' ? 'max_tokens' : 'max_completion_tokens'] = v; }
      j = await http(url, { headers, body, timeoutMs: opts.timeoutMs });
    } else throw e;
  }
  const ch = (j.choices || [])[0] || {};
  let text = ch.message ? ch.message.content : ch.text;
  if (Array.isArray(text)) text = text.map((x) => x.text || '').join('');
  return { text: text || '', model: j.model || model, usage: j.usage ? { input: j.usage.prompt_tokens, output: j.usage.completion_tokens } : null };
}

/* ============================================================== prompt */
function buildPrompt({ text, style, count, tone, lines, refine, previous, variation, extra }) {
  const L = style.lineMax, T = style.titleMax;
  const lineRule = lines === '1' ? 'Todas as opções em UMA linha: "linha2" sempre vazio.'
    : lines === '2' ? 'Todas as opções em DUAS linhas: "linha1" e "linha2" preenchidos.'
    : 'Use uma linha quando a informação couber forte numa só; use duas quando precisar de complemento.';
  const sys = [
    'Você é editor(a) de texto de telejornal no Brasil e escreve o GC (gerador de caracteres) que aparece na tela.',
    `A partir do relato da notícia, crie ${count} opções de manchete para a TV, em português do Brasil.`,
    '',
    'Cada opção tem:',
    `- "titulo": barra curta acima da manchete, com no máximo ${T} caracteres: o assunto ou o local (ex.: "Chuva em Itu", "Trânsito na Castello").`,
    `- "linha1": a informação principal, com no máximo ${L} caracteres.`,
    `- "linha2": complemento (consequência, número, desdobramento), no máximo ${L} caracteres, ou "" quando não precisar. ${lineRule}`,
    '- "selo": "" ou um destes: "urgente" (fato grave acontecendo agora), "plantao", "aovivo" (há transmissão ao vivo), "exclusivo" (só se o relato disser que é exclusivo). Na dúvida, "".',
    '- "nota": até 12 palavras explicando o enfoque.',
    '',
    'Regras de redação:',
    '- Use só fatos que estão no relato. Nunca invente números, nomes, locais, causas, horários ou declarações.',
    '- Verbo no presente, voz ativa, ordem direta. Sem ponto final. Sem aspas, a não ser em citação literal curta.',
    '- Clareza e objetividade: sem opinião, sem adjetivos de valor, sem sensacionalismo, sem clichês.',
    '- Números em algarismos (3 feridos, R$ 2 milhões, 40 mm de chuva). Siglas conhecidas sem pontos.',
    '- Mortes, crimes e tragédias: tom sóbrio; não identifique vítimas menores de idade; trate como "suspeito" quem não foi condenado.',
    '- Respeite os limites de caracteres de cada campo; prefira palavras curtas a abreviações.',
    style.upper ? '- Escreva título e manchete em LETRAS MAIÚSCULAS.' : '- Use maiúscula só no início e em nomes próprios e siglas.',
    '- As opções devem ter enfoques diferentes entre si.',
    `- ${TONES[tone] ? TONES[tone].prompt : TONES.auto.prompt}`,
    style.context ? `- Contexto da emissora: ${style.context}` : '',
    style.guide ? `- Manual de redação da emissora (siga sempre):\n${style.guide}` : '',
    style.avoid ? `- Nunca use estas palavras ou expressões: ${style.avoid}` : '',
    '',
    'Inclua também:',
    style.ticker ? '- "ticker": até 3 frases curtas (no máximo 70 caracteres cada) para a faixa de notícias.' : '- "ticker": [].',
    style.gcs ? '- "gcs": pessoas citadas com nome e função/cargo, exatamente como no relato, para o GC de entrevistado. Só quem tem nome no relato.' : '- "gcs": [].',
    style.alerts ? '- "alertas": até 3 avisos curtos ao editor: informação que falta ou que deve ser confirmada, dado sensível, risco jurídico. Lista vazia se não houver.' : '- "alertas": [].',
    '',
    'Responda SOMENTE com um objeto JSON válido, sem texto antes ou depois, sem markdown, neste formato:',
    '{"sugestoes":[{"titulo":"","linha1":"","linha2":"","selo":"","nota":""}],"ticker":[""],"gcs":[{"nome":"","funcao":""}],"alertas":[""]}',
  ].filter((x) => x !== '').join('\n');
  const parts = ['Relato da notícia:', '<<<', text, '>>>'];
  if (variation && variation !== 'normal') parts.push(`(O programa está na variação ${variation === 'critico' ? 'CRÍTICO — notícia trágica, tom sóbrio' : 'URGENTE — plantão'}.)`);
  if (extra) parts.push('Observação de quem pediu: ' + extra);
  if (refine) {
    if (previous && previous.length) parts.push('Opções anteriores:\n' + previous.slice(0, 5).map((s, i) => `${i + 1}. ${s.title} / ${s.line1}${s.line2 ? ' | ' + s.line2 : ''}`).join('\n'));
    parts.push('Ajuste pedido: ' + refine);
  }
  return { system: sys, user: parts.join('\n') };
}

/* ======================================================= normalização */
function parseJson(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(t); } catch (e) { /* tenta achar o objeto */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* segue */ } }
  const a2 = t.indexOf('['), b2 = t.lastIndexOf(']');
  if (a2 >= 0 && b2 > a2) { try { return { sugestoes: JSON.parse(t.slice(a2, b2 + 1)) }; } catch (e) { /* segue */ } }
  return null;
}
function cleanText(s, upper) {
  let x = String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  x = x.replace(/^[-–—•*\d.)\s]+(?=\S)/, (m) => (/^\d+[.)]\s/.test(m) ? '' : m.replace(/^[-–—•*]\s*/, '')));
  x = x.replace(/^["“”']+|["“”']+$/g, '').replace(/[.;:,]+$/, '').trim();
  if (upper) x = x.toLocaleUpperCase('pt-BR');
  return x;
}
function normalize(raw, style, count) {
  if (!raw || typeof raw !== 'object') throw new AIError('a IA respondeu fora do formato esperado — tente de novo', 502, true);
  const list = raw.sugestoes || raw.suggestions || raw.opcoes || raw.options || raw.manchetes || [];
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (!s || typeof s !== 'object') continue;
    let l1 = cleanText(s.linha1 || s.line1 || s.manchete || s.headline || '', style.upper);
    let l2 = cleanText(s.linha2 || s.line2 || '', style.upper);
    if (!l2 && l1.includes('|')) { const [a, ...b] = l1.split('|'); l1 = cleanText(a, style.upper); l2 = cleanText(b.join(' '), style.upper); }
    if (style.lines === '1' && l2) { l1 = cleanText(l1 + ' ' + l2, style.upper); l2 = ''; }
    if (!l1) continue;
    const title = cleanText(s.titulo || s.title || '', style.upper);
    const flag = FLAGS.includes(String(s.selo || s.flag || '').toLowerCase().replace(/[^a-z]/g, '')) ? String(s.selo || s.flag || '').toLowerCase().replace(/[^a-z]/g, '') : '';
    out.push({
      title, line1: l1, line2: l2, headline: l2 ? `${l1} | ${l2}` : l1, flag, note: cleanText(s.nota || s.note || '').slice(0, 160),
      over: { title: title.length > style.titleMax, line1: l1.length > style.lineMax, line2: l2.length > style.lineMax },
    });
    if (out.length >= count) break;
  }
  if (!out.length) throw new AIError('a IA não devolveu nenhuma manchete — tente de novo ou detalhe mais o relato', 502, true);
  const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  return {
    suggestions: out,
    ticker: style.ticker ? arr(raw.ticker).map((x) => cleanText(x)).filter(Boolean).slice(0, 5) : [],
    gcs: style.gcs ? arr(raw.gcs || raw.entrevistados).map((g) => ({ name: cleanText(g && (g.nome || g.name)), role: cleanText(g && (g.funcao || g.role || g.cargo)) })).filter((g) => g.name).slice(0, 8) : [],
    alerts: style.alerts ? arr(raw.alertas || raw.alerts).map((x) => cleanText(x)).filter(Boolean).slice(0, 4) : [],
  };
}

/* ============================================ modo de teste (sem IA) */
function demoWriter(text, style, count, refine) {
  const T = style.titleMax, L = style.lineMax;
  const sentences = String(text).replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 8);
  const cut = (s, max) => { s = s.replace(/[.!?;:,]+$/, ''); if (s.length <= max) return s; const w = s.slice(0, max + 1).split(' '); w.pop(); return w.join(' ').replace(/[,;:]$/, ''); };
  const strip = (s) => s.replace(/^(nesta|neste|na|no|hoje|ontem|segundo|de acordo com)[^,]{0,40},\s*/i, '');
  const PLACE = '((?:[A-ZÁÉÍÓÚÂÊÔÃÕÇ][\\wÀ-ú-]+)(?:\\s+(?:de|do|da)?\\s*[A-ZÁÉÍÓÚÂÊÔÃÕÇ][\\wÀ-ú-]+)*)';
  const loc = (String(text).match(new RegExp('\\b(?:em|no|na)\\s+' + PLACE)) || String(text).match(new RegExp('\\b(?:cidade|centro|bairro|região|regiao|município|municipio|zona \\w+|distrito)\\s+(?:d[eoa]s?\\s+)?' + PLACE)) || [])[1] || '';
  const words = String(text).replace(/[^\wÀ-ú\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 3);
  const short = refine === 'curta' ? 0.75 : 1;
  const one = refine === 'uma';
  const two = refine === 'duas';
  const out = [];
  for (let i = 0; i < Math.max(1, count); i++) {
    const s = strip(sentences[i % Math.max(1, sentences.length)] || String(text));
    const max = Math.round(L * short);
    let l1 = cut(s, max);
    let rest = s.slice(l1.length).replace(/^[\s,;:-]+/, '');
    let l2 = (one || (style.lines === '1')) ? '' : cut(rest || strip(sentences[(i + 1) % Math.max(1, sentences.length)] || ''), max);
    if ((two || style.lines === '2') && !l2) l2 = cut(strip(sentences[(i + 1) % Math.max(1, sentences.length)] || ''), max);
    if (l2 === l1) l2 = '';
    const title = cut(loc ? (i === 1 ? 'Ao vivo · ' + loc : loc) : words.slice(i, i + 3).join(' '), T);
    out.push({ titulo: title.charAt(0).toUpperCase() + title.slice(1), linha1: l1.charAt(0).toUpperCase() + l1.slice(1), linha2: l2 ? l2.charAt(0).toUpperCase() + l2.slice(1) : '', selo: /urgente|agora|ao vivo/i.test(text) && i === 0 ? 'urgente' : '', nota: 'modo de teste: trecho do relato' });
  }
  const gcs = [];
  const re = /\b(?:o|a)?\s*(prefeit[oa]|vice-prefeit[oa]|vereador(?:a)?|delegad[oa]|secretári[oa](?: de [a-zà-ú]+)?|governador(?:a)?|deputad[oa](?: estadual| federal)?|presidente(?: d[aoe] [A-ZÀ-Ú][\wÀ-ú]+)?|comandante|médic[oa]|diretor(?:a)?|coordenador(?:a)?|promotor(?:a)?|juiz(?:a)?|tenente|capitão|sargento|cabo|bombeiro)\s+([A-ZÁÉÍÓÚÂÊÔÃÕÇ][\wÀ-ú]+(?:\s+(?:d[aoe]s?\s+)?[A-ZÁÉÍÓÚÂÊÔÃÕÇ][\wÀ-ú]+){1,3})/g;
  let m; while ((m = re.exec(text)) && gcs.length < 4) gcs.push({ nome: m[2], funcao: m[1].charAt(0).toUpperCase() + m[1].slice(1) });
  return {
    sugestoes: out,
    ticker: sentences.slice(0, 2).map((s) => cut(strip(s), 70)),
    gcs,
    alertas: ['Modo de teste: o texto foi montado com regras simples, sem IA. Configure uma IA na página /ia.'],
  };
}

/* ======================================================= histórico */
const recent = [];             // últimos pedidos (memória), mais novo primeiro
const byId = new Map();
function logLine(e) {
  try { fs.mkdirSync(LOGDIR(), { recursive: true }); fs.appendFileSync(path.join(LOGDIR(), new Date().toLocaleDateString('en-CA') + '.jsonl'), JSON.stringify(e) + '\n'); } catch (err) { console.error('[IA] registro:', err.message); }
}
function loadRecent() {
  try {
    const days = fs.readdirSync(LOGDIR()).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-3);
    for (const d of days) {
      for (const line of fs.readFileSync(path.join(LOGDIR(), d), 'utf8').split('\n')) {
        if (!line) continue;
        let e; try { e = JSON.parse(line); } catch (err) { continue; }
        if (e.type === 'generate') { recent.unshift(e); byId.set(e.id, e); }
        else if (e.type === 'feedback' && byId.has(e.id)) applyFeedback(byId.get(e.id), e);
      }
    }
    recent.splice(400);
  } catch (e) { /* sem histórico */ }
}
function applyFeedback(entry, f) {
  entry.feedback = entry.feedback || [];
  entry.feedback.push({ at: f.at, action: f.action, index: f.index, by: f.by });
  if (['approved', 'created', 'updated', 'copied', 'used'].includes(f.action)) entry.status = 'aprovada';
  else if (f.action === 'rejected' && entry.status !== 'aprovada') entry.status = 'rejeitada';
}
function historyView(e, full) {
  return { id: e.id, at: e.at, by: e.by, user: e.user, source: e.source, provider: e.provider, providerLabel: (PROVIDERS[e.provider] || {}).short || e.provider, model: e.model, ms: e.ms, tokens: e.tokens, ok: e.ok !== false, error: e.error, text: full ? e.text : String(e.text || '').slice(0, 160), suggestions: e.out ? e.out.suggestions : [], result: full ? e.out : undefined, status: e.status || '', feedback: e.feedback || [], fallback: !!e.fallback, refine: e.refine || '' };
}

/* ======================================================= limites */
const hits = new Map();        // usuário → [instantes]
function rateCheck(user) {
  const now = Date.now();
  const list = (hits.get(user) || []).filter((t) => now - t < 86400000);
  const lastMin = list.filter((t) => now - t < 60000).length;
  if (lastMin >= cfg.limits.perMinute) throw new AIError(`muitos pedidos seguidos — aguarde alguns segundos (limite: ${cfg.limits.perMinute} por minuto)`, 429);
  if (cfg.limits.perDay && list.length >= cfg.limits.perDay) throw new AIError(`limite diário de ${cfg.limits.perDay} pedidos atingido`, 429);
  list.push(now); hits.set(user, list);
}

/* ======================================================= geração */
async function callProvider(id, msg, opts) {
  const problem = readyOf(id);
  if (problem) throw new AIError(`IA "${PROVIDERS[id].short}" não configurada: ${problem}`, 503);
  const P = PROVIDERS[id];
  const fn = ADAPTERS[P.kind];
  const t0 = Date.now();
  let res, lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { res = await fn(id, cfg.providers[id] || {}, msg, opts); break; }
    catch (e) { lastErr = e; if (!(e instanceof AIError) || !e.retry || attempt) throw e; await new Promise((r) => setTimeout(r, e.status === 429 ? 2000 : 800)); }
  }
  if (!res) throw lastErr;
  return { ...res, ms: Date.now() - t0 };
}
/**
 * Gera sugestões. params: { text, count, tone, lines, refine, previous, extra, variation, source }.
 * Devolve { id, provider, model, ms, suggestions, ticker, gcs, alerts }.
 */
async function generate(params, who, by) {
  if (!cfg.enabled) throw new AIError('o Redator IA está desligado (página /ia)', 503);
  const text = String(params.text || '').replace(/\r/g, '').trim();
  if (text.length < 12) throw new AIError('escreva um pouco mais sobre a notícia (pelo menos uma frase)', 400);
  if (text.length > cfg.limits.maxInput) throw new AIError(`texto longo demais (${text.length} caracteres; limite ${cfg.limits.maxInput})`, 400);
  const user = userOf(who);
  rateCheck(user);
  const style = { ...cfg.style };
  const lines = ['auto', '1', '2'].includes(String(params.lines)) ? String(params.lines) : style.lines;
  style.lines = lines;
  const count = clamp(Math.round(num(params.count, style.suggestions)), 1, 5);
  const tone = TONES[params.tone] ? params.tone : style.tone;
  const refine = REFINES[params.refine] || (params.refine ? str(params.refine, 300) : '');
  const previous = Array.isArray(params.previous) ? params.previous.slice(0, 5).map((s) => ({ title: str(s.title, 120), line1: str(s.line1, 200), line2: str(s.line2, 200) })) : [];
  const msg = buildPrompt({ text, style, count, tone, lines, refine, previous, variation: params.variation, extra: str(params.extra, 300) });
  const opts = { timeoutMs: cfg.limits.timeoutMs, input: text, style, count, refine: params.refine };
  const id = 'ai-' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const entry = { type: 'generate', id, at: Date.now(), by, user, source: str(params.source, 30) || 'api', provider: cfg.provider, text: cfg.logText ? text.slice(0, 4000) : `(${text.length} caracteres — texto não guardado)`, refine: params.refine || '' };
  let res, used = cfg.provider, fallback = false;
  try {
    try { res = await callProvider(cfg.provider, msg, opts); }
    catch (e) {
      if (!cfg.fallback || cfg.fallback === cfg.provider || e.status === 400) throw e;
      res = await callProvider(cfg.fallback, msg, opts); used = cfg.fallback; fallback = e.message;
    }
    const out = normalize(parseJson(res.text), style, count);
    Object.assign(entry, { provider: used, model: res.model, ms: res.ms, tokens: res.usage, out, ok: true, fallback });
    recent.unshift(entry); recent.splice(400); byId.set(id, entry);
    logLine(entry);
    C.broadcast('ai', { id, action: 'generated', by, source: entry.source });
    return { id, provider: used, providerLabel: PROVIDERS[used].short, model: res.model, ms: res.ms, tokens: res.usage, fallback, demo: used === 'demo', ...out };
  } catch (e) {
    Object.assign(entry, { ok: false, error: e.message, model: modelOf(used), provider: used });
    recent.unshift(entry); recent.splice(400); byId.set(id, entry);
    logLine(entry);
    throw e;
  }
}

/* ======================================================= rotas */
function canUse(who) {
  if (!who || who.kind === 'token') return true;
  if (who.role === 'admin') return true;
  return !!cfg.access[who.role];
}
const userOf = (who) => (who && who.kind === 'session' ? who.user : who && who.kind === 'token' ? 'api' : 'anon');
const isAdmin = (who) => !who || who.kind === 'token' || who.role === 'admin';
function statusFor(who) {
  const id = cfg.provider;
  return {
    enabled: cfg.enabled, allowed: canUse(who), admin: isAdmin(who), provider: id, providerLabel: PROVIDERS[id].short, providerName: PROVIDERS[id].label, model: modelOf(id),
    ready: !readyOf(id), problem: readyOf(id), demo: id === 'demo', fallback: cfg.fallback ? PROVIDERS[cfg.fallback].short : '',
    style: { titleMax: cfg.style.titleMax, lineMax: cfg.style.lineMax, lines: cfg.style.lines, suggestions: cfg.style.suggestions, tone: cfg.style.tone, upper: cfg.style.upper, ticker: cfg.style.ticker, gcs: cfg.style.gcs, alerts: cfg.style.alerts },
    tones: Object.fromEntries(Object.entries(TONES).map(([k, v]) => [k, v.label])), refines: Object.keys(REFINES), maxInput: cfg.limits.maxInput,
  };
}
function stats() {
  const today = new Date().toLocaleDateString('en-CA');
  const list = recent.filter((e) => new Date(e.at).toLocaleDateString('en-CA') === today);
  const ok = list.filter((e) => e.ok !== false);
  return { today: list.length, errors: list.length - ok.length, approved: list.filter((e) => e.status === 'aprovada').length, rejected: list.filter((e) => e.status === 'rejeitada').length,
    avgMs: ok.length ? Math.round(ok.reduce((a, e) => a + (e.ms || 0), 0) / ok.length) : 0, tokens: ok.reduce((a, e) => a + ((e.tokens && (e.tokens.input || 0) + (e.tokens.output || 0)) || 0), 0) };
}
function pickSuggestion(params) {
  const e = params.id ? byId.get(params.id) : null;
  const base = e && e.out && e.out.suggestions[clamp(num(params.index, 0), 0, 4)];
  const ed = params.edited || {};
  const title = str(ed.title !== undefined ? ed.title : base && base.title, 300).trim();
  let headline = str(ed.headline !== undefined ? ed.headline : base && base.headline, 600).trim();
  if (ed.line1 !== undefined) headline = [ed.line1, ed.line2].map((x) => str(x, 300).trim()).filter(Boolean).join(' | ');
  const flag = FLAGS.includes(ed.flag !== undefined ? ed.flag : base && base.flag) ? (ed.flag !== undefined ? ed.flag : base.flag) : '';
  if (!headline) throw new C.ApiError(400, 'informe a sugestão (id + index) ou o texto editado');
  return { entry: e, title, headline, flag };
}

async function handle(ctx) {
  const { req, res, parts, params, who, json, gate, source } = ctx;
  const op = parts[1] || 'status';
  gate('ai');
  const by = source;
  const need = (ok, msg) => { if (!ok) throw new C.ApiError(403, msg); };
  try {
    if (op === 'status') { json(res, 200, { ok: true, ...statusFor(who) }); return true; }
    if (op === 'providers') { json(res, 200, { ok: true, providers: providersInfo(), tones: Object.fromEntries(Object.entries(TONES).map(([k, v]) => [k, v.label])) }); return true; }
    if (op === 'headline' || op === 'generate') {
      if (req.method !== 'POST') throw new C.ApiError(405, 'use POST');
      need(canUse(who), 'seu perfil não tem acesso ao Redator IA (página /ia → Acesso)');
      const r = await generate(params, who, by);
      // atalho para automações (RC Controle): já cria a manchete numa produção
      if (params.create && params.create.production) {
        const s = r.suggestions[clamp(num(params.create.index, 0), 0, r.suggestions.length - 1)];
        const item = C.addProductionItem(params.create.production, 'items', { kind: 'manchete', label: params.create.label || 'IA', data: { title: s.title, headline: s.headline, flag: params.create.flag === false ? '' : s.flag } }, params.create.position);
        feedback({ id: r.id, index: 0, action: 'created' }, who, by);
        r.created = item;
      }
      json(res, 200, { ok: true, ...r });
      return true;
    }
    if (op === 'feedback') {
      if (req.method !== 'POST') throw new C.ApiError(405, 'use POST');
      feedback(params, who, by);
      json(res, 200, { ok: true });
      return true;
    }
    if (op === 'apply') {
      if (req.method !== 'POST') throw new C.ApiError(405, 'use POST');
      need(canUse(who), 'seu perfil não tem acesso ao Redator IA');
      const s = pickSuggestion(params);
      const prod = String(params.production || '');
      let item;
      if (params.mode === 'update') {
        item = C.updateProductionItem(prod, String(params.itemId || ''), { title: s.title, headline: s.headline, flag: params.keepFlag ? undefined : s.flag });
      } else {
        item = C.addProductionItem(prod, 'items', { kind: 'manchete', label: str(params.label, 80), data: { title: s.title, headline: s.headline, flag: s.flag } }, params.position);
      }
      if (s.entry) feedback({ id: s.entry.id, index: params.index, action: params.mode === 'update' ? 'updated' : 'created' }, who, by);
      json(res, 200, { ok: true, item });
      return true;
    }
    if (op === 'history') {
      const all = isAdmin(who) && params.all !== '0';
      const me = userOf(who);
      const id = parts[2];
      if (id) { const e = byId.get(id); if (!e || (!all && e.user !== me)) throw new C.ApiError(404, 'pedido não encontrado'); json(res, 200, { ok: true, entry: historyView(e, true) }); return true; }
      const list = recent.filter((e) => all || e.user === me).slice(0, clamp(num(params.limit, 30), 1, 400));
      json(res, 200, { ok: true, history: list.map((e) => historyView(e, false)), stats: isAdmin(who) ? stats() : undefined });
      return true;
    }
    /* ------------------------------------------------ administração */
    need(isAdmin(who), 'só o administrador configura o Redator IA');
    if (op === 'config') {
      if (req.method === 'GET') { json(res, 200, { ok: true, config: publicConfig(), providers: providersInfo(), stats: stats() }); return true; }
      const next = clone(cfg);
      for (const k of ['enabled', 'provider', 'fallback', 'logText']) if (params[k] !== undefined) next[k] = params[k];
      if (params.style) next.style = { ...next.style, ...params.style };
      if (params.limits) next.limits = { ...next.limits, ...params.limits };
      if (params.access) next.access = { ...next.access, ...params.access };
      if (params.providers) {
        for (const [id, p] of Object.entries(params.providers)) {
          if (!PROVIDERS[id] || !p) continue;
          for (const f of PROVIDERS[id].fields) {
            if (p[f] === undefined) continue;
            if (f === 'apiKey' && String(p[f]) === '' && !p.clearKey) continue;        // vazio = mantém a chave salva
            next.providers[id][f] = String(p[f]);
          }
          if (p.clearKey) next.providers[id].apiKey = '';
        }
      }
      cfg = normConfig(next);
      save();
      logLine({ type: 'config', at: Date.now(), by, provider: cfg.provider, fallback: cfg.fallback, enabled: cfg.enabled });
      C.addLog(by, { note: `Redator IA configurado: ${PROVIDERS[cfg.provider].short}${cfg.fallback ? ' (reserva: ' + PROVIDERS[cfg.fallback].short + ')' : ''}` });
      C.broadcast('ai', { action: 'config' });
      json(res, 200, { ok: true, config: publicConfig() });
      return true;
    }
    if (op === 'test') {
      if (req.method !== 'POST') throw new C.ApiError(405, 'use POST');
      const id = PROVIDERS[params.provider] ? params.provider : cfg.provider;
      const sample = 'Uma forte chuva atingiu o centro de Itu na tarde desta quinta-feira. O córrego Brochado transbordou e alagou a rua Floriano Peixoto. Segundo a Defesa Civil, 12 famílias foram retiradas de casa e não há feridos. A prefeita Ana Souza decretou situação de emergência.';
      const style = { ...cfg.style, ticker: false, gcs: false, alerts: false };
      const msg = buildPrompt({ text: sample, style, count: 1, tone: 'informativo', lines: style.lines });
      try {
        const r = await callProvider(id, msg, { timeoutMs: cfg.limits.timeoutMs, input: sample, style, count: 1 });
        const out = normalize(parseJson(r.text), style, 1);
        json(res, 200, { ok: true, provider: id, model: r.model, ms: r.ms, tokens: r.usage, suggestion: out.suggestions[0] });
      } catch (e) {
        json(res, 200, { ok: false, provider: id, error: e.message });
      }
      return true;
    }
    if (op === 'models') {
      const id = PROVIDERS[params.provider] ? params.provider : cfg.provider;
      json(res, 200, { ok: true, provider: id, models: await listModels(id) });
      return true;
    }
    throw new C.ApiError(404, 'use /api/ai/status, headline, apply, feedback, history, config, test, models, providers');
  } catch (e) {
    if (e instanceof AIError) { json(res, e.status === 400 ? 400 : e.status === 429 ? 429 : e.status === 503 ? 503 : 502, { ok: false, error: e.message, ai: true }); return true; }
    throw e;
  }
}
function feedback(params, who, by) {
  const e = byId.get(String(params.id || ''));
  if (!e) return;
  const action = ['approved', 'rejected', 'copied', 'created', 'updated', 'used', 'edited'].includes(params.action) ? params.action : 'approved';
  const f = { type: 'feedback', id: e.id, at: Date.now(), by, action, index: clamp(num(params.index, 0), 0, 4) };
  if (params.edited && typeof params.edited === 'object') f.edited = { title: str(params.edited.title, 200), headline: str(params.edited.headline, 400) };
  applyFeedback(e, f);
  logLine(f);
  C.broadcast('ai', { id: e.id, action, by });
}
async function listModels(id) {
  const P = PROVIDERS[id]; const p = cfg.providers[id] || {};
  if (id === 'demo') return [];
  if (id === 'azure') throw new AIError('no Azure, use o nome da implantação (deployment) criada no portal', 400);
  if (!P.noKey && !P.optionalKey && !keyOf(id)) throw new AIError('salve a chave da API primeiro', 400);
  const base = trimSlash(p.baseUrl || P.base);
  const t = 15000;
  if (P.kind === 'anthropic') {
    const j = await http(base + '/models?limit=100', { method: 'GET', headers: { 'x-api-key': keyOf(id), 'anthropic-version': '2023-06-01' }, timeoutMs: t });
    return (j.data || []).map((m) => ({ id: m.id, name: m.display_name || m.id }));
  }
  if (P.kind === 'gemini') {
    const j = await http(base + '/models?pageSize=200', { method: 'GET', headers: { 'x-goog-api-key': keyOf(id) }, timeoutMs: t });
    return (j.models || []).filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent')).map((m) => ({ id: String(m.name || '').replace(/^models\//, ''), name: m.displayName || m.name }));
  }
  const headers = { ...extraHeaders(p.headers) };
  if (keyOf(id)) headers.Authorization = 'Bearer ' + keyOf(id);
  const j = await http(base + '/models', { method: 'GET', headers, timeoutMs: t });
  let list = (j.data || j.models || []).map((m) => ({ id: m.id || m.name, name: m.name || m.id }));
  if (id === 'openai') list = list.filter((m) => /^(gpt|o\d|chat)/.test(m.id) && !/audio|realtime|tts|transcribe|image|embedding|search|moderation|live/.test(m.id));
  return list.sort((a, b) => String(b.id).localeCompare(String(a.id)));
}

function init(ctx) {
  C = ctx;
  load();
  loadRecent();
}

module.exports = { init, handle, generate, PROVIDERS, TONES, REFINES, buildPrompt, normalize, parseJson, demoWriter, _cfg: () => cfg, reload: load };

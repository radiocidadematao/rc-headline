'use strict';
/* ==========================================================================
   RC HEADLINE — Marca d'água (módulo)
   Fotos e vídeos recebem logos/elementos (PNG, GIF, ProRes 4444 .mov ou WebM
   com alfa) em posições e períodos definidos no editor. Vídeos são renderizados
   no servidor com ffmpeg; fotos são compostas no próprio navegador.

   Pastas (config.json → "watermark"):
     dir        watermark/            arquivos enviados, projetos, resultados
     presetsDir watermark/presets/    marcas d'água prontas do servidor
                                      (logo.png + logo.json opcional com nome e posição padrão)
   ========================================================================== */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let C = null;
const R = () => C.R;
const wcfg = () => Object.assign({ maxUploadMB: 4096, keepDays: 7, keepOutputHours: 48, proxyHeight: 720, crf: 18, preset: 'medium' }, (C.config && C.config.watermark) || {});
const baseDir = () => path.resolve(C.root, wcfg().dir || 'watermark');
const presetsDir = () => path.resolve(C.root, wcfg().presetsDir || path.join(baseDir(), 'presets'));
const filesDir = () => path.join(baseDir(), 'files');
const outDir = () => path.join(baseDir(), 'out');
const cacheDir = () => path.join(baseDir(), 'cache');
const PROJ_FILE = () => path.join(baseDir(), 'projects.json');

const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i;
const VID_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|mxf|mts|m2ts|ts|3gp|mpg|mpeg|wmv)$/i;
const ELEM_EXT = /\.(png|webp|gif|mov|webm|jpe?g)$/i;
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', json: 'application/json' };
const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r3 = (v) => Math.round(v * 1000) / 1000;
const newId = (p) => p + '-' + Date.now().toString(36) + crypto.randomBytes(5).toString('hex');
const safeName = (n) => String(n || '').replace(/\\/g, '/').split('/').pop().replace(/[^\w .()\-À-ÿ]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 160) || 'arquivo';
const isManager = (who) => !who || who.kind === 'token' || who.role === 'admin' || who.role === 'operador';
const ownerOf = (who) => (who && who.kind === 'session' ? who.user : 'api');
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } }
function writeAtomic(f, data) { const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, f); }

/* ============================================================ arquivos */
const fileCache = new Map();
function fileInfo(id) {
  if (!/^f-[a-z0-9]+$/.test(String(id || ''))) return null;
  if (fileCache.has(id)) return fileCache.get(id);
  const info = readJson(path.join(filesDir(), id, 'info.json'), null);
  if (info) fileCache.set(id, info);
  return info;
}
function saveInfo(info) { fileCache.set(info.id, info); writeAtomic(path.join(filesDir(), info.id, 'info.json'), info); }
const fpath = (info, name) => path.join(filesDir(), info.id, name || info.stored);
function canSee(who, info) { return !!info && (isManager(who) || info.owner === ownerOf(who)); }
function fileView(info) {
  if (!info) return null;
  const p = info.probe || {};
  return {
    id: info.id, role: info.role, kind: info.kind, name: info.name, size: info.size, createdAt: info.createdAt, owner: info.owner, ownerName: info.ownerName,
    width: p.width || 0, height: p.height || 0, duration: p.duration || 0, fps: p.fps || 0, audio: !!p.audio, alpha: !!p.alpha, vcodec: p.vcodec || '',
    prep: info.prep, has: info.has || {},
  };
}

/* receber o corpo cru da requisição direto para o disco */
function receive(req, dest, maxBytes) {
  return new Promise((resolve, reject) => {
    const tmp = dest + '.part';
    const out = fs.createWriteStream(tmp);
    let size = 0, failed = false;
    const fail = (code, msg) => { if (failed) return; failed = true; out.destroy(); fs.unlink(tmp, () => {}); req.unpipe(out); req.resume(); reject(new C.ApiError(code, msg)); };
    req.on('data', (c) => { size += c.length; if (size > maxBytes) fail(413, `arquivo maior que o limite (${Math.round(maxBytes / 1048576)} MB)`); });
    req.on('aborted', () => fail(400, 'envio interrompido'));
    out.on('error', (e) => fail(500, 'erro ao gravar: ' + e.message));
    out.on('finish', () => { if (failed) return; fs.rename(tmp, dest, (e) => (e ? reject(new C.ApiError(500, e.message)) : resolve(size))); });
    req.pipe(out);
  });
}

async function upload(req, params, who) {
  const role = params.role === 'element' ? 'element' : 'media';
  const name = safeName(params.name);
  const ext = (path.extname(name).slice(1) || '').toLowerCase();
  const okExt = role === 'element' ? ELEM_EXT.test(name) : (IMG_EXT.test(name) || VID_EXT.test(name));
  if (!okExt) throw new C.ApiError(400, role === 'element' ? 'use PNG, WebP, GIF, JPG, MOV (ProRes 4444) ou WebM com transparência' : 'envie uma foto (JPG, PNG, WebP) ou um vídeo (MP4, MOV, MKV, WebM…)');
  const max = num(wcfg().maxUploadMB, 4096) * 1048576;
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > max) throw new C.ApiError(413, `arquivo maior que o limite (${wcfg().maxUploadMB} MB — config.json → watermark.maxUploadMB)`);
  const id = newId('f');
  const dir = path.join(filesDir(), id);
  fs.mkdirSync(dir, { recursive: true });
  const stored = 'source.' + (ext || 'bin');
  let size;
  try { size = await receive(req, path.join(dir, stored), max); } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
  const probe = await R().probe(path.join(dir, stored));
  if (!probe || !probe.width) {
    if (!R().ffprobePath() && IMG_EXT.test(name)) { /* sem ffprobe: aceita a imagem, o navegador lê as dimensões */ }
    else { fs.rmSync(dir, { recursive: true, force: true }); throw new C.ApiError(415, R().ffprobePath() ? 'não foi possível ler este arquivo (formato não suportado ou arquivo corrompido)' : 'o servidor precisa do ffmpeg/ffprobe para receber vídeos (README, seção Render)'); }
  }
  const kind = probe && probe.isImage ? 'image' : IMG_EXT.test(name) && !(probe && probe.duration > 0.2 && ext === 'gif') ? 'image' : 'video';
  const info = { id, role, kind: ext === 'gif' && probe && probe.duration > 0.2 ? 'video' : kind, name, ext, stored, size, owner: ownerOf(who), ownerName: who && who.name ? who.name : '', createdAt: Date.now(),
    probe: probe || { width: num(params.width), height: num(params.height), duration: 0, isImage: true }, prep: { state: 'pending', progress: 0 }, has: {} };
  if (info.kind === 'image' && role === 'media') info.prep = { state: 'done', progress: 1 };
  if (info.kind === 'image' && role === 'element') info.prep = { state: 'done', progress: 1 };
  saveInfo(info);
  if (info.prep.state === 'pending') queuePrep(() => prepFile(info));
  return info;
}

/* ------------------------------------------- preparo (prévias) em fila */
const prepQueue = [];
let prepBusy = false;
function queuePrep(fn) { prepQueue.push(fn); pumpPrep(); }
async function pumpPrep() {
  if (prepBusy || !prepQueue.length) return;
  prepBusy = true;
  const fn = prepQueue.shift();
  try { await fn(); } catch (e) { console.error('[marca d\'água] preparo:', e.message); }
  prepBusy = false; setImmediate(pumpPrep);
}
/** Gera as prévias de um vídeo: proxy H.264 (mídia) ou WebM com alfa (elemento), quadro e tira de miniaturas. */
async function prepFile(info) {
  const src = fpath(info);
  const p = info.probe || {};
  const dur = p.duration || 0;
  info.prep = { state: 'running', progress: 0 }; saveInfo(info);
  const step = (x) => { info.prep.progress = Math.round(x * 100) / 100; fileCache.set(info.id, info); };
  try {
    if (info.role === 'media') {
      // quadro de capa e tira de miniaturas para a timeline
      await R().runFfmpeg(['-ss', String(Math.min(dur * 0.1, 5)), '-i', src, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', fpath(info, 'poster.jpg')]);
      const n = 24;
      await R().runFfmpeg(['-i', src, '-vf', `fps=${n}/${Math.max(0.5, dur).toFixed(3)},scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=${n}x1`, '-frames:v', '1', '-q:v', '5', fpath(info, 'strip.jpg')], { duration: dur, onProgress: (x) => step(x * 0.15) });
      const h = Math.min(num(wcfg().proxyHeight, 720), p.height || 720);
      const r = await R().runFfmpeg(['-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `scale=-2:${h - (h % 2)},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', fpath(info, 'proxy.mp4')],
        { duration: dur, onProgress: (x) => step(0.15 + x * 0.85) });
      if (r.code !== 0) throw new Error(R().lastError(r.err));
      info.has = { poster: fs.existsSync(fpath(info, 'poster.jpg')), strip: fs.existsSync(fpath(info, 'strip.jpg')), proxy: true };
    } else {
      // elemento animado: WebM VP9 com alfa (prévia no navegador) + quadro PNG
      await makeAnimatedPreview(src, info.ext, dur, fpath(info, 'preview.webm'), fpath(info, 'poster.png'), step);
      info.has = { poster: true, preview: true };
    }
    info.prep = { state: 'done', progress: 1 };
  } catch (e) {
    info.prep = { state: 'error', progress: 0, error: String(e.message || e).slice(0, 300) };
  }
  saveInfo(info);
}
async function makeAnimatedPreview(src, ext, dur, webm, png, step = () => {}) {
  const webmIn = ext === 'webm' ? ['-c:v', 'libvpx-vp9'] : [];
  const r1 = await R().runFfmpeg([...webmIn, '-ss', String(Math.min(Math.max(0, dur / 2), 2)), '-i', src, '-frames:v', '1', '-vf', "scale='min(640,iw)':-2", png]);
  if (r1.code !== 0) throw new Error(R().lastError(r1.err));
  const r2 = await R().runFfmpeg([...webmIn, '-i', src, '-t', '30', '-an', '-vf', "scale='min(640,iw)':-2,format=yuva420p", '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '32', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-auto-alt-ref', '0', webm],
    { duration: Math.min(30, dur || 1), onProgress: step });
  if (r2.code !== 0) throw new Error(R().lastError(r2.err));
}

/* ============================================================ presets */
let presetCache = { at: 0, list: [] };
const presetPrep = new Map();       // id → estado do preparo
function presetId(file) { return file.replace(/[^\w.\-]/g, '_'); }
function listPresets(force) {
  if (!force && Date.now() - presetCache.at < 4000) return presetCache.list;
  const dir = presetsDir();
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => ELEM_EXT.test(n) && !n.startsWith('.')); } catch (e) { /* pasta vazia */ }
  const list = [];
  for (const n of names.sort((a, b) => a.localeCompare(b, 'pt-BR'))) {
    const full = path.join(dir, n);
    let st; try { st = fs.statSync(full); } catch (e) { continue; }
    const ext = path.extname(n).slice(1).toLowerCase();
    const side = readJson(full.replace(/\.[^.]+$/, '.json'), {}) || {};
    const key = crypto.createHash('sha1').update(n + st.size + st.mtimeMs).digest('hex').slice(0, 16);
    const animated = /^(mov|webm)$/.test(ext) || (ext === 'gif' && st.size > 0);
    const cdir = path.join(cacheDir(), key);
    const meta = readJson(path.join(cdir, 'meta.json'), null);
    const item = {
      id: presetId(n), file: n, ext, name: clean(side.name) || n.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '), size: st.size, mtime: st.mtimeMs,
      type: animated && (ext !== 'gif' || (meta && meta.duration > 0.2)) ? 'video' : 'image', animated: animated && (ext !== 'gif' || !!(meta && meta.duration > 0.2)),
      width: meta ? meta.width : 0, height: meta ? meta.height : 0, duration: meta ? meta.duration : 0, alpha: meta ? meta.alpha : ext !== 'jpg' && ext !== 'jpeg',
      defaults: normDefaults(side.defaults || side), category: clean(side.category) || '', key, ready: !!meta && (!animated || ext === 'gif' || (fs.existsSync(path.join(cdir, 'preview.webm')) && fs.existsSync(path.join(cdir, 'poster.png')))),
      prep: presetPrep.get(key) || null,
    };
    list.push(item);
    if (!item.ready && !presetPrep.has(key)) {
      presetPrep.set(key, { state: 'pending' });
      queuePrep(async () => {
        presetPrep.set(key, { state: 'running' });
        try {
          fs.mkdirSync(cdir, { recursive: true });
          const pr = await R().probe(full);
          if (!pr) throw new Error(R().ffprobePath() ? 'arquivo ilegível' : 'ffprobe não encontrado');
          if (item.animated && ext !== 'gif') await makeAnimatedPreview(full, ext, pr.duration, path.join(cdir, 'preview.webm'), path.join(cdir, 'poster.png'));
          fs.writeFileSync(path.join(cdir, 'meta.json'), JSON.stringify({ width: pr.width, height: pr.height, duration: pr.isImage ? 0 : pr.duration, alpha: pr.alpha || /png|webp|gif/.test(ext) }));
          presetPrep.delete(key);
        } catch (e) { presetPrep.set(key, { state: 'error', error: e.message }); }
        presetCache.at = 0;
      });
    }
  }
  presetCache = { at: Date.now(), list };
  return list;
}
function normDefaults(d) {
  d = d || {};
  return {
    anchor: ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'].includes(d.anchor) ? d.anchor : 'top-right',
    width: clamp(num(d.width, 0.16), 0.02, 1), margin: clamp(num(d.margin, 0.035), 0, 0.3), opacity: clamp(num(d.opacity, 0.9), 0.05, 1), loop: d.loop !== false,
  };
}
const findPreset = (id) => listPresets().find((p) => p.id === id) || null;
function presetView(p) { const { file, key, ...v } = p; return v; }

/* =========================================================== projetos */
let projects = null;
function loadProjects() { if (!projects) projects = (readJson(PROJ_FILE(), { projects: [] }).projects || []); return projects; }
function saveProjects() { fs.mkdirSync(baseDir(), { recursive: true }); writeAtomic(PROJ_FILE(), { projects }); }
function normLayer(l, i) {
  l = l || {};
  const src = l.src || {};
  const out = {
    id: /^[\w-]{1,40}$/.test(l.id || '') ? l.id : 'l' + i + '-' + crypto.randomBytes(3).toString('hex'),
    name: clean(l.name).slice(0, 80) || 'Camada',
    src: { type: src.type === 'preset' ? 'preset' : 'file', id: String(src.id || '').slice(0, 120) },
    x: clamp(num(l.x, 0.8), -1, 2), y: clamp(num(l.y, 0.05), -1, 2), w: clamp(num(l.w, 0.15), 0.005, 3),
    opacity: clamp(num(l.opacity, 1), 0, 1), start: Math.max(0, r3(num(l.start, 0))), end: Math.max(0, r3(num(l.end, 0))),
    fadeIn: clamp(num(l.fadeIn, 0), 0, 30), fadeOut: clamp(num(l.fadeOut, 0), 0, 30), loop: l.loop !== false, hidden: !!l.hidden,
    aspect: clamp(num(l.aspect, 1), 0.01, 100),
  };
  if (l.text && typeof l.text === 'object') {
    const t = l.text;
    out.text = { value: String(t.value || '').slice(0, 300), font: clean(t.font).slice(0, 60) || 'Inter', weight: clamp(num(t.weight, 800), 100, 900), color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#ffffff',
      bg: /^#[0-9a-f]{6}$/i.test(t.bg) ? t.bg : '#000000', bgOpacity: clamp(num(t.bgOpacity, 0), 0, 1), upper: !!t.upper, italic: !!t.italic, shadow: t.shadow !== false, align: ['left', 'center', 'right'].includes(t.align) ? t.align : 'left' };
  }
  return out;
}
function normProject(p, prev, who) {
  const now = Date.now();
  return {
    id: prev ? prev.id : newId('wp'),
    name: clean(p.name).slice(0, 120) || (prev && prev.name) || 'Sem nome',
    mediaId: String(p.mediaId || (prev && prev.mediaId) || ''),
    layers: (Array.isArray(p.layers) ? p.layers : (prev && prev.layers) || []).slice(0, 30).map(normLayer),
    output: normOutput(p.output || (prev && prev.output)),
    owner: prev ? prev.owner : ownerOf(who), ownerName: prev ? prev.ownerName : (who && who.name) || '',
    createdAt: prev ? prev.createdAt : now, updatedAt: now,
  };
}
function normOutput(o) {
  o = o || {};
  return { format: ['mp4', 'prores', 'alpha'].includes(o.format) ? o.format : 'mp4', quality: ['alta', 'media', 'leve'].includes(o.quality) ? o.quality : 'alta', image: ['original', 'jpg', 'png', 'alpha'].includes(o.image) ? o.image : 'original' };
}
function projectView(p) {
  const f = fileInfo(p.mediaId);
  return { ...p, media: f ? fileView(f) : null, mediaMissing: !f };
}

/* ============================================================== render */
const OUT_FORMATS = {
  mp4: { label: 'MP4 (H.264) com a marca d\'água', ext: 'mp4', type: 'video/mp4' },
  prores: { label: 'MOV ProRes 422 HQ com a marca d\'água', ext: 'mov', type: 'video/quicktime' },
  alpha: { label: 'Só a marca d\'água — ProRes 4444 com alfa (.mov)', ext: 'mov', type: 'video/quicktime' },
};
function layerSource(l, who) {
  if (l.src.type === 'preset') {
    const p = findPreset(l.src.id);
    if (!p) throw new C.ApiError(400, `marca d'água do servidor não encontrada: ${l.src.id}`);
    return { path: path.join(presetsDir(), p.file), ext: p.ext, animated: p.animated, width: p.width, height: p.height, duration: p.duration, name: p.name };
  }
  const f = fileInfo(l.src.id);
  if (!f || !canSee(who, f)) throw new C.ApiError(400, `elemento não encontrado na camada "${l.name}" (o arquivo pode ter expirado)`);
  return { path: fpath(f), ext: f.ext, animated: f.kind === 'video', width: f.probe.width, height: f.probe.height, duration: f.probe.duration, name: f.name };
}
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
function buildArgs(media, layers, format, quality, outFile, who) {
  const p = media.probe;
  const W = p.width, H = p.height, D = p.duration;
  const fpsRaw = p.fpsRaw && p.fpsRaw !== '0/0' ? p.fpsRaw : '30';
  const args = [];
  if (format === 'alpha') args.push('-f', 'lavfi', '-i', `color=c=black@0.0:s=${W}x${H}:r=${fpsRaw}:d=${D.toFixed(3)},format=rgba`);
  else args.push('-i', fpath(media));
  const chains = [];
  let base = '[0:v]';
  if (format !== 'alpha') { chains.push(`[0:v]setsar=1[b0]`); base = '[b0]'; }
  let k = 0;
  const vis = layers.filter((l) => !l.hidden);
  vis.forEach((l, i) => {
    const s = layerSource(l, who);
    const idx = i + 1;
    if (s.animated) {
      if (l.loop) args.push('-stream_loop', '-1');
      if (s.ext === 'webm') args.push('-c:v', 'libvpx-vp9');
      args.push('-i', s.path);
    } else args.push('-loop', '1', '-framerate', fpsRaw, '-i', s.path);
    const st = clamp(l.start, 0, D), en = l.end > st ? Math.min(l.end, D) : D;
    const lw = even(l.w * W);
    const aspect = s.width && s.height ? s.width / s.height : l.aspect || 1;
    const lh = even(lw / aspect);
    const x = Math.round(l.x * W), y = Math.round(l.y * H);
    const f = [`[${idx}:v]`];
    const ops = [];
    if (s.animated) ops.push(`setpts=PTS-STARTPTS+${st.toFixed(3)}/TB`);
    ops.push(`scale=${lw}:${lh}:flags=lanczos`, 'format=rgba');
    if (l.opacity < 0.999) ops.push(`colorchannelmixer=aa=${l.opacity.toFixed(3)}`);
    if (l.fadeIn > 0) ops.push(`fade=t=in:st=${st.toFixed(3)}:d=${l.fadeIn.toFixed(3)}:alpha=1`);
    if (l.fadeOut > 0) ops.push(`fade=t=out:st=${Math.max(st, en - l.fadeOut).toFixed(3)}:d=${l.fadeOut.toFixed(3)}:alpha=1`);
    chains.push(`${f.join('')}${ops.join(',')}[l${idx}]`);
    const next = `[v${++k}]`;
    chains.push(`${base}[l${idx}]overlay=x=${x}:y=${y}:enable='between(t,${st.toFixed(3)},${en.toFixed(3)})':eof_action=repeat:format=auto${next}`);
    base = next;
  });
  if (format === 'alpha') chains.push(`${base}format=yuva444p10le[vout]`);
  else if (format === 'prores') chains.push(`${base}format=yuv422p10le[vout]`);
  else chains.push(`${base}scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[vout]`);
  args.push('-filter_complex', chains.join(';'), '-map', '[vout]');
  const crf = { alta: wcfg().crf || 18, media: 23, leve: 28 }[quality] || 18;
  if (format === 'mp4') {
    args.push('-map', '0:a?', '-c:v', 'libx264', '-preset', wcfg().preset || 'medium', '-crf', String(crf), '-profile:v', 'high', '-movflags', '+faststart');
    args.push(...(p.acodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']));
  } else if (format === 'prores') {
    args.push('-map', '0:a?', '-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-c:a', 'pcm_s16le');
  } else {
    args.push('-an', '-c:v', 'prores_ks', '-profile:v', '4444', '-alpha_bits', '16', '-vendor', 'apl0');
  }
  args.push('-t', D.toFixed(3), '-metadata', 'comment=RC Headline — marca d\'água', outFile);
  return args;
}
function renderVideo(project, who, by, opts = {}) {
  const media = fileInfo(project.mediaId);
  if (!media || !canSee(who, media)) throw new C.ApiError(400, 'o vídeo deste trabalho não está mais no servidor (expirou ou foi removido) — envie de novo');
  if (media.kind !== 'video') throw new C.ApiError(400, 'fotos são processadas no próprio navegador');
  if (!R().toolsStatus().video) throw new C.ApiError(503, 'o servidor precisa do ffmpeg e do ffprobe para gerar vídeos (README, seção Render)');
  const format = OUT_FORMATS[opts.format] ? opts.format : project.output.format;
  const quality = project.output.quality;
  const layers = project.layers;
  if (!layers.filter((l) => !l.hidden).length) throw new C.ApiError(400, 'adicione pelo menos uma marca d\'água');
  layers.forEach((l) => layerSource(l, who));       // valida antes de entrar na fila
  const base = media.name.replace(/\.[^.]+$/, '').replace(/\s+/g, '_');
  const name = `${base}_${format === 'alpha' ? 'MARCA_ALFA' : 'MARCA'}.${OUT_FORMATS[format].ext}`;
  const snap = JSON.parse(JSON.stringify(project));
  return R().addJob('watermark', `${project.name} — ${OUT_FORMATS[format].label}`, async (j, progress) => {
    const dir = path.join(outDir(), j.id); fs.mkdirSync(dir, { recursive: true }); j.dir = dir;
    const file = path.join(dir, name);
    const args = buildArgs(media, snap.layers, format, quality, file, who);
    progress(0, 'renderizando');
    const r = await R().runFfmpeg(args, { duration: media.probe.duration, onProgress: (x) => progress(x, 'renderizando'), signal: j.signal });
    if (j.status === 'cancelled') throw new Error('cancelado');
    if (r.code !== 0) throw new Error('ffmpeg: ' + R().lastError(r.err));
    j.outputs.push({ name, label: OUT_FORMATS[format].label, size: fs.statSync(file).size, type: OUT_FORMATS[format].type, path: file });
  }, { by, owner: ownerOf(who), meta: { project: project.id, media: media.name, format, duration: media.probe.duration, width: media.probe.width, height: media.probe.height } });
}

/* ============================================================ limpeza */
function cleanup() {
  const cfg = wcfg();
  const keep = num(cfg.keepDays, 7) * 86400000;
  const used = new Set(loadProjects().filter((p) => Date.now() - p.updatedAt < keep).map((p) => p.mediaId));
  for (const p of loadProjects()) for (const l of p.layers) if (l.src.type === 'file' && Date.now() - p.updatedAt < keep) used.add(l.src.id);
  try {
    for (const id of fs.readdirSync(filesDir())) {
      const info = fileInfo(id);
      if (used.has(id)) continue;
      if (!info || Date.now() - info.createdAt > keep) { fs.rmSync(path.join(filesDir(), id), { recursive: true, force: true }); fileCache.delete(id); }
    }
  } catch (e) { /* ok */ }
  R().cleanDir(outDir(), num(cfg.keepOutputHours, 48) * 3600000);
  const before = loadProjects().length;
  projects = loadProjects().filter((p) => Date.now() - p.updatedAt < keep * 4);
  if (projects.length !== before) saveProjects();
}

/* ============================================================== rotas */
function sendFile(req, res, file, type, download) {
  let st; try { st = fs.statSync(file); } catch (e) { throw new C.ApiError(404, 'arquivo não encontrado'); }
  const headers = { 'Content-Type': type || MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=300' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(download).replace(/%20/g, ' ')}"; filename*=UTF-8''${encodeURIComponent(download)}`;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (m && (m[1] || m[2])) {
    let a = m[1] ? parseInt(m[1], 10) : st.size - parseInt(m[2], 10);
    let b = m[1] && m[2] ? parseInt(m[2], 10) : st.size - 1;
    a = Math.max(0, a); b = Math.min(st.size - 1, b);
    if (a > b) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

/** /api/wm/* — devolve true se tratou. */
async function handle(ctx) {
  const { req, res, parts, params, who, json, gate, source } = ctx;
  const op = parts[1] || 'status';
  const by = source;
  gate('wm');
  if (op === 'status') {
    const t = R().toolsStatus();
    json(res, 200, { ok: true, tools: { video: t.video, graphics: t.graphics, ffmpeg: !!t.ffmpeg, ffmpegVersion: t.ffmpegVersion, chrome: !!t.chrome }, maxUploadMB: num(wcfg().maxUploadMB, 4096), keepDays: num(wcfg().keepDays, 7), keepOutputHours: num(wcfg().keepOutputHours, 48), canManagePresets: isManager(who), user: ownerOf(who), formats: Object.fromEntries(Object.entries(OUT_FORMATS).map(([k, v]) => [k, v.label])) });
    return true;
  }
  /* ----------------------------------------------------------- presets */
  if (op === 'presets') {
    const id = parts[2];
    if (!id) { json(res, 200, { ok: true, presets: listPresets(params.refresh === '1').map(presetView), dir: isManager(who) ? presetsDir() : undefined }); return true; }
    if (id === 'upload') {
      if (req.method !== 'POST') throw new C.ApiError(405, 'use POST');
      if (!isManager(who)) throw new C.ApiError(403, 'só administrador e operador cadastram marcas d\'água do servidor');
      const name = safeName(params.name);
      if (!ELEM_EXT.test(name)) throw new C.ApiError(400, 'use PNG, WebP, GIF, MOV (ProRes 4444) ou WebM com transparência');
      fs.mkdirSync(presetsDir(), { recursive: true });
      let dest = path.join(presetsDir(), name);
      const ext = path.extname(name), b = name.slice(0, -ext.length);
      for (let i = 2; fs.existsSync(dest); i++) dest = path.join(presetsDir(), `${b} (${i})${ext}`);
      await receive(req, dest, num(wcfg().maxUploadMB, 4096) * 1048576);
      if (params.title || params.defaults) fs.writeFileSync(dest.replace(/\.[^.]+$/, '.json'), JSON.stringify({ name: clean(params.title) || undefined, defaults: params.defaults ? normDefaults(JSON.parse(params.defaults)) : undefined }, null, 2));
      presetCache.at = 0;
      C.addLog(by, { note: `marca d'água do servidor adicionada: ${path.basename(dest)}` });
      json(res, 200, { ok: true, preset: presetView(listPresets(true).find((p) => p.file === path.basename(dest)) || {}) });
      return true;
    }
    const p = findPreset(id) || listPresets(true).find((x) => x.id === id);
    if (!p) throw new C.ApiError(404, 'marca d\'água do servidor não encontrada');
    const sub = parts[3] || '';
    const cdir = path.join(cacheDir(), p.key);
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!sub || sub === 'file') { sendFile(req, res, path.join(presetsDir(), p.file), MIME[p.ext], params.download ? p.file : ''); return true; }
      if (sub === 'preview') { sendFile(req, res, p.animated && p.ext !== 'gif' ? path.join(cdir, 'preview.webm') : path.join(presetsDir(), p.file)); return true; }
      if (sub === 'poster') { sendFile(req, res, p.animated && p.ext !== 'gif' ? path.join(cdir, 'poster.png') : path.join(presetsDir(), p.file)); return true; }
      json(res, 200, { ok: true, preset: presetView(p) }); return true;
    }
    if (!isManager(who)) throw new C.ApiError(403, 'só administrador e operador alteram marcas d\'água do servidor');
    const side = p.file.replace(/\.[^.]+$/, '.json');
    if (sub === 'delete') {
      fs.rmSync(path.join(presetsDir(), p.file), { force: true }); fs.rmSync(path.join(presetsDir(), side), { force: true });
      presetCache.at = 0; C.addLog(by, { note: `marca d'água do servidor removida: ${p.file}` });
      json(res, 200, { ok: true }); return true;
    }
    const cur = readJson(path.join(presetsDir(), side), {}) || {};
    const next = { ...cur, name: params.name !== undefined ? clean(params.name).slice(0, 80) : cur.name, category: params.category !== undefined ? clean(params.category).slice(0, 40) : cur.category, defaults: params.defaults ? normDefaults(params.defaults) : cur.defaults };
    fs.writeFileSync(path.join(presetsDir(), side), JSON.stringify(next, null, 2));
    presetCache.at = 0;
    json(res, 200, { ok: true, preset: presetView(listPresets(true).find((x) => x.id === p.id)) });
    return true;
  }
  /* ---------------------------------------------------------- arquivos */
  if (op === 'upload') {
    if (req.method !== 'POST') throw new C.ApiError(405, 'use POST');
    const info = await upload(req, params, who);
    json(res, 200, { ok: true, file: fileView(info) });
    return true;
  }
  if (op === 'files') {
    const info = fileInfo(parts[2]);
    if (!canSee(who, info)) throw new C.ApiError(404, 'arquivo não encontrado (pode ter expirado)');
    const sub = parts[3] || '';
    if (sub === 'delete') { fs.rmSync(path.join(filesDir(), info.id), { recursive: true, force: true }); fileCache.delete(info.id); json(res, 200, { ok: true }); return true; }
    if (sub === 'file') { sendFile(req, res, fpath(info), MIME[info.ext], params.download ? info.name : ''); return true; }
    if (['proxy', 'poster', 'strip', 'preview'].includes(sub)) {
      const n = { proxy: 'proxy.mp4', strip: 'strip.jpg', preview: 'preview.webm', poster: info.role === 'element' ? 'poster.png' : 'poster.jpg' }[sub];
      if (info.kind === 'image' && (sub === 'poster' || sub === 'preview')) { sendFile(req, res, fpath(info), MIME[info.ext]); return true; }
      sendFile(req, res, fpath(info, n)); return true;
    }
    json(res, 200, { ok: true, file: fileView(info) });
    return true;
  }
  /* ---------------------------------------------------------- projetos */
  if (op === 'projects') {
    const list = loadProjects();
    const id = parts[2];
    if (!id) {
      const mine = list.filter((p) => (params.all === '1' && isManager(who)) || p.owner === ownerOf(who)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200);
      json(res, 200, { ok: true, projects: mine.map(projectView) });
      return true;
    }
    const prev = list.find((p) => p.id === id) || null;
    if (prev && prev.owner !== ownerOf(who) && !isManager(who)) throw new C.ApiError(404, 'trabalho não encontrado');
    if (req.method === 'GET') { if (!prev) throw new C.ApiError(404, 'trabalho não encontrado'); json(res, 200, { ok: true, project: projectView(prev) }); return true; }
    if (parts[3] === 'delete') { if (prev) { projects = list.filter((p) => p !== prev); saveProjects(); } json(res, 200, { ok: true }); return true; }
    if (parts[3] === 'render') {
      if (!prev) throw new C.ApiError(404, 'trabalho não encontrado');
      const job = renderVideo(prev, who, by, { format: params.format });
      json(res, 200, { ok: true, job: R().jobView(job) });
      return true;
    }
    if (id !== 'new' && !prev) throw new C.ApiError(404, 'trabalho não encontrado');
    const media = fileInfo(params.mediaId || (prev && prev.mediaId));
    if (!canSee(who, media)) throw new C.ApiError(400, 'envie a foto ou o vídeo primeiro');
    const p = normProject(params, prev, who);
    if (prev) list[list.indexOf(prev)] = p; else list.push(p);
    saveProjects();
    json(res, 200, { ok: true, project: projectView(p) });
    return true;
  }
  throw new C.ApiError(404, 'use /api/wm/status, presets, upload, files, projects');
}

function init(ctx) {
  C = ctx;
  for (const d of [baseDir(), filesDir(), outDir(), cacheDir()]) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* ok */ } }
  try { fs.mkdirSync(presetsDir(), { recursive: true }); } catch (e) { /* ok */ }
  setTimeout(() => { try { cleanup(); listPresets(true); } catch (e) { console.error('[marca d\'água]', e.message); } }, 3000).unref();
  setInterval(() => { try { cleanup(); } catch (e) { /* ok */ } }, 3600000).unref();
}
const isUpload = (parts) => parts[0] === 'wm' && (parts[1] === 'upload' || (parts[1] === 'presets' && parts[2] === 'upload'));

module.exports = { init, handle, isUpload, listPresets, presetsDir, buildArgs, OUT_FORMATS, cleanup, _files: fileInfo };

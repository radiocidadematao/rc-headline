'use strict';
/* ==========================================================================
   RC HEADLINE — Render (ffmpeg + Chrome/Edge sem janela)
   - Localiza ffmpeg/ffprobe e o Chrome (ou Edge) da máquina do servidor.
   - Abre o navegador sem janela e conversa com ele pelo protocolo DevTools
     (CDP) por pipe — sem dependências, sem portas abertas.
   - "Relógio virtual": o playout roda quadro a quadro (timers, rAF, Date e
     animações CSS avançam exatamente 1/fps por quadro), então a exportação
     sai idêntica ao ar, sem pular quadros, em qualquer velocidade de máquina.
   - Fila de trabalhos (um render por vez) com progresso, cancelamento e
     limpeza automática.
   ========================================================================== */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const WIN = process.platform === 'win32';
let ROOT = __dirname;
let CFG = () => ({});

/* ------------------------------------------------------- ferramentas */
function exists(p) { try { return !!p && fs.statSync(p).isFile(); } catch (e) { return false; } }
function which(name) {
  const exts = WIN ? ['.exe', '.cmd', ''] : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    for (const e of exts) { const p = path.join(dir, name + e); if (exists(p)) return p; }
  }
  return '';
}
const cache = {};
function findTool(name) {
  const key = name + 'Path';
  const cfg = CFG();
  if (cfg[key] && exists(cfg[key])) return cfg[key];
  if (cache[name] !== undefined) return cache[name];
  const local = [path.join(ROOT, 'tools', name + (WIN ? '.exe' : '')), path.join(ROOT, 'tools', 'bin', name + (WIN ? '.exe' : '')), path.join(ROOT, 'ffmpeg', 'bin', name + (WIN ? '.exe' : ''))];
  cache[name] = local.find(exists) || which(name) || '';
  return cache[name];
}
const ffmpegPath = () => findTool('ffmpeg');
const ffprobePath = () => findTool('ffprobe');
function chromePath() {
  const cfg = CFG();
  if (cfg.chromePath && exists(cfg.chromePath)) return cfg.chromePath;
  if (cache.chrome !== undefined) return cache.chrome;
  const pf = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const list = WIN
    ? pf.flatMap((b) => [path.join(b, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(b, 'Chromium', 'Application', 'chrome.exe')])
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium'];
  cache.chrome = list.find(exists) || which('chrome') || which('google-chrome') || which('chromium') || which('msedge') || '';
  return cache.chrome;
}
function toolsStatus() {
  const ff = ffmpegPath(), fp = ffprobePath(), ch = chromePath();
  let ver = '';
  if (ff) { try { const r = spawnSync(ff, ['-hide_banner', '-version'], { encoding: 'utf8', timeout: 5000 }); ver = (String(r.stdout).match(/ffmpeg version (\S+)/) || [])[1] || ''; } catch (e) { /* ok */ } }
  return { ffmpeg: ff, ffmpegVersion: ver, ffprobe: fp, chrome: ch, video: !!(ff && fp), graphics: !!(ff && ch) };
}
function resetCache() { for (const k of Object.keys(cache)) delete cache[k]; }

/* --------------------------------------------------------- ffprobe */
function probe(file) {
  return new Promise((resolve) => {
    const fp = ffprobePath();
    if (!fp) return resolve(null);
    const p = spawn(fp, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.on('error', () => resolve(null));
    p.on('close', () => {
      try {
        const j = JSON.parse(out);
        const v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
        const a = (j.streams || []).find((s) => s.codec_type === 'audio');
        const rate = v && (v.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v.r_frame_rate);
        const [n, d] = String(rate || '0/1').split('/').map(Number);
        let w = v ? v.width : 0, h = v ? v.height : 0;
        const rot = v ? Number((v.tags && v.tags.rotate) || ((v.side_data_list || []).find((x) => x.rotation !== undefined) || {}).rotation || 0) : 0;
        if (Math.abs(rot) % 180 === 90) [w, h] = [h, w];
        const fmt = j.format || {};
        const dur = Number(fmt.duration || (v && v.duration) || 0);
        const isImage = !!v && (/^(png|mjpeg|jpeg|webp|bmp|tiff|gif)$/.test(v.codec_name) && (!dur || dur < 0.05 || /image2|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe|tiff_pipe/.test(fmt.format_name || '')));
        resolve({
          duration: isImage ? 0 : dur, width: w, height: h, fps: d ? n / d : 0, fpsRaw: rate || '',
          vcodec: v ? v.codec_name : '', pixfmt: v ? v.pix_fmt : '', alpha: !!(v && /a|rgba|argb|yuva|bgra|gbrap|ya/.test(v.pix_fmt || '') && !/^(yuvj?4[24][024]p|nv12|gray)$/.test(v.pix_fmt || '')),
          acodec: a ? a.codec_name : '', audio: !!a, format: fmt.format_name || '', size: Number(fmt.size || 0), isImage, rotation: rot,
        });
      } catch (e) { resolve(null); }
    });
  });
}

/* ------------------------------------------------------------ ffmpeg */
/** Roda o ffmpeg com progresso (0..1) a partir de -progress. Devolve {code, err}. */
function runFfmpeg(args, { duration = 0, onProgress, signal, stdin } = {}) {
  return new Promise((resolve) => {
    const ff = ffmpegPath();
    if (!ff) return resolve({ code: -1, err: 'ffmpeg não encontrado' });
    const p = spawn(ff, ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', ...args].filter((x) => !(stdin && x === '-nostdin')), { windowsHide: true, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let err = '', buf = '';
    p.stdout.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && duration > 0 && onProgress) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
      }
    });
    p.stderr.on('data', (c) => { err = (err + c).slice(-6000); });
    p.on('error', (e) => resolve({ code: -1, err: e.message }));
    p.on('close', (code) => resolve({ code, err }));
    if (signal) signal.onCancel = () => { try { p.kill('SIGKILL'); } catch (e) { /* ok */ } };
    if (stdin) stdin(p);
  });
}
function lastError(err) {
  const lines = String(err || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines.reverse().find((l) => /error|invalid|no such|not|unable|failed/i.test(l)) || lines[0] || 'erro desconhecido').slice(0, 300);
}

/* ======================================================= Chrome (CDP) */
class Browser {
  static async launch() {
    const exe = chromePath();
    if (!exe) throw new Error('Chrome/Edge não encontrado no servidor (config.json → render.chromePath)');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-render-'));
    const args = ['--headless=new', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-sync', '--mute-audio',
      '--hide-scrollbars', '--force-color-profile=srgb', '--force-device-scale-factor=1', '--window-size=1920,1080', '--user-data-dir=' + dir, 'about:blank'];
    if (!WIN && typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');
    const p = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
    const b = new Browser(p, dir);
    await b.ready;
    return b;
  }
  constructor(p, dir) {
    this.p = p; this.dir = dir; this.id = 0; this.pending = new Map(); this.listeners = []; this.buf = Buffer.alloc(0); this.closed = false;
    this.err = '';
    p.stderr.on('data', (c) => { this.err = (this.err + c).slice(-3000); });
    this.ready = new Promise((resolve, reject) => {
      p.on('error', (e) => reject(e));
      p.on('exit', () => { this.closed = true; for (const { reject: rj } of this.pending.values()) rj(new Error('o navegador fechou')); this.pending.clear(); reject(new Error('o navegador fechou: ' + this.err.slice(-300))); });
      p.stdio[4].on('data', (c) => this._data(c));
      this.send('Browser.getVersion').then((v) => { this.version = v.product; resolve(); }, reject);
    });
  }
  _data(c) {
    this.buf = Buffer.concat([this.buf, c]);
    let i;
    while ((i = this.buf.indexOf(0)) >= 0) {
      const msg = this.buf.slice(0, i).toString('utf8'); this.buf = this.buf.slice(i + 1);
      let m; try { m = JSON.parse(msg); } catch (e) { continue; }
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message + (m.error.data ? ': ' + m.error.data : ''))); else resolve(m.result);
      } else if (m.method) for (const l of this.listeners) l(m);
    }
  }
  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('o navegador fechou'));
    const id = ++this.id;
    const msg = { id, method, params }; if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.p.stdio[3].write(JSON.stringify(msg) + '\0'); });
  }
  on(fn) { this.listeners.push(fn); }
  async page(width, height) {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => this.send(m, p, sessionId);
    await s('Page.enable'); await s('Runtime.enable');
    await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await s('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    const page = {
      send: s,
      async goto(url) {
        const loaded = new Promise((r) => { const fn = (m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') r(); }; this._b.on(fn); });
        await s('Page.navigate', { url });
        await Promise.race([loaded, new Promise((r) => setTimeout(r, 15000))]);
      },
      async eval(expr) {
        const r = await s('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
        return r.result.value;
      },
      async shot() { const r = await s('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false, optimizeForSpeed: true }); return Buffer.from(r.data, 'base64'); },
      _b: this,
    };
    page.goto = page.goto.bind(page);
    return page;
  }
  close() {
    try { this.send('Browser.close').catch(() => {}); } catch (e) { /* ok */ }
    setTimeout(() => { try { this.p.kill('SIGKILL'); } catch (e) { /* ok */ } try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch (e) { /* ok */ } }, 1500);
  }
}

/* Relógio virtual injetado antes dos scripts da página. */
const VIRTUAL_CLOCK = `(() => {
  const realST = setTimeout.bind(window), realRAF = requestAnimationFrame.bind(window);
  const RealDate = Date, base = RealDate.now();
  let now = 0, seq = 1;
  const timers = new Map(), rafs = new Map(), births = new WeakMap();
  window.setTimeout = (fn, ms, ...a) => { const id = seq++; if (typeof fn === 'function') timers.set(id, { at: now + Math.max(0, +ms || 0), fn, a, iv: 0, seq: id }); return id; };
  window.setInterval = (fn, ms, ...a) => { const id = seq++; const iv = Math.max(1, +ms || 0); if (typeof fn === 'function') timers.set(id, { at: now + iv, fn, a, iv, seq: id }); return id; };
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (fn) => { const id = seq++; rafs.set(id, fn); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); };
  performance.now = () => now;
  class VDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(base + now); } static now() { return base + now; } }
  window.Date = VDate;
  const mc = new MessageChannel(); let wake = null; mc.port1.onmessage = () => { const w = wake; wake = null; if (w) w(); };
  const yieldReal = () => new Promise((r) => { wake = r; mc.port2.postMessage(0); });
  function tick() {
    for (const a of document.getAnimations()) {
      if (a.playState === 'idle') continue;
      let b = births.get(a);
      if (b === undefined) {
        if (a.playState === 'paused' && !a.__rc) continue;          // pausada pela própria página
        b = now - (a.currentTime || 0) / (a.playbackRate || 1); births.set(a, b); a.__rc = 1;
      }
      const t = (now - b) * (a.playbackRate || 1);
      const ct = a.effect ? a.effect.getComputedTiming() : null;
      const end = ct ? ct.endTime : Infinity;
      if (ct && isFinite(end) && t >= end) { if (a.playState !== 'finished') { try { a.finish(); } catch (e) { /* ok */ } } }
      else { if (a.playState !== 'paused') a.pause(); a.currentTime = Math.max(0, t); }
    }
  }
  function due(target) { let best = null; for (const [id, t] of timers) if (t.at <= target && (!best || t.at < best[1].at || (t.at === best[1].at && t.seq < best[1].seq))) best = [id, t]; return best; }
  window.__rcClock = {
    get now() { return now; },
    async frame(ms, cmds) {
      const target = now + ms;
      for (let guard = 0; guard < 5000; guard++) {
        const d = due(target); if (!d) break;
        const [id, t] = d; now = Math.max(now, t.at);
        if (t.iv) { t.at += t.iv; t.seq = seq++; } else timers.delete(id);
        try { t.fn(...t.a); } catch (e) { console.error(e); }
        tick(); await yieldReal();
      }
      now = target;
      if (cmds && cmds.length && window.GC) for (const c of cmds) { try { GC.exec(c); } catch (e) { console.error(e); } }
      const cbs = [...rafs.values()]; rafs.clear();
      for (const fn of cbs) { try { fn(now); } catch (e) { console.error(e); } }
      for (let i = 0; i < 4; i++) { tick(); await yieldReal(); }
      tick();
      const states = document.querySelectorAll('[data-state]');
      const vis = !states.length || [...states].some((e) => e.dataset.state !== 'out');
      // espera o compositor desenhar o quadro (animações de opacidade/transform rodam fora da thread principal)
      if (vis) await new Promise((r) => realRAF(() => realRAF(r)));
      return { blank: !vis };
    },
  };
})();`;

/* =========================================================== fila */
const jobs = new Map();
const queue = [];
let running = null;
let notify = () => {};
function jobView(j) {
  return { id: j.id, kind: j.kind, title: j.title, status: j.status, progress: Math.round(j.progress * 1000) / 1000, stage: j.stage, error: j.error, createdAt: j.createdAt, startedAt: j.startedAt, doneAt: j.doneAt,
    by: j.by, owner: j.owner, outputs: (j.outputs || []).map((o) => ({ name: o.name, label: o.label, size: o.size, type: o.type })), eta: j.eta, meta: j.meta || {}, position: j.status === 'queued' ? queue.indexOf(j) + 1 : 0 };
}
function addJob(kind, title, run, opts = {}) {
  const j = { id: 'job-' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), kind, title, run, status: 'queued', progress: 0, stage: 'na fila', error: '', createdAt: Date.now(), by: opts.by || '', owner: opts.owner || '', outputs: [], meta: opts.meta || {}, dir: opts.dir, signal: {} };
  jobs.set(j.id, j); queue.push(j); notify(j); pump();
  return j;
}
async function pump() {
  if (running || !queue.length) return;
  const j = queue.shift(); running = j;
  j.status = 'running'; j.startedAt = Date.now(); j.stage = 'iniciando'; notify(j);
  let lastN = 0;
  const progress = (p, stage) => {
    j.progress = Math.max(0, Math.min(1, p)); if (stage) j.stage = stage;
    const el = (Date.now() - j.startedAt) / 1000; j.eta = j.progress > 0.02 ? Math.round(el / j.progress - el) : null;
    if (Date.now() - lastN > 400 || p >= 1) { lastN = Date.now(); notify(j); }
  };
  try {
    await j.run(j, progress);
    if (j.status === 'cancelled') throw new Error('cancelado');
    j.status = 'done'; j.progress = 1; j.stage = 'pronto';
  } catch (e) {
    if (j.status !== 'cancelled') { j.status = 'error'; j.error = String(e.message || e).slice(0, 500); j.stage = 'erro'; }
    else j.stage = 'cancelado';
  }
  j.doneAt = Date.now(); running = null; notify(j);
  setImmediate(pump);
}
function cancelJob(id) {
  const j = jobs.get(id); if (!j) return null;
  if (j.status === 'queued') { queue.splice(queue.indexOf(j), 1); j.status = 'cancelled'; j.stage = 'cancelado'; j.doneAt = Date.now(); notify(j); }
  else if (j.status === 'running') { j.status = 'cancelled'; if (j.signal.onCancel) j.signal.onCancel(); }
  return j;
}

/* --------------------------------- render de uma página quadro a quadro */
/**
 * Abre `url` no navegador sem janela (w×h, fundo transparente), aplica `setup`
 * (JS) e grava `frames` quadros a `fps`, chamando `cmdsAt(i)` para os comandos
 * de cada quadro. Os PNG vão direto para o ffmpeg (`ffArgs` de saída).
 */
async function renderPage({ url, width = 1920, height = 1080, fps, fpsRaw, frames, setup, cmdsAt, ffArgs, job, progress, label = 'gráficos' }) {
  const b = await Browser.launch();
  const cancel = () => { try { b.close(); } catch (e) { /* ok */ } };
  try {
    const page = await b.page(width, height);
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: VIRTUAL_CLOCK });
    await page.goto(url);
    await page.eval(`(async () => { for (let i = 0; i < 300 && !window.GC; i++) await new Promise((r) => requestAnimationFrame ? setTimeout(r, 0) : r()); if (document.fonts) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 0))]); return !!window.GC; })()`).catch(() => false);
    // fontes e imagens carregam em tempo real
    await page.eval(`Promise.all([document.fonts ? document.fonts.ready : 0, ...[...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))]).then(() => true)`);
    if (setup) await page.eval(setup);
    for (let k = 0; k < 4; k++) await page.eval('__rcClock.frame(0, [])');
    let blankPng = null, blanks = 0;
    const dt = 1000 / fps;
    let done = 0;
    const res = await runFfmpeg(['-f', 'image2pipe', '-framerate', fpsRaw || String(fps), '-c:v', 'png', '-i', 'pipe:0', ...ffArgs], {
      stdin: async (p) => {
        p.stdin.on('error', () => {});
        const write = (buf) => new Promise((r) => { if (!p.stdin.write(buf)) p.stdin.once('drain', r); else r(); });
        try {
          for (let i = 0; i < frames; i++) {
            if (job && job.status === 'cancelled') break;
            // passo exato entre quadros (sem acúmulo de erro em 29,97/59,94)
            const step = i === 0 ? 0 : (Math.round(i * dt * 1000) - Math.round((i - 1) * dt * 1000)) / 1000;
            const r = await page.eval(`__rcClock.frame(${step}, ${JSON.stringify(cmdsAt(i) || [])})`);
            let png;
            if (r && r.blank && blankPng) { png = blankPng; blanks++; } else { png = await page.shot(); if (r && r.blank) blankPng = png; }
            await write(png);
            done = i + 1;
            if (progress && (i % 5 === 0)) progress(done / frames, `${label}: quadro ${done} de ${frames}`);
          }
        } catch (e) { p.__err = e; }
        p.stdin.end();
      },
      signal: job ? job.signal : null,
    });
    if (job && job.status === 'cancelled') throw new Error('cancelado');
    if (res.code !== 0) throw new Error('ffmpeg: ' + lastError(res.err));
    return { frames: done, blanks };
  } finally { cancel(); }
}

/* ---------------------------------------------------------- limpeza */
function cleanDir(dir, maxAgeMs) {
  try {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      try { const st = fs.statSync(p); if (Date.now() - st.mtimeMs > maxAgeMs) fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* ok */ }
    }
  } catch (e) { /* ok */ }
}

/* ----------------------------------------------- rotas /api/render/* */
function canSeeJob(who, j) { return !who || who.kind === 'token' || who.role === 'admin' || who.role === 'operador' || j.owner === (who.kind === 'session' ? who.user : 'api'); }
function handleJobs({ req, res, parts, params, who, json, ApiError }) {
  const id = parts[2];
  if (parts[1] === 'tools') { json(res, 200, { ok: true, tools: toolsStatus() }); return true; }
  if (parts[1] !== 'jobs') throw new ApiError(404, 'use /api/render/jobs ou /api/render/tools');
  if (!id) {
    const list = [...jobs.values()].filter((j) => canSeeJob(who, j) && (!params.kind || j.kind === params.kind)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
    json(res, 200, { ok: true, jobs: list.map(jobView), running: running ? running.id : null, queued: queue.length });
    return true;
  }
  const j = jobs.get(id);
  if (!j || !canSeeJob(who, j)) throw new ApiError(404, 'trabalho não encontrado (os arquivos prontos expiram)');
  const op = parts[3] || '';
  if (op === 'cancel') { cancelJob(id); json(res, 200, { ok: true, job: jobView(j) }); return true; }
  if (op === 'delete') {
    if (j.status === 'running' || j.status === 'queued') cancelJob(id);
    if (j.dir) { try { fs.rmSync(j.dir, { recursive: true, force: true }); } catch (e) { /* ok */ } }
    jobs.delete(id); notify({ ...j, status: 'deleted' });
    json(res, 200, { ok: true }); return true;
  }
  if (op === 'download' || op === 'file') {
    const o = (j.outputs || []).find((x) => x.name === parts[4]) || (j.outputs || [])[0];
    if (!o || !exists(o.path)) throw new ApiError(404, 'arquivo não encontrado (os arquivos prontos expiram)');
    const st = fs.statSync(o.path);
    const headers = { 'Content-Type': o.type || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=60' };
    if (op === 'download') headers['Content-Disposition'] = `attachment; filename="${o.name.replace(/[^\w.\-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(o.name)}`;
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (m && (m[1] || m[2])) {
      let a = m[1] ? parseInt(m[1], 10) : st.size - parseInt(m[2], 10);
      let b = m[1] && m[2] ? parseInt(m[2], 10) : st.size - 1;
      a = Math.max(0, a); b = Math.min(st.size - 1, b);
      if (a > b) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return true; }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 });
      fs.createReadStream(o.path, { start: a, end: b }).pipe(res); return true;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    fs.createReadStream(o.path).pipe(res);
    return true;
  }
  json(res, 200, { ok: true, job: jobView(j) });
  return true;
}
/** Remove da lista os trabalhos cujos arquivos já expiraram. */
function expireJobs(maxAgeMs) {
  for (const [id, j] of jobs) if (j.doneAt && Date.now() - j.doneAt > maxAgeMs) { if (j.dir) { try { fs.rmSync(j.dir, { recursive: true, force: true }); } catch (e) { /* ok */ } } jobs.delete(id); }
}

function init(ctx) { ROOT = ctx.root; CFG = () => (ctx.config && ctx.config.render) || {}; notify = ctx.notify || notify; }

module.exports = { init, handleJobs, expireJobs, toolsStatus, resetCache, probe, runFfmpeg, lastError, ffmpegPath, ffprobePath, chromePath, Browser, VIRTUAL_CLOCK, renderPage, addJob, cancelJob, jobs, jobView, cleanDir, pump };

/* ==========================================================================
   RC HEADLINE — tema da interface (Produção e Painel de controle)
   Carregado no <head> para aplicar o tema antes da página aparecer.
   Preferência salva no navegador (localStorage "rc-ui") e sincronizada
   entre abas. Não afeta o playout.
   ========================================================================== */
(function () {
  'use strict';
  const KEY = 'rc-ui';
  const THEMES = [
    { id: 'estudio', label: 'Estúdio', desc: 'Escuro azulado (padrão)', dark: true, sw: ['#0c0d10', '#1a1d23', '#e6e8ec'] },
    { id: 'grafite', label: 'Grafite', desc: 'Cinza neutro de software de edição e cor', dark: true, sw: ['#191919', '#282828', '#d9d9d9'] },
    { id: 'console', label: 'Console', desc: 'Preto de mesa de corte, botões altos', dark: true, sw: ['#0a0a0b', '#1b1b1e', '#ececec'] },
    { id: 'noite', label: 'Noite', desc: 'Brilho mínimo para sala escura', dark: true, sw: ['#000000', '#0c0d0f', '#b4b8bf'] },
    { id: 'claro', label: 'Claro', desc: 'Branco, alto contraste', dark: false, sw: ['#e4e6ea', '#ffffff', '#1b1f26'] },
    { id: 'cinza', label: 'Cinza', desc: 'Cinza claro de software utilitário', dark: false, sw: ['#b9bbbe', '#d3d4d6', '#18191b'] },
  ];
  const ACCENTS = [
    { id: 'ambar', label: 'Âmbar', color: '#f2a900' }, { id: 'laranja', label: 'Laranja', color: '#f0782a' },
    { id: 'azul', label: 'Azul', color: '#3d8bfd' }, { id: 'ciano', label: 'Ciano', color: '#13b8c8' },
    { id: 'verde', label: 'Verde', color: '#5cc96b' }, { id: 'magenta', label: 'Magenta', color: '#e040c8' },
  ];
  const DEF = { theme: 'estudio', accent: 'ambar' };
  function read() { try { return Object.assign({}, DEF, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { return Object.assign({}, DEF); } }
  const listeners = [];
  function apply(p) {
    const r = document.documentElement;
    r.dataset.ui = THEMES.some((t) => t.id === p.theme) ? p.theme : DEF.theme;
    r.dataset.accent = ACCENTS.some((a) => a.id === p.accent) ? p.accent : DEF.accent;
    listeners.forEach((fn) => { try { fn(p); } catch (e) { /* ok */ } });
  }
  function set(patch) {
    const p = Object.assign(read(), patch || {});
    try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) { /* modo privado */ }
    apply(p);
    return p;
  }
  /** Alterna entre o último tema escuro e o último claro. */
  function toggleLight() {
    const p = read();
    const cur = THEMES.find((t) => t.id === p.theme) || THEMES[0];
    if (cur.dark) return set({ theme: p.lastLight || 'claro', lastDark: cur.id });
    return set({ theme: p.lastDark || 'estudio', lastLight: cur.id });
  }
  window.addEventListener('storage', (e) => { if (e.key === KEY) apply(read()); });
  apply(read());
  window.GCTheme = { THEMES, ACCENTS, get: read, set, toggleLight, onChange: (fn) => listeners.push(fn) };
})();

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
    { id: 'apple', label: 'Apple', desc: 'macOS / iOS claro: fonte do sistema, cantos suaves', dark: false, apple: true, sw: ['#f5f5f7', '#ffffff', '#007aff'] },
    { id: 'apple-escuro', label: 'Apple escuro', desc: 'macOS Dark Mode, menus em vidro fosco', dark: true, apple: true, sw: ['#1e1e20', '#3a3a3c', '#0a84ff'] },
  ];
  const ACCENTS = [
    { id: 'ambar', label: 'Âmbar', color: '#f2a900' }, { id: 'laranja', label: 'Laranja', color: '#f0782a' },
    { id: 'azul', label: 'Azul', color: '#3d8bfd' }, { id: 'ciano', label: 'Ciano', color: '#13b8c8' },
    { id: 'verde', label: 'Verde', color: '#5cc96b' }, { id: 'magenta', label: 'Magenta', color: '#e040c8' },
  ];
  const BUTTONS = [
    { id: 'azul', label: 'Azul', take: '#1f6fd1', out: '#4a525e', danger: '#b3121f' },
    { id: 'vermelho', label: 'Vermelho no ar', take: '#c8102e', out: '#4a525e', danger: '#7a0d18' },
    { id: 'ambar', label: 'Âmbar', take: '#c27c00', out: '#4a525e', danger: '#b3121f' },
    { id: 'grafite', label: 'Grafite', take: '#3d434d', out: '#2c3037', danger: '#a8101d' },
    { id: 'roxo', label: 'Roxo', take: '#6a3fd2', out: '#4a525e', danger: '#b3121f' },
    { id: 'verde', label: 'Verde (antigo)', take: '#0f5132', out: '#5a1219', danger: '#7a0d18' },
    { id: 'custom', label: 'Personalizado' },
  ];
  const DEF = { theme: 'estudio', accent: 'ambar', buttons: 'azul', btn: { take: '#1f6fd1', out: '#4a525e', danger: '#b3121f' } };
  const HEX = /^#[0-9a-f]{6}$/i;
  function read() { try { return Object.assign({}, DEF, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { return Object.assign({}, DEF); } }
  const listeners = [];
  function apply(p) {
    const r = document.documentElement;
    r.dataset.ui = THEMES.some((t) => t.id === p.theme) ? p.theme : DEF.theme;
    r.dataset.accent = ACCENTS.some((a) => a.id === p.accent) ? p.accent : DEF.accent;
    r.dataset.buttons = BUTTONS.some((b) => b.id === p.buttons) ? p.buttons : DEF.buttons;
    ['--take', '--out', '--danger'].forEach((k) => r.style.removeProperty(k));
    if (r.dataset.buttons === 'custom') {
      const c = Object.assign({}, DEF.btn, p.btn || {});
      if (HEX.test(c.take)) r.style.setProperty('--take', c.take);
      if (HEX.test(c.out)) r.style.setProperty('--out', c.out);
      if (HEX.test(c.danger)) r.style.setProperty('--danger', c.danger);
    }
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
    if (cur.apple) return set({ theme: cur.dark ? 'apple' : 'apple-escuro', [cur.dark ? 'lastDark' : 'lastLight']: cur.id });
    if (cur.dark) return set({ theme: p.lastLight || 'claro', lastDark: cur.id });
    return set({ theme: p.lastDark || 'estudio', lastLight: cur.id });
  }
  window.addEventListener('storage', (e) => { if (e.key === KEY) apply(read()); });
  apply(read());
  window.GCTheme = { THEMES, ACCENTS, BUTTONS, get: read, set, toggleLight, onChange: (fn) => listeners.push(fn) };
})();

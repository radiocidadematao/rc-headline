/* ==========================================================================
   RC HEADLINE — sessão nas páginas protegidas
   - mostra o usuário logado (no elemento #authSlot, se houver) com menu
     Minha senha / Usuários / Sair;
   - qualquer resposta 401 da API manda de volta para /login;
   - avisa quando a página pedida não é permitida para o perfil.
   ========================================================================== */
(function () {
  'use strict';
  let me = null, redirecting = false;
  const toLogin = () => {
    if (redirecting) return; redirecting = true;
    location.href = '/login?expirou=1&next=' + encodeURIComponent(location.pathname + location.search);
  };
  // 401 de qualquer chamada à API → login
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const res = await nativeFetch(input, Object.assign({ credentials: 'same-origin' }, init || {}));
    try {
      const url = typeof input === 'string' ? input : input.url;
      if (res.status === 401 && /(^|\/\/[^/]+)\/api\//.test(url) && !/\/api\/auth\/(login|captcha)/.test(url)) {
        const j = await res.clone().json().catch(() => ({}));
        if (j.login) toLogin();
      }
    } catch (e) { /* ok */ }
    return res;
  };

  const ready = nativeFetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
    .then((r) => r.json()).then((j) => { if (!j.ok) { toLogin(); return null; } me = j; render(); return j; })
    .catch(() => null);
  // mantém a sessão viva e detecta expiração mesmo sem uso
  setInterval(() => nativeFetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' }).then((r) => { if (r.status === 401) toLogin(); }).catch(() => {}), 5 * 60000);

  function render() {
    const slot = document.getElementById('authSlot');
    if (!slot || !me) return;
    slot.innerHTML = '';
    const btn = document.createElement('button');
    btn.className = 'ghost gcauth-btn';
    btn.title = `${me.name} · ${me.roleLabel}`;
    btn.textContent = me.anonymous ? '🔓 sem login' : '👤 ' + me.name.split(' ')[0];
    if (me.anonymous) { btn.title = 'Login desligado (config.json → auth.enabled)'; btn.onclick = () => { location.href = '/login'; }; }
    else btn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(btn); });
    slot.append(btn);
  }
  let menu = null;
  function toggleMenu(btn) {
    if (menu) { menu.remove(); menu = null; return; }
    const r = btn.getBoundingClientRect();
    menu = document.createElement('div');
    menu.className = 'gcauth-menu';
    menu.style.cssText = `position:fixed;z-index:400;top:${r.bottom + 4}px;right:${Math.max(6, innerWidth - r.right)}px;min-width:220px;background:var(--menu,#1c2027);border:1px solid var(--menu-l,#363c48);border-radius:6px;box-shadow:0 14px 40px var(--shadow,rgba(0,0,0,.5));padding:4px;font-size:12.5px;`;
    const head = document.createElement('div');
    head.style.cssText = 'padding:8px 10px 6px;border-bottom:1px solid var(--line,#272b33);margin-bottom:4px';
    head.innerHTML = '<b></b><div style="color:var(--mut,#868c99);font-size:11.5px;margin-top:2px"></div>';
    head.querySelector('b').textContent = me.name;
    head.querySelector('div').textContent = `${me.user} · ${me.roleLabel}`;
    menu.append(head);
    const item = (label, href) => {
      const a = document.createElement('a');
      a.href = href; a.textContent = label;
      a.style.cssText = 'display:block;padding:7px 10px;border-radius:4px;color:var(--fg,#e6e8ec);text-decoration:none';
      a.onmouseenter = () => { a.style.background = 'var(--menu-h,#2a303a)'; };
      a.onmouseleave = () => { a.style.background = ''; };
      menu.append(a);
    };
    item(me.role === 'admin' ? '👥 Usuários e senhas' : '🔑 Minha senha', '/usuarios');
    item('⏻ Sair', '/logout');
    document.body.append(menu);
    setTimeout(() => document.addEventListener('click', function close(e) { if (menu && !menu.contains(e.target)) { menu.remove(); menu = null; document.removeEventListener('click', close); } }), 0);
  }

  // aviso de página sem permissão (?semacesso=pagina)
  const q = new URLSearchParams(location.search);
  if (q.get('semacesso')) {
    const n = document.createElement('div');
    n.textContent = `Seu usuário não tem acesso a "${q.get('semacesso')}".`;
    n.style.cssText = 'pointer-events:none;position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:500;background:var(--toast,#22262e);border:1px solid var(--air,#e3122b);color:var(--fg,#fff);padding:9px 16px;border-radius:8px;font:13px system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.4)';
    document.addEventListener('DOMContentLoaded', () => document.body.append(n));
    setTimeout(() => n.remove(), 5000);
    history.replaceState(null, '', location.pathname);
  }
  document.addEventListener('DOMContentLoaded', render);
  window.GCAuth = { ready, get me() { return me; } };
})();

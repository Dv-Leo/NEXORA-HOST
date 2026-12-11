/* Nexora Host: interfaz del panel. */
(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

  const ICON = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
    restart:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.7-6M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    terminal:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7l4 5-4 5M12 17h7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    trash:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6.5 7l1 13h9l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.7-6M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  const STATUS_LABEL = {
    encendido: 'Encendido',
    instalando: 'Instalando',
    arrancando: 'Arrancando',
    detenido: 'Detenido',
    error: 'Error',
  };

  const app = $('#app');
  const toastHost = $('#toasts');

  const state = {
    me: null,
    servers: [],
    stats: null,
    mode: 'login',
    view: 'auth',
    query: '',
    poll: null,
    es: null,
  };

  /* ---------------- utilidades ---------------- */

  async function api(path, method = 'GET', body) {
    const response = await fetch('/api/' + path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try {
      data = await response.json();
    } catch {}
    if (!response.ok) throw new Error(data.error || 'Error de conexión con el panel');
    return data;
  }

  function toast(message, kind = 'error') {
    const node = document.createElement('div');
    node.className = 'toast ' + kind;
    node.textContent = message;
    toastHost.appendChild(node);
    setTimeout(() => node.classList.add('leaving'), 3600);
    setTimeout(() => node.remove(), 4200);
  }

  const brand = () =>
    '<span class="brand-mark">N</span><span class="brand-text">Nexora<span>Host</span></span>';

  const initials = (name) => String(name || '?').slice(0, 2).toUpperCase();

  function uptime(seconds) {
    if (!seconds) return '—';
    const minutes = Math.floor(seconds % 3600 / 60);
    const hours = Math.floor(seconds / 3600);
    return hours ? hours + ' h ' + minutes + ' m' : minutes + ' min';
  }

  /* ---------------- sesión ---------------- */

  async function boot() {
    try {
      state.me = await api('me');
      showHome();
    } catch {
      showAuth();
    }
  }

  function showAuth() {
    stopPolling();
    closeStream();
    state.view = 'auth';
    state.me = null;
    const login = state.mode === 'login';

    app.innerHTML =
      '<div class="auth-page">' +
      '<section class="auth-card">' +
      '<div class="brand">' + brand() + '</div>' +
      '<h1>' + (login ? 'Bienvenido de nuevo' : 'Crea tu cuenta') + '</h1>' +
      '<p class="lead">' + (login ? 'Entra para controlar tus bots.' : 'La primera cuenta creada es la administradora del host.') + '</p>' +
      '<form id="auth-form" novalidate>' +
      '<label>Usuario<input id="user" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="tu_usuario" required></label>' +
      '<label>Contraseña<input id="pass" type="password" autocomplete="' + (login ? 'current-password' : 'new-password') + '" placeholder="Mínimo 6 caracteres" required></label>' +
      '<p class="form-error" id="auth-error" role="alert"></p>' +
      '<button class="btn btn-primary btn-block" type="submit">' + (login ? 'Entrar' : 'Crear cuenta') + '</button>' +
      '</form>' +
      '<button class="link" id="switch" type="button">' + (login ? 'No tengo cuenta, registrarme' : 'Ya tengo cuenta, entrar') + '</button>' +
      '</section>' +
      '<aside class="auth-side">' +
      '<p class="eyebrow">Panel de bots</p>' +
      '<h2>Bots de WhatsApp en un panel rápido y ordenado.</h2>' +
      '<ul class="features">' +
      '<li><span><strong>Instala desde GitHub.</strong> Pega el link del repositorio y el panel lo clona e instala.</span></li>' +
      '<li><span><strong>Consola en vivo.</strong> Mira los logs y responde lo que pida el bot.</span></li>' +
      '<li><span><strong>RAM controlada.</strong> Cada bot tiene su propio límite de memoria.</span></li>' +
      '<li><span><strong>Cupo del host.</strong> El panel controla cuántos bots están activos a la vez.</span></li>' +
      '</ul>' +
      '</aside>' +
      '</div>';

    $('#switch').onclick = () => {
      state.mode = login ? 'register' : 'login';
      showAuth();
    };

    $('#auth-form').onsubmit = async (event) => {
      event.preventDefault();
      const errorBox = $('#auth-error');
      errorBox.textContent = '';
      const user = $('#user').value.trim();
      const pass = $('#pass').value;

      try {
        await api(state.mode, 'POST', { user, pass });
        state.me = await api('me');
        showHome();
      } catch (error) {
        errorBox.textContent = error.message;
      }
    };
  }

  async function logout() {
    try {
      await api('logout', 'POST');
    } catch {}
    state.mode = 'login';
    showAuth();
  }

  /* ---------------- topbar ---------------- */

  function topbar() {
    const me = state.me || {};
    return (
      '<header class="topbar"><div class="topbar-inner">' +
      '<button class="brand brand-button" id="home-link" type="button">' + brand() + '</button>' +
      '<div class="topbar-right">' +
      (me.admin ? '<span class="tag-admin">Admin</span>' : '') +
      '<span class="user-chip"><span class="user-avatar">' + esc(initials(me.user)) + '</span>' + esc(me.user || '') + '</span>' +
      '<button class="btn btn-sm btn-ghost" id="logout">Salir</button>' +
      '</div></div></header>'
    );
  }

  function bindTopbar() {
    const home = $('#home-link');
    if (home) home.onclick = () => { if (state.view !== 'home') showHome(); };
    $('#logout').onclick = logout;
  }

  /* ---------------- inicio ---------------- */

  function showHome() {
    closeStream();
    state.view = 'home';

    app.innerHTML =
      topbar() +
      '<main class="page">' +
      '<section class="hero">' +
      '<div><p class="eyebrow">Panel de control</p><h1>Tus servidores</h1>' +
      '<p class="lead">Inicia, reinicia y vigila tus bots. Los logs llegan en vivo a la consola.</p></div>' +
      '<div class="hero-actions">' +
      '<button class="btn btn-ghost" id="reload">' + ICON.refresh + 'Actualizar</button>' +
      '<button class="btn btn-primary" id="new">' + ICON.plus + 'Nuevo servidor</button>' +
      '</div></section>' +
      '<section class="stats" id="stats" aria-label="Resumen"></section>' +
      '<section class="toolbar"><h2>Servidores</h2><input id="search" type="search" placeholder="Buscar por nombre o repo" autocomplete="off"></section>' +
      '<div id="cards" class="cards"></div>' +
      '</main>' +
      '<dialog id="new-dialog" class="dialog"><form class="dialog-body" id="new-form">' +
      '<div class="dialog-head"><h2>Nuevo servidor</h2><button class="icon-btn" type="button" id="cancel" aria-label="Cerrar">×</button></div>' +
      '<label>Nombre del bot<input id="f-name" maxlength="30" placeholder="Mi bot"></label>' +
      '<label>Link del repositorio<input id="f-repo" placeholder="https://github.com/usuario/repo" autocapitalize="none" spellcheck="false"></label>' +
      '<label>Archivo de inicio<input id="f-main" value="index.js" autocapitalize="none" spellcheck="false"></label>' +
      '<p class="hint">El repositorio debe tener package.json y el archivo de inicio.</p>' +
      '<p class="form-error" id="new-error" role="alert"></p>' +
      '<div class="dialog-actions"><button class="btn btn-ghost" type="button" id="cancel2">Cancelar</button><button class="btn btn-primary" type="submit">Crear servidor</button></div>' +
      '</form></dialog>';

    bindTopbar();

    $('#reload').onclick = () => refresh(false);
    $('#search').oninput = (event) => {
      state.query = event.target.value;
      renderCards();
    };

    const dialog = $('#new-dialog');
    $('#new').onclick = () => {
      $('#new-error').textContent = '';
      dialog.showModal();
      $('#f-name').focus();
    };
    $('#cancel').onclick = () => dialog.close();
    $('#cancel2').onclick = () => dialog.close();
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });

    $('#new-form').onsubmit = async (event) => {
      event.preventDefault();
      const errorBox = $('#new-error');
      errorBox.textContent = '';
      try {
        await api('servers', 'POST', {
          name: $('#f-name').value.trim(),
          repo: $('#f-repo').value.trim(),
          main: $('#f-main').value.trim() || 'index.js',
        });
        dialog.close();
        $('#new-form').reset();
        toast('Servidor creado', 'ok');
        refresh(false);
      } catch (error) {
        errorBox.textContent = error.message;
      }
    };

    $('#cards').onclick = async (event) => {
      const button = event.target.closest('button[data-a]');
      if (!button) return;

      const id = button.closest('.card').dataset.id;
      const action = button.dataset.a;

      if (action === 'logs') return showConsole(id);

      if (action === 'del') {
        const server = state.servers.find((item) => item.id === id);
        if (!window.confirm('¿Eliminar "' + (server ? server.name : 'este servidor') + '" y sus archivos?')) return;
        try {
          await api('servers/' + id, 'DELETE');
          toast('Servidor eliminado', 'ok');
          refresh();
        } catch (error) {
          toast(error.message);
        }
        return;
      }

      button.disabled = true;
      try {
        await api('servers/' + id + '/' + action, 'POST');
        refresh();
      } catch (error) {
        toast(error.message);
        button.disabled = false;
      }
    };

    renderStats();
    refresh();
    startPolling();
  }

  function renderStats() {
    const host = $('#stats');
    if (!host) return;

    const stats = state.stats || {};
    const tiles = [
      { label: 'Servidores', value: stats.total ?? '—', hint: 'a tu nombre' },
      { label: 'Encendidos', value: stats.running ?? '—', hint: 'ahora mismo' },
      { label: 'Cupo del host', value: (stats.active ?? 0) + '/' + (stats.capacity ?? '—'), hint: 'bots activos' },
      { label: 'RAM por bot', value: (stats.ram ?? '—') + ' MB', hint: 'límite de memoria' },
    ];

    host.innerHTML = tiles
      .map(
        (tile) =>
          '<div class="stat"><span class="stat-label">' + esc(tile.label) + '</span><strong>' + esc(tile.value) + '</strong><span class="stat-hint">' + esc(tile.hint) + '</span></div>'
      )
      .join('');
  }

  function card(server) {
    const busy = server.status === 'instalando' || server.status === 'arrancando';
    const status = STATUS_LABEL[server.status] || server.status;

    return (
      '<article class="card" data-id="' + esc(server.id) + '">' +
      '<div class="card-head">' +
      '<span class="badge">' + esc((server.name || '?').trim().charAt(0).toUpperCase()) + '</span>' +
      '<div class="card-info"><h3>' + esc(server.name) + '</h3><p class="mono">' + esc(server.repo) + ' · ' + esc(server.main) + '</p></div>' +
      '<span class="pill ' + esc(server.status) + '"><i></i>' + esc(status) + '</span>' +
      '</div>' +
      '<div class="card-meta">' +
      '<span>Tiempo activo <b>' + esc(uptime(server.uptime)) + '</b></span>' +
      '<span>Reinicios <b>' + esc(server.restarts ?? 0) + '</b></span>' +
      (server.ownerName ? '<span>Dueño <b>' + esc(server.ownerName) + '</b></span>' : '') +
      '</div>' +
      '<div class="card-actions">' +
      '<button class="btn btn-sm btn-primary" data-a="start"' + (server.status === 'encendido' || busy ? ' disabled' : '') + '>' + ICON.play + 'Iniciar</button>' +
      '<button class="btn btn-sm" data-a="restart"' + (busy ? ' disabled' : '') + '>' + ICON.restart + 'Reiniciar</button>' +
      '<button class="btn btn-sm btn-ghost" data-a="stop"' + (server.status === 'encendido' ? '' : ' disabled') + '>' + ICON.stop + 'Detener</button>' +
      '<button class="btn btn-sm btn-ghost" data-a="logs">' + ICON.terminal + 'Consola</button>' +
      '<button class="btn btn-sm btn-danger" data-a="del" aria-label="Eliminar ' + esc(server.name) + '">' + ICON.trash + '</button>' +
      '</div>' +
      (busy ? '<div class="progress"><span></span></div>' : '') +
      '</article>'
    );
  }

  function renderCards() {
    const host = $('#cards');
    if (!host) return;

    if (!state.servers.length) {
      host.innerHTML = '<p class="empty"><strong>Aún no tienes servidores.</strong>Pulsa "Nuevo servidor" y pega el link de tu bot en GitHub.</p>';
      return;
    }

    const query = state.query.trim().toLowerCase();
    const list = state.servers.filter(
      (server) => !query || (server.name + ' ' + server.repo + ' ' + server.main).toLowerCase().includes(query)
    );

    host.innerHTML = list.length
      ? list.map(card).join('')
      : '<p class="empty"><strong>Sin resultados.</strong>Ningún servidor coincide con "' + esc(state.query) + '".</p>';
  }

  async function refresh(silent = true) {
    if (state.view !== 'home') return;
    try {
      const data = await api('servers');
      state.servers = data.servers || [];
      state.stats = data.stats || null;
      renderStats();
      renderCards();
    } catch (error) {
      if (!silent) toast(error.message);
      if (/sesión/i.test(error.message)) showAuth();
    }
  }

  function startPolling() {
    stopPolling();
    state.poll = setInterval(() => {
      if (!document.hidden) refresh();
    }, 3000);
  }

  function stopPolling() {
    if (state.poll) clearInterval(state.poll);
    state.poll = null;
  }

  function closeStream() {
    if (state.es) {
      state.es.close();
      state.es = null;
    }
  }

  /* ---------------- consola ---------------- */

  function showConsole(id) {
    const server = state.servers.find((item) => item.id === id);
    if (!server) return refresh(false);

    stopPolling();
    closeStream();
    state.view = 'console';

    const online = server.status === 'encendido';

    app.innerHTML =
      topbar() +
      '<main class="page">' +
      '<button class="link back" id="back" type="button">' + ICON.back + 'Volver a los servidores</button>' +
      '<div class="console-head">' +
      '<div><p class="eyebrow">Consola en vivo</p><h1>' + esc(server.name) + '</h1>' +
      '<p class="lead mono">' + esc(server.repo) + ' · ' + esc(server.main) + '</p></div>' +
      '<div class="console-tools">' +
      '<span class="live ' + (online ? 'on' : '') + '"><i></i>' + (online ? 'En vivo' : 'Sin conexión') + '</span>' +
      '<button class="btn btn-sm btn-ghost" id="clear">Limpiar</button>' +
      '</div></div>' +
      '<div class="terminal"><div class="term-bar"><span></span><span></span><span></span><p class="mono">' + esc(server.main) + '</p></div>' +
      '<pre id="log" tabindex="0" aria-live="polite">Conectando con el servidor…\n</pre></div>' +
      '<form class="send" id="send">' +
      '<input id="cmd" placeholder="Escribe lo que pida el bot, por ejemplo tu número o un código" autocomplete="off" autocapitalize="none" spellcheck="false">' +
      '<button class="btn btn-primary" type="submit">Enviar</button>' +
      '</form></main>';

    bindTopbar();
    $('#back').onclick = showHome;

    const term = $('#log');
    term.textContent = '';

    $('#clear').onclick = () => {
      term.textContent = '';
    };

    $('#send').onsubmit = async (event) => {
      event.preventDefault();
      const input = $('#cmd');
      const text = input.value.trim();
      if (!text) return;
      try {
        await api('servers/' + id + '/input', 'POST', { text });
        input.value = '';
      } catch (error) {
        toast(error.message);
      }
    };

    state.es = new EventSource('/api/servers/' + id + '/logs');

    state.es.onmessage = (event) => {
      if (!event.data) return;
      let line = event.data;
      try {
        line = JSON.parse(event.data);
      } catch {}

      const near = term.scrollTop + term.clientHeight >= term.scrollHeight - 40;
      term.textContent += line + '\n';

      if (term.textContent.length > 200000) {
        term.textContent = term.textContent.slice(-120000);
      }
      if (near) term.scrollTop = term.scrollHeight;
    };

    state.es.onerror = () => {
      const badge = $('.live');
      if (badge) {
        badge.classList.remove('on');
        badge.textContent = 'Reconectando…';
      }
    };
  }

  boot();
})();

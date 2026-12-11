'use strict';

// Rutas de la API.
const express = require('express');
const config = require('./config');
const store = require('./store');
const auth = require('./auth');
const manager = require('./manager');

const router = express.Router();
const db = store.db;

/* ---------- protección contra fuerza bruta ---------- */

const tries = new Map();
const ATTEMPT_LIMIT = 8;
const LOCK_MS = 5 * 60 * 1000;

function lockMinutes(key) {
  const entry = tries.get(key);
  if (!entry || !entry.until || entry.until <= Date.now()) return 0;
  return Math.ceil((entry.until - Date.now()) / 60000);
}

function noteFail(key) {
  const entry = tries.get(key) || { count: 0, until: 0 };
  entry.count += 1;
  if (entry.count >= ATTEMPT_LIMIT) {
    entry.count = 0;
    entry.until = Date.now() + LOCK_MS;
  }
  tries.set(key, entry);
}

/* ---------- ayudas ---------- */

const validUser = (value) => /^[a-z0-9_]{3,20}$/i.test(String(value || ''));
const githubRepo = /^https:\/\/(?:[\w-]+:[\w-]+@)?github\.com\/[\w.-]+\/[\w.-]+?(?:\.git)?$/i;
const entryFile = /^[\w][\w./-]*\.js$/;

const find = (user, id) => db.servers.find((server) => server.id === id && (user.admin || server.owner === user.id));

function view(server, user) {
  const info = manager.info(server.id);
  return {
    id: server.id,
    name: server.name,
    repo: String(server.repo).replace(/\/\/[^@/]+@/, '//***@'),
    main: server.main,
    status: info.status,
    step: info.step,
    uptime: info.uptime,
    restarts: info.restarts,
    ownerName: user.admin ? (db.users.find((u) => u.id === server.owner) || {}).user || '' : undefined,
  };
}

function statsFor(user) {
  const own = db.servers.filter((server) => user.admin || server.owner === user.id);
  return {
    total: own.length,
    running: own.filter((server) => manager.info(server.id).status === 'encendido').length,
    active: manager.active(),
    capacity: config.MAX_SERVERS,
    perUser: config.MAX_PER_USER,
    ram: config.RAM_MB,
  };
}

/* ---------- cuentas ---------- */

router.post('/register', (req, res) => {
  const { user, pass } = req.body || {};
  if (!config.OPEN_REG && db.users.length) return res.status(403).json({ error: 'El registro está cerrado' });
  if (!validUser(user) || String(pass || '').length < 6) {
    return res.status(400).json({ error: 'Usuario de 3 a 20 letras o números, y contraseña de 6 o más' });
  }
  if (db.users.some((item) => item.user.toLowerCase() === String(user).toLowerCase())) {
    return res.status(400).json({ error: 'Ese usuario ya existe' });
  }

  const salt = auth.rnd(8);
  const account = {
    id: auth.rnd(6),
    user: String(user),
    salt,
    pass: auth.hash(pass, salt),
    admin: db.users.length === 0,
    created: new Date().toISOString(),
  };
  db.users.push(account);
  auth.setSid(req, res, account.id);
  res.json({ ok: 1 });
});

router.post('/login', (req, res) => {
  const { user, pass } = req.body || {};
  const key = (req.ip || '') + '|' + String(user || '').toLowerCase();

  const wait = lockMinutes(key);
  if (wait) return res.status(429).json({ error: 'Demasiados intentos. Prueba en ' + wait + ' minutos.' });

  const account = db.users.find((item) => item.user.toLowerCase() === String(user || '').toLowerCase());
  if (!account || !auth.equal(auth.hash(pass || '', account.salt), account.pass)) {
    noteFail(key);
    return res.status(400).json({ error: 'Usuario o contraseña incorrectos' });
  }

  tries.delete(key);
  auth.setSid(req, res, account.id);
  res.json({ ok: 1 });
});

router.post('/logout', (req, res) => {
  delete db.sessions[auth.cookie(req, 'sid')];
  store.save();
  res.json({ ok: 1 });
});

router.get('/me', auth.requireAuth, (req, res) => {
  res.json({
    user: req.user.user,
    admin: Boolean(req.user.admin),
    limits: { servers: config.MAX_SERVERS, perUser: config.MAX_PER_USER, ram: config.RAM_MB },
  });
});

/* ---------- servidores ---------- */

router.get('/servers', auth.requireAuth, (req, res) => {
  const list = db.servers.filter((server) => req.user.admin || server.owner === req.user.id);
  res.json({ servers: list.map((server) => view(server, req.user)), stats: statsFor(req.user) });
});

router.post('/servers', auth.requireAuth, (req, res) => {
  const { name } = req.body || {};
  const repo = String((req.body || {}).repo || '').trim().replace(/\/+$/, '');
  const main = String((req.body || {}).main || '').trim();

  if (!githubRepo.test(repo)) return res.status(400).json({ error: 'El link debe ser de GitHub: https://github.com/usuario/repo' });
  if (!entryFile.test(main) || main.includes('..')) return res.status(400).json({ error: 'Archivo de inicio inválido, por ejemplo index.js' });

  if (!req.user.admin && db.servers.filter((server) => server.owner === req.user.id).length >= config.MAX_PER_USER) {
    return res.status(400).json({ error: 'Alcanzaste tu límite de servidores' });
  }

  const server = { id: auth.rnd(6), owner: req.user.id, name: String(name || 'Mi bot').slice(0, 30), repo, main };
  db.servers.push(server);
  store.save();
  res.json(view(server, req.user));
});

router.post('/servers/:id/input', auth.requireAuth, (req, res) => {
  const server = find(req.user, req.params.id);
  if (!server) return res.status(404).json({ error: 'No existe' });

  const text = String((req.body || {}).text || '').slice(0, 500);
  if (!text.trim()) return res.status(400).json({ error: 'El texto está vacío' });

  const out = manager.input(server.id, text);
  if (!out.ok) return res.status(400).json({ error: out.error });
  res.json({ ok: 1 });
});

router.post('/servers/:id/:action', auth.requireAuth, async (req, res) => {
  const server = find(req.user, req.params.id);
  if (!server) return res.status(404).json({ error: 'No existe' });

  const action = req.params.action;

  if (action === 'stop') {
    manager.stop(server.id);
    return res.json({ ok: 1 });
  }

  if (action !== 'start' && action !== 'restart') return res.status(400).json({ error: 'Acción inválida' });

  const status = manager.info(server.id).status;
  const busy = status === 'instalando' || status === 'arrancando';
  if (!busy && status !== 'encendido' && manager.active() >= config.MAX_SERVERS) {
    return res.status(429).json({ error: 'El host está lleno. Intenta más tarde.' });
  }

  // Responde al instante y trabaja en segundo plano: el panel no se queda esperando.
  if (action === 'start') manager.start(server);
  else manager.restart(server);
  res.json({ ok: 1 });
});

router.delete('/servers/:id', auth.requireAuth, (req, res) => {
  const server = find(req.user, req.params.id);
  if (!server) return res.status(404).json({ error: 'No existe' });

  manager.remove(server.id);
  db.servers = db.servers.filter((item) => item.id !== server.id);
  store.save();
  res.json({ ok: 1 });
});

/* ---------- consola en vivo (Server-Sent Events) ---------- */

router.get('/servers/:id/logs', auth.requireAuth, (req, res) => {
  const server = find(req.user, req.params.id);
  if (!server) return res.status(404).json({ error: 'No existe' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  res.write(':ok\n\n');
  manager.history(server.id).forEach((line) => res.write('data: ' + JSON.stringify(line) + '\n\n'));

  manager.subscribe(server.id, res);
  const keepAlive = setInterval(() => res.write(':ping\n\n'), 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    manager.unsubscribe(server.id, res);
  });
});

module.exports = router;

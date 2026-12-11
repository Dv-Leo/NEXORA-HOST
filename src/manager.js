'use strict';

// Ciclo de vida de los bots: clonar, instalar, arrancar, detener y registrar.
//
// Mejoras de velocidad:
// - La caché de npm es compartida por todos los bots.
// - Si package.json y package-lock.json no cambian, se omite npm install.
// - La actualización usa fetch + reset (más rápido y seguro que pull).
// - Las instalaciones no bloquean otras peticiones del panel.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const config = require('./config');
const store = require('./store');

const runtime = new Map();

function rt(id) {
  let r = runtime.get(id);
  if (!r) {
    r = {
      proc: null,
      busy: false,
      status: 'detenido',
      step: '',
      logs: [],
      clients: new Set(),
      startedAt: null,
      restarts: 0,
      stopping: false,
      killTimer: null,
    };
    runtime.set(id, r);
  }
  return r;
}

/* ---------------- consola ---------------- */

function send(r, line) {
  const message = 'data: ' + JSON.stringify(line) + '\n\n';
  for (const client of r.clients) {
    try {
      client.write(message);
    } catch {
      r.clients.delete(client);
    }
  }
}

function log(id, text) {
  const r = rt(id);
  const stamp = new Date().toTimeString().slice(0, 8);
  String(text)
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim())
    .forEach((line) => {
      const entry = stamp + '  ' + line.replace(/\s+$/, '');
      r.logs.push(entry);
      if (r.logs.length > config.LOG_LINES) r.logs.splice(0, r.logs.length - config.LOG_LINES);
      send(r, entry);
    });
}

function history(id) {
  return rt(id).logs.slice();
}

function subscribe(id, res) {
  rt(id).clients.add(res);
}

function unsubscribe(id, res) {
  rt(id).clients.delete(res);
}

/* ---------------- procesos ---------------- */

function run(id, cmd, args, cwd, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
    });
    child.stdout.on('data', (data) => log(id, data));
    child.stderr.on('data', (data) => log(id, data));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(cmd + ' terminó con código ' + code))));
  });
}

const npmEnv = () => ({
  npm_config_cache: config.NPM_CACHE,
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_progress: 'false',
  NODE_ENV: 'production',
});

const gitEnv = () => ({ GIT_TERMINAL_PROMPT: '0' });

// Firma de las dependencias: si no cambia, no se reinstala nada.
function fingerprint(dir) {
  const digest = crypto.createHash('sha256');
  for (const file of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json']) {
    try {
      digest.update(fs.readFileSync(path.join(dir, file)));
    } catch {
      digest.update(file + ':missing');
    }
  }
  digest.update(config.INSTALL_ARGS.join(' '));
  return digest.digest('hex');
}

async function installDeps(id, dir) {
  const modules = path.join(dir, 'node_modules');
  const stamp = path.join(dir, '.nexora-install.json');
  const key = fingerprint(dir);
  const fresh = !fs.existsSync(modules);

  let cached = null;
  try {
    cached = JSON.parse(fs.readFileSync(stamp, 'utf8'));
  } catch {}

  if (!fresh && cached && cached.key === key) {
    log(id, 'Dependencias sin cambios: se omite npm install.');
    return;
  }

  log(id, 'Instalando dependencias…');
  await run(id, 'npm', config.INSTALL_ARGS, dir, npmEnv());

  if (fresh) {
    // npm bloquea los scripts de instalación (por ejemplo better-sqlite3).
    log(id, 'Compilando módulos nativos, solo la primera vez…');
    await run(id, 'npm', ['approve-scripts', '--all'], dir, npmEnv()).catch(() => {});
    await run(id, 'npm', ['rebuild'], dir, npmEnv()).catch((error) => log(id, 'Aviso al compilar: ' + error.message));
  }

  fs.writeFileSync(stamp, JSON.stringify({ key, at: new Date().toISOString() }));
}

function launch(server, dir, r) {
  const child = spawn(process.execPath, ['--max-old-space-size=' + config.RAM_MB, server.main], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      NODE_ENV: 'production',
      FORCE_COLOR: '0',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  r.proc = child;
  r.status = 'encendido';
  r.step = '';
  r.startedAt = Date.now();

  child.stdin.on('error', () => {});
  child.stdout.on('data', (data) => log(server.id, data));
  child.stderr.on('data', (data) => log(server.id, data));

  child.on('error', (error) => {
    r.proc = null;
    r.status = 'error';
    r.startedAt = null;
    log(server.id, 'No se pudo arrancar: ' + error.message);
  });

  child.on('close', (code) => {
    if (r.proc !== child) return;
    r.proc = null;
    r.startedAt = null;
    clearTimeout(r.killTimer);
    r.status = r.stopping || code === 0 ? 'detenido' : 'error';
    log(server.id, 'Proceso terminado (código ' + code + ')');
    r.stopping = false;
  });
}

/* ---------------- API del gestor ---------------- */

const active = () => [...runtime.values()].filter((r) => r.proc || r.busy).length;

function info(id) {
  const r = rt(id);
  return {
    status: r.status,
    step: r.step,
    uptime: r.startedAt ? Math.floor((Date.now() - r.startedAt) / 1000) : 0,
    restarts: r.restarts,
  };
}

async function start(server) {
  const r = rt(server.id);
  if (r.proc || r.busy) return { ok: false, error: 'Este servidor ya está activo' };

  r.busy = true;
  r.stopping = false;
  r.status = 'instalando';
  r.step = 'preparando';

  const dir = path.join(store.SERVERS_DIR, server.id);
  const began = Date.now();
  log(server.id, 'Preparando ' + server.name + '…');

  try {
    fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(path.join(dir, '.git'))) {
      r.step = 'actualizando';
      log(server.id, 'Buscando cambios en GitHub…');
      await run(server.id, 'git', ['fetch', '--depth', '1', '--quiet', 'origin'], dir, gitEnv()).catch((error) =>
        log(server.id, 'Aviso al actualizar: ' + error.message)
      );
      await run(server.id, 'git', ['reset', '--hard', '--quiet', 'FETCH_HEAD'], dir, gitEnv()).catch((error) =>
        log(server.id, 'Aviso al aplicar cambios: ' + error.message)
      );
    } else {
      r.step = 'clonando';
      log(server.id, 'Clonando el repositorio…');
      await run(server.id, 'git', ['clone', '--depth', '1', '--single-branch', '--quiet', server.repo, '.'], dir, gitEnv());
    }

    if (!fs.existsSync(path.join(dir, server.main))) throw new Error('No existe el archivo de inicio ' + server.main);

    r.step = 'instalando';
    await installDeps(server.id, dir);

    r.busy = false;
    launch(server, dir, r);
    log(server.id, 'Arrancado en ' + ((Date.now() - began) / 1000).toFixed(1) + ' s.');
    return { ok: true };
  } catch (error) {
    r.busy = false;
    r.status = 'error';
    r.step = '';
    log(server.id, 'Error: ' + error.message);
    return { ok: false, error: error.message };
  }
}

function stop(id) {
  const r = rt(id);
  const child = r.proc;
  if (!child) {
    if (!r.busy) r.status = 'detenido';
    return;
  }

  r.stopping = true;
  log(id, 'Deteniendo…');
  child.kill('SIGTERM');

  clearTimeout(r.killTimer);
  r.killTimer = setTimeout(() => {
    if (child.exitCode === null) {
      log(id, 'El proceso no respondió: se cierra a la fuerza.');
      child.kill('SIGKILL');
    }
  }, 5000);
  if (r.killTimer.unref) r.killTimer.unref();
}

async function restart(server) {
  const r = rt(server.id);
  if (r.busy) return { ok: false, error: 'El servidor está ocupado, espera un momento' };

  if (r.proc) {
    stop(server.id);
    for (let i = 0; i < 100 && r.proc; i++) await new Promise((done) => setTimeout(done, 100));
    if (r.proc) return { ok: false, error: 'El proceso no se detuvo' };
  }

  r.restarts += 1;
  return start(server);
}

function input(id, text) {
  const r = rt(id);
  if (!r.proc || !r.proc.stdin.writable) return { ok: false, error: 'El servidor está apagado' };
  log(id, '> ' + text);
  r.proc.stdin.write(text + '\n');
  return { ok: true };
}

function remove(id) {
  stop(id);
  setTimeout(() => {
    fs.rmSync(path.join(store.SERVERS_DIR, id), { recursive: true, force: true });
    runtime.delete(id);
  }, 1500).unref?.();
}

function stopAll() {
  for (const id of runtime.keys()) {
    const r = rt(id);
    if (r.proc) r.proc.kill('SIGKILL');
  }
}

module.exports = {
  start,
  stop,
  restart,
  remove,
  stopAll,
  input,
  info,
  active,
  history,
  subscribe,
  unsubscribe,
  log,
};

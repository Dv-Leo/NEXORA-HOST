const express = require('express'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const { spawn } = require('child_process');

// Configuración (se cambia con variables de entorno)
const PORT = +process.env.PORT || 3000;
const MAX_SERVERS = +process.env.MAX_SERVERS || 3;      // bots encendidos a la vez
const MAX_PER_USER = +process.env.MAX_PER_USER || 1;    // servidores por cliente
const RAM = +process.env.RAM_MB || 200;                 // MB de RAM por bot
const OPEN_REG = process.env.OPEN_REGISTRATION !== 'false';

const DATA = path.join(__dirname, 'data'), DB = path.join(DATA, 'db.json'), SRV = path.join(DATA, 'servers');
fs.mkdirSync(SRV, { recursive: true });
let db = { users: [], sessions: {}, servers: [] };
try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
const save = () => fs.writeFileSync(DB, JSON.stringify(db));
const rnd = n => crypto.randomBytes(n).toString('hex');
const hash = (p, s) => crypto.scryptSync(String(p), s, 32).toString('hex');

// Estado en memoria de cada servidor
const RT = {};
const rt = id => RT[id] || (RT[id] = { proc: null, busy: false, status: 'detenido', logs: [], clients: new Set(), crashes: 0, stopping: false });
const active = () => Object.values(RT).filter(r => r.proc || r.busy).length;

function log(id, txt) {
  const r = rt(id);
  String(txt).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/).filter(Boolean).forEach(l => {
    r.logs.push(l); if (r.logs.length > 300) r.logs.shift();
    r.clients.forEach(c => c.write('data: ' + JSON.stringify(l) + '\n\n'));
  });
}

function sh(id, cmd, args, cwd) {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    p.stdout.on('data', d => log(id, d)); p.stderr.on('data', d => log(id, d));
    p.on('error', fail);
    p.on('close', c => c === 0 ? ok() : fail(new Error(cmd + ' terminó con código ' + c)));
  });
}

async function start(s) {
  const r = rt(s.id);
  if (r.proc || r.busy) return;
  r.busy = true; r.status = 'instalando';
  const dir = path.join(SRV, s.id); fs.mkdirSync(dir, { recursive: true });
  try {
    if (fs.existsSync(path.join(dir, '.git'))) {
      await sh(s.id, 'git', ['checkout', '--', 'package.json', 'package-lock.json'], dir).catch(() => {});
      await sh(s.id, 'git', ['pull'], dir).catch(() => {});
    } else await sh(s.id, 'git', ['clone', '--depth', '1', s.repo, '.'], dir);
    if (!fs.existsSync(path.join(dir, s.main))) throw new Error('No existe el archivo ' + s.main);
    const first = !fs.existsSync(path.join(dir, 'node_modules'));
    await sh(s.id, 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], dir);
    if (first) {
      // npm 12 bloquea los scripts de instalación (por ejemplo better-sqlite3): se aprueban y se construyen una vez
      log(s.id, 'Construyendo módulos nativos, esto puede tardar unos minutos...');
      await sh(s.id, 'npm', ['approve-scripts', '--all'], dir).catch(() => {});
      await sh(s.id, 'npm', ['rebuild'], dir).catch(e => log(s.id, 'Aviso al construir: ' + e.message));
    }
  } catch (e) { r.busy = false; r.status = 'error'; log(s.id, 'Error: ' + e.message); return; }
  r.busy = false; r.status = 'encendido';
  const t0 = Date.now();
  const p = spawn(process.execPath, ['--max-old-space-size=' + RAM, '--max-semi-space-size=16', s.main], {
    cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, FORCE_COLOR: '0', UV_THREADPOOL_SIZE: '8' }
  });
  r.proc = p;
  p.stdin.on('error', () => {});
  p.stdout.on('data', d => log(s.id, d)); p.stderr.on('data', d => log(s.id, d));
  p.on('error', e => { r.proc = null; r.status = 'error'; log(s.id, 'Error: ' + e.message); });
  p.on('close', c => {
    r.proc = null; r.status = 'detenido'; log(s.id, 'Proceso terminado (código ' + c + ')');
    const byUser = r.stopping; r.stopping = false;
    if (Date.now() - t0 > 60000) r.crashes = 0;
    // Si se cayó solo, se reinicia (máximo 5 veces seguidas)
    if (!byUser && c !== 0 && r.crashes < 5 && db.servers.some(x => x.id === s.id)) {
      r.crashes++; log(s.id, 'Reinicio automático ' + r.crashes + ' de 5...');
      setTimeout(() => start(s), 3000);
    }
  });
}

function stop(id) {
  const p = rt(id).proc;
  if (p) { rt(id).stopping = true; p.kill('SIGTERM'); setTimeout(() => p.exitCode === null && p.kill('SIGKILL'), 5000); }
}

async function restart(s) {
  const r = rt(s.id); stop(s.id);
  for (let i = 0; i < 70 && r.proc; i++) await new Promise(z => setTimeout(z, 100));
  start(s);
}

// Sesiones
const app = express(); app.use(express.json());
const cookie = (req, n) => ((req.headers.cookie || '').split('; ').find(c => c.startsWith(n + '=')) || '').slice(n.length + 1);
function auth(req, res, next) {
  const u = db.users.find(x => x.id === db.sessions[cookie(req, 'sid')]);
  if (!u) return res.status(401).json({ error: 'No has iniciado sesión' });
  req.user = u; next();
}
function setSid(req, res, uid) {
  const t = rnd(24); db.sessions[t] = uid; save();
  res.setHeader('Set-Cookie', 'sid=' + t + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000' + (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''));
}

app.post('/api/register', (req, res) => {
  const { user, pass } = req.body || {};
  if (!OPEN_REG && db.users.length) return res.status(403).json({ error: 'El registro está cerrado' });
  if (!/^[a-z0-9_]{3,20}$/i.test(user || '') || String(pass || '').length < 6)
    return res.status(400).json({ error: 'Usuario de 3 a 20 letras o números, y contraseña de 6 o más' });
  if (db.users.some(u => u.user.toLowerCase() === user.toLowerCase())) return res.status(400).json({ error: 'Ese usuario ya existe' });
  const salt = rnd(8), u = { id: rnd(6), user, salt, pass: hash(pass, salt), admin: !db.users.length };
  db.users.push(u); setSid(req, res, u.id); res.json({ ok: 1 });
});
app.post('/api/login', (req, res) => {
  const { user, pass } = req.body || {};
  const u = db.users.find(x => x.user.toLowerCase() === String(user || '').toLowerCase());
  if (!u || hash(pass || '', u.salt) !== u.pass) return res.status(400).json({ error: 'Usuario o contraseña incorrectos' });
  setSid(req, res, u.id); res.json({ ok: 1 });
});
app.post('/api/logout', (req, res) => { delete db.sessions[cookie(req, 'sid')]; save(); res.json({ ok: 1 }); });
app.get('/api/me', auth, (req, res) => res.json({ user: req.user.user, admin: req.user.admin, max: MAX_SERVERS, ram: RAM }));

// Servidores
const mine = (u, id) => db.servers.find(s => s.id === id && (u.admin || s.owner === u.id));
const view = s => ({ id: s.id, name: s.name, repo: s.repo.replace(/\/\/[^@/]+@/, '//***@'), main: s.main, status: rt(s.id).status });

app.get('/api/servers', auth, (req, res) => res.json(db.servers.filter(s => req.user.admin || s.owner === req.user.id).map(view)));

app.post('/api/servers', auth, (req, res) => {
  const { name, repo, main } = req.body || {};
  if (!/^https:\/\/([\w-]+(:[\w-]+)?@)?github\.com\/[\w.-]+\/[\w.-]+$/.test(repo || ''))
    return res.status(400).json({ error: 'El link debe ser de GitHub: https://github.com/usuario/repo' });
  if (!/^[\w][\w./-]*\.js$/.test(main || '') || main.includes('..'))
    return res.status(400).json({ error: 'Archivo de inicio inválido, por ejemplo index.js' });
  if (!req.user.admin && db.servers.filter(s => s.owner === req.user.id).length >= MAX_PER_USER)
    return res.status(400).json({ error: 'Alcanzaste tu límite de servidores' });
  const s = { id: rnd(6), owner: req.user.id, name: String(name || 'Mi bot').slice(0, 30), repo, main };
  db.servers.push(s); save(); res.json(view(s));
});

app.post('/api/servers/:id/input', auth, (req, res) => {
  const s = mine(req.user, req.params.id); if (!s) return res.status(404).json({ error: 'No existe' });
  const r = rt(s.id);
  if (!r.proc) return res.status(400).json({ error: 'El servidor está apagado' });
  const t = String((req.body || {}).text || '').slice(0, 500);
  log(s.id, '> ' + t); r.proc.stdin.write(t + '\n'); res.json({ ok: 1 });
});

app.post('/api/servers/:id/:act', auth, (req, res) => {
  const s = mine(req.user, req.params.id); if (!s) return res.status(404).json({ error: 'No existe' });
  const a = req.params.act, r = rt(s.id);
  if (a === 'stop') stop(s.id);
  else if (a === 'start' || a === 'restart') {
    if (!r.proc && !r.busy && active() >= MAX_SERVERS) return res.status(429).json({ error: 'El host está lleno, intenta más tarde' });
    a === 'start' ? start(s) : restart(s);
  } else return res.status(400).json({ error: 'Acción inválida' });
  res.json({ ok: 1 });
});

app.delete('/api/servers/:id', auth, (req, res) => {
  const s = mine(req.user, req.params.id); if (!s) return res.status(404).json({ error: 'No existe' });
  stop(s.id);
  setTimeout(() => { fs.rmSync(path.join(SRV, s.id), { recursive: true, force: true }); delete RT[s.id]; }, 1500);
  db.servers = db.servers.filter(x => x.id !== s.id); save(); res.json({ ok: 1 });
});

// Consola en vivo (Server-Sent Events)
app.get('/api/servers/:id/logs', auth, (req, res) => {
  const s = mine(req.user, req.params.id); if (!s) return res.sendStatus(404);
  const r = rt(s.id);
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(':ok\n\n');
  r.logs.forEach(l => res.write('data: ' + JSON.stringify(l) + '\n\n'));
  r.clients.add(res);
  const ka = setInterval(() => res.write(':\n\n'), 20000);
  req.on('close', () => { clearInterval(ka); r.clients.delete(res); });
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'panel.html')));
app.listen(PORT, () => console.log('Panel listo en http://localhost:' + PORT));

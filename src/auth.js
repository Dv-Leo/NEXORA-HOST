'use strict';

// Contraseñas con scrypt y sesiones por cookie HttpOnly.
const crypto = require('crypto');
const store = require('./store');

const MAX_SESSIONS_PER_USER = 5;

const rnd = (bytes) => crypto.randomBytes(bytes).toString('hex');
const hash = (password, salt) => crypto.scryptSync(String(password), String(salt), 32).toString('hex');

// Comparación en tiempo constante.
function equal(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function cookie(req, name) {
  const raw = req.headers.cookie || '';
  const hit = raw.split(';').map((part) => part.trim()).find((part) => part.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : '';
}

function setSid(req, res, userId) {
  const sessions = store.db.sessions;
  const own = Object.keys(sessions).filter((token) => sessions[token] === userId);
  // Limita cuántas sesiones guarda una cuenta.
  while (own.length >= MAX_SESSIONS_PER_USER) delete sessions[own.shift()];

  const token = rnd(24);
  sessions[token] = userId;
  store.save();

  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
}

function currentUser(req) {
  const userId = store.db.sessions[cookie(req, 'sid')];
  if (!userId) return null;
  return store.db.users.find((user) => user.id === userId) || null;
}

function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'No has iniciado sesión' });
  req.user = user;
  next();
}

module.exports = { rnd, hash, equal, cookie, setSid, currentUser, requireAuth };

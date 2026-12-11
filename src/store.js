'use strict';

// Base de datos en archivo JSON. Se escribe de forma atómica
// (archivo temporal + rename) y con agrupación para no tocar el disco
// en cada petición.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const SERVERS_DIR = path.join(config.DATA_DIR, 'servers');
const FILE = path.join(config.DATA_DIR, 'db.json');

fs.mkdirSync(SERVERS_DIR, { recursive: true });

const empty = () => ({ users: [], sessions: {}, servers: [] });

function read() {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    return empty();
  }
}

const db = read();
let timer = null;

function write() {
  const tmp = FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, FILE);
  } catch (error) {
    console.error('No se pudo guardar la base:', error.message);
  }
}

// Agrupa varias escrituras en una sola.
function save() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    write();
  }, 250);
  if (timer.unref) timer.unref();
}

function flush() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  write();
}

module.exports = { db, save, flush, SERVERS_DIR, FILE };

'use strict';

// Configuración central. Todo se puede cambiar con variables de entorno.
const path = require('path');

const ROOT = path.join(__dirname, '..');

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

module.exports = {
  ROOT,
  DATA_DIR: path.join(ROOT, 'data'),
  PORT: num(process.env.PORT, 3000),

  // Límites del host
  MAX_SERVERS: num(process.env.MAX_SERVERS, 5),   // bots encendidos a la vez
  MAX_PER_USER: num(process.env.MAX_PER_USER, 2), // servidores por cliente
  RAM_MB: num(process.env.RAM_MB, 256),           // MB de heap por bot

  // Panel
  LOG_LINES: num(process.env.LOG_LINES, 500),
  OPEN_REG: process.env.OPEN_REGISTRATION !== 'false',

  // npm: sin auditoría, sin fondos, con caché compartida y salida corta.
  // Menos trabajo por instalación = arranques más rápidos.
  INSTALL_ARGS: ['install', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline', '--no-progress', '--loglevel=error'],
  NPM_CACHE: path.join(ROOT, 'data', '.npm-cache'),
};

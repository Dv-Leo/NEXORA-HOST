'use strict';

// Nexora Host: panel para alojar y controlar bots de WhatsApp en Node.js.
const express = require('express');
const path = require('path');
const config = require('./src/config');
const store = require('./src/store');
const manager = require('./src/manager');
const routes = require('./src/routes');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '64kb' }));

const PUBLIC_DIR = path.join(config.ROOT, 'public');

app.use(
  express.static(PUBLIC_DIR, {
    index: false,
    etag: true,
    maxAge: '1h',
    setHeaders(res, file) {
      if (/\.(html|css|js)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('/health', (req, res) => res.json({ ok: true, uptime: Math.round(process.uptime()) }));

app.use('/api', routes);

app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

app.use((req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

app.use((error, req, res, next) => {
  console.error('Error en la petición:', error.message);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'Error interno del servidor' });
});

const server = app.listen(config.PORT, () => {
  console.log('Nexora Host listo en http://localhost:' + config.PORT);
  console.log('Cupo: ' + config.MAX_SERVERS + ' bots, ' + config.MAX_PER_USER + ' por usuario, ' + config.RAM_MB + ' MB por bot.');
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log('Cerrando por ' + signal + '…');
  manager.stopAll();
  server.close(() => {
    store.flush();
    process.exit(0);
  });
  setTimeout(() => {
    store.flush();
    process.exit(0);
  }, 3500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => console.error('Error no controlado:', error));
process.on('unhandledRejection', (error) => console.error('Promesa rechazada:', error));

'use strict';

const express = require('express');
const path = require('path');
const system = require('./system');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', require('./routes/api'));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  return app;
}

// Exported as a launcher so bin/devtrack.js can start it; also runnable directly.
function startServer(port = process.env.DEVTRACK_PORT || 7700, cb) {
  const srv = createApp().listen(port, () => {
    const addr = srv.address();
    if (addr && addr.port) system.setCurrentPort(addr.port);
    if (cb) cb();
  });
  return srv;
}

if (require.main === module) {
  const port = process.env.DEVTRACK_PORT || 7700;
  startServer(port, () => console.log('devtrack listening on http://localhost:' + port));
}

module.exports = startServer;
module.exports.createApp = createApp;

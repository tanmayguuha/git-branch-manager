'use strict';

const express = require('express');
const path = require('path');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', require('./routes/api'));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  return app;
}

// Exported as a launcher so bin/devtrack.js can start it; also runnable directly.
function startServer(port = process.env.DEVTRACK_PORT || 7700, cb) {
  return createApp().listen(port, cb);
}

if (require.main === module) {
  startServer(7700, () => console.log('devtrack listening on http://localhost:7700'));
}

module.exports = startServer;
module.exports.createApp = createApp;

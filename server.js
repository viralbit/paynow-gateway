'use strict';

const config = require('./src/config');
const { createApp } = require('./src/app');

const app = createApp();

// Bind to 0.0.0.0 so Render's port scanner and reverse proxy can reach the server.
const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`Paynow backend listening on http://0.0.0.0:${config.port} (${config.env})`);
  if (!config.isPaynowConfigured()) {
    console.warn(
      'Warning: Paynow environment variables are incomplete. Set PAYNOW_INTEGRATION_ID, PAYNOW_INTEGRATION_KEY, PAYNOW_RESULT_URL, and PAYNOW_RETURN_URL.'
    );
  }
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down gracefully...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

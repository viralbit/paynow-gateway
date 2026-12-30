'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const { createTransactionStore } = require('./store');
const { createPaymentsRouter } = require('./routes/payments');

function createApp(options = {}) {
  const store = options.store || createTransactionStore();
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: config.corsOrigin,
    })
  );

  // NOTE: Do NOT mount express.urlencoded() globally before /api/payments/result,
  // because Paynow's webhook handler parses the raw form body to preserve key order
  // for SHA-512 hash verification.
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'paynow-backend',
      paynowConfigured: config.isPaynowConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/', (_req, res) => {
    res.json({
      service: 'Paynow Zimbabwe Backend',
      status: 'running',
      endpoints: {
        health: 'GET /health',
        initiateWebPayment: 'POST /api/payments/web',
        initiateMobilePayment: 'POST /api/payments/mobile',
        checkStatus: 'GET /api/payments/:reference/status',
        webhook: 'POST /api/payments/result',
        returnUrl: 'GET /api/payments/return',
        listPayments: 'GET /api/payments',
      },
    });
  });

  app.use(
    '/api/payments',
    createPaymentsRouter({
      store,
      getClient: options.getClient,
      pollUrl: options.pollUrl,
    })
  );

  // 404 handler
  app.use((req, res) => {
    res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
  });

  // Central error handler
  app.use((err, _req, res, _next) => {
    const status = err.statusCode || 500;
    if (status >= 500) {
      console.error('[paynow-backend]', err);
    }
    res.status(status).json({
      error: status >= 500 && config.env === 'production'
        ? 'Internal server error'
        : err.message || 'Internal server error',
    });
  });

  app.locals.store = store;
  return app;
}

module.exports = { createApp };

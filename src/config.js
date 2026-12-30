'use strict';

require('dotenv').config();

const parseOrigins = (raw) => {
  if (!raw || raw.trim() === '*') return '*';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};

const config = {
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 3000,
  corsOrigin: parseOrigins(process.env.CORS_ORIGIN || '*'),
  apiKey: process.env.API_KEY ? process.env.API_KEY.trim() : null,
  frontendReturnUrl: process.env.FRONTEND_RETURN_URL
    ? process.env.FRONTEND_RETURN_URL.trim()
    : null,
  paynow: {
    integrationId: (process.env.PAYNOW_INTEGRATION_ID || '').trim(),
    integrationKey: (process.env.PAYNOW_INTEGRATION_KEY || '').trim(),
    resultUrl: (process.env.PAYNOW_RESULT_URL || '').trim(),
    returnUrl: (process.env.PAYNOW_RETURN_URL || '').trim(),
  },
};

config.isPaynowConfigured = () =>
  Boolean(
    config.paynow.integrationId &&
      config.paynow.integrationKey &&
      config.paynow.resultUrl &&
      config.paynow.returnUrl
  );

module.exports = config;

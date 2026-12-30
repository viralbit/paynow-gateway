'use strict';

const crypto = require('crypto');
const { Paynow } = require('paynow');
const config = require('./config');

const TERMINAL_STATUSES = new Set([
  'paid',
  'awaiting delivery',
  'delivered',
  'cancelled',
  'failed',
  'disputed',
  'refunded',
]);

const MOBILE_METHODS = new Set([
  'ecocash',
  'onemoney',
  'innbucks',
  'omari',
  'telecash',
]);

/**
 * Instantiate the official Paynow SDK client.
 * Throws a clear error with status 503 if credentials/URLs are missing.
 */
function createPaynowClient(overrides = {}) {
  const integrationId = overrides.integrationId ?? config.paynow.integrationId;
  const integrationKey = overrides.integrationKey ?? config.paynow.integrationKey;
  const resultUrl = overrides.resultUrl ?? config.paynow.resultUrl;
  const returnUrl = overrides.returnUrl ?? config.paynow.returnUrl;

  if (!integrationId || !integrationKey) {
    const err = new Error(
      'Paynow credentials are not configured. Set PAYNOW_INTEGRATION_ID and PAYNOW_INTEGRATION_KEY.'
    );
    err.statusCode = 503;
    throw err;
  }

  return new Paynow(integrationId, integrationKey, resultUrl, returnUrl);
}

/**
 * Compute Paynow SHA-512 hash over key/value pairs in insertion order,
 * excluding the "hash" key, appending lowercase integration key.
 */
function computePaynowHash(values, integrationKey) {
  let payload = '';
  for (const key of Object.keys(values)) {
    if (key.toLowerCase() !== 'hash') {
      payload += values[key];
    }
  }
  payload += String(integrationKey).toLowerCase();
  return crypto.createHash('sha512').update(payload, 'utf8').digest('hex').toUpperCase();
}

/**
 * Constant-time SHA-512 hash verification for Paynow responses and webhooks.
 */
function verifyPaynowHash(values, integrationKey) {
  if (!values || typeof values !== 'object' || !integrationKey) {
    return false;
  }

  const hashKey = Object.keys(values).find((k) => k.toLowerCase() === 'hash');
  if (!hashKey || typeof values[hashKey] !== 'string' || !values[hashKey]) {
    return false;
  }

  const expected = computePaynowHash(values, integrationKey);
  const received = values[hashKey].trim().toUpperCase();

  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/**
 * Parse a URL-encoded Paynow query string while preserving parameter order.
 */
function parsePaynowQuery(rawBody) {
  const result = {};
  if (typeof rawBody !== 'string' || !rawBody.trim()) {
    return result;
  }

  const trimmed = rawBody.startsWith('?') ? rawBody.slice(1) : rawBody;
  for (const pair of trimmed.split('&')) {
    if (!pair) continue;
    const eqIndex = pair.indexOf('=');
    const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
    const rawValue = eqIndex === -1 ? '' : pair.slice(eqIndex + 1);
    const key = decodePaynowValue(rawKey);
    const value = decodePaynowValue(rawValue);
    result[key] = value;
  }
  return result;
}

function decodePaynowValue(val) {
  return decodeURIComponent(
    String(val)
      .replace(/%(?![\da-f]{2})/gi, '%25')
      .replace(/\+/g, '%20')
  );
}

/**
 * Normalize and verify a Paynow status update payload (raw query string or parsed object).
 * Preserves full status fields (reference, amount, paynowReference, pollUrl, status).
 */
function parseAndVerifyStatusUpdate(input, integrationKey = config.paynow.integrationKey) {
  const fields = typeof input === 'string' ? parsePaynowQuery(input) : input;

  if (!fields || Object.keys(fields).length === 0) {
    const err = new Error('Empty status update payload');
    err.statusCode = 400;
    throw err;
  }

  if (!verifyPaynowHash(fields, integrationKey)) {
    const err = new Error('Invalid Paynow hash signature');
    err.statusCode = 400;
    throw err;
  }

  const status = String(fields.status || '').trim();
  if (status.toLowerCase() === 'error') {
    return {
      ok: false,
      error: fields.error || 'Unknown Paynow error',
    };
  }

  return {
    ok: true,
    reference: fields.reference || null,
    amount: fields.amount ? Number(fields.amount) : null,
    paynowReference: fields.paynowreference || null,
    pollUrl: fields.pollurl || null,
    status: status.toLowerCase(),
    rawStatus: status,
    paid: ['paid', 'awaiting delivery', 'delivered'].includes(status.toLowerCase()),
  };
}

/**
 * Poll a Paynow pollUrl directly using native fetch so we retain
 * reference, amount, and paynowreference (the SDK's pollTransaction drops them).
 */
async function pollPaynowUrl(pollUrl, integrationKey = config.paynow.integrationKey) {
  const parsedUrl = new URL(pollUrl);
  const host = parsedUrl.hostname.toLowerCase();
  if (parsedUrl.protocol !== 'https:' || (host !== 'paynow.co.zw' && !host.endsWith('.paynow.co.zw'))) {
    const err = new Error('Refusing to poll a non-Paynow URL');
    err.statusCode = 400;
    throw err;
  }

  const response = await fetch(pollUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  if (!response.ok) {
    const err = new Error(`Paynow poll request failed with status ${response.status}`);
    err.statusCode = 502;
    throw err;
  }

  const rawBody = await response.text();
  return parseAndVerifyStatusUpdate(rawBody, integrationKey);
}

/**
 * Build a Paynow Payment object from validated items.
 */
function buildPayment(client, { reference, email, items }) {
  const payment = client.createPayment(reference, email);
  for (const item of items) {
    payment.add(item.title, item.amount, item.quantity);
  }
  return payment;
}

/**
 * Normalize Zimbabwean mobile numbers to local 07xxxxxxxx format expected by Paynow.
 * Accepts 0771234567, 263771234567, +263771234567, 771234567.
 */
function normalizeZimbabwePhone(input) {
  const cleaned = String(input || '').replace(/[\s\-()]/g, '');
  if (/^\+263(7\d{8})$/.test(cleaned)) {
    return '0' + cleaned.slice(4);
  }
  if (/^263(7\d{8})$/.test(cleaned)) {
    return '0' + cleaned.slice(3);
  }
  if (/^07\d{8}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^7\d{8}$/.test(cleaned)) {
    return '0' + cleaned;
  }
  return null;
}

module.exports = {
  TERMINAL_STATUSES,
  MOBILE_METHODS,
  createPaynowClient,
  computePaynowHash,
  verifyPaynowHash,
  parsePaynowQuery,
  parseAndVerifyStatusUpdate,
  pollPaynowUrl,
  buildPayment,
  normalizeZimbabwePhone,
};

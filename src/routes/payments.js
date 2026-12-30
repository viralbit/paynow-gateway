'use strict';

const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const {
  TERMINAL_STATUSES,
  MOBILE_METHODS,
  createPaynowClient,
  buildPayment,
  parseAndVerifyStatusUpdate,
  pollPaynowUrl,
  normalizeZimbabwePhone,
} = require('../paynowClient');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function generateReference() {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PAY-${stamp}-${rand}`;
}

function normalizeItems(body) {
  if (Array.isArray(body.items) && body.items.length > 0) {
    const items = [];
    for (const raw of body.items) {
      const title = String(raw?.title || '').trim();
      const amount = Number(raw?.amount);
      const quantity = raw?.quantity === undefined ? 1 : Number(raw.quantity);
      if (!title) {
        return { error: 'Each item must have a non-empty title.' };
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        return { error: `Invalid amount for item "${title}". Must be > 0.` };
      }
      if (!Number.isInteger(quantity) || quantity <= 0) {
        return { error: `Invalid quantity for item "${title}". Must be a positive integer.` };
      }
      items.push({ title, amount, quantity });
    }
    return { items };
  }

  const amount = Number(body.amount);
  if (Number.isFinite(amount) && amount > 0) {
    const title = String(body.description || body.title || 'Payment').trim() || 'Payment';
    return { items: [{ title, amount, quantity: 1 }] };
  }

  return { error: 'Provide either a positive "amount" or a non-empty "items" array.' };
}

function calculateTotal(items) {
  const total = items.reduce((sum, item) => sum + item.amount * item.quantity, 0);
  return Math.round(total * 100) / 100;
}

function requireApiKey(req, res, next) {
  if (!config.apiKey) return next();
  const provided = String(req.get('x-api-key') || '');
  const expectedBuf = Buffer.from(config.apiKey, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing x-api-key header.' });
  }
  return next();
}

function createPaymentsRouter({ store, getClient = createPaynowClient, pollUrl = pollPaynowUrl }) {
  const router = express.Router();

  /**
   * POST /api/payments/web
   * Initiate a standard Paynow web redirect transaction.
   */
  router.post('/web', requireApiKey, async (req, res, next) => {
    try {
      const body = req.body || {};
      const { items, error: itemsError } = normalizeItems(body);
      if (itemsError) {
        return res.status(400).json({ error: itemsError });
      }

      const email = body.email ? String(body.email).trim() : undefined;
      if (email && !EMAIL_REGEX.test(email)) {
        return res.status(400).json({ error: 'Invalid email address.' });
      }

      const reference = String(body.reference || generateReference()).trim();
      const total = calculateTotal(items);

      const client = getClient();
      const payment = buildPayment(client, { reference, email, items });
      const response = await client.send(payment);

      if (!response) {
        return res.status(502).json({
          error: 'Could not reach Paynow to initiate payment. Please try again.',
        });
      }

      if (!response.success) {
        return res.status(400).json({
          error: response.error || 'Paynow rejected the payment request.',
        });
      }

      const tx = store.save({
        reference,
        type: 'web',
        method: 'web',
        amount: total,
        email: email || null,
        items,
        status: 'sent',
        paid: false,
        pollUrl: response.pollUrl,
        redirectUrl: response.redirectUrl || null,
        paynowReference: null,
      });

      return res.status(201).json({
        reference: tx.reference,
        amount: tx.amount,
        status: tx.status,
        redirectUrl: tx.redirectUrl,
        pollUrl: tx.pollUrl,
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * POST /api/payments/mobile
   * Initiate an Express Checkout mobile money payment (ecocash, onemoney, innbucks, omari, telecash).
   */
  router.post('/mobile', requireApiKey, async (req, res, next) => {
    try {
      const body = req.body || {};
      const { items, error: itemsError } = normalizeItems(body);
      if (itemsError) {
        return res.status(400).json({ error: itemsError });
      }

      const email = String(body.email || '').trim();
      if (!EMAIL_REGEX.test(email)) {
        return res.status(400).json({
          error: 'A valid "email" address is required for Paynow mobile payments.',
        });
      }

      const method = String(body.method || 'ecocash').trim().toLowerCase();
      if (!MOBILE_METHODS.has(method)) {
        return res.status(400).json({
          error: `Unsupported mobile payment method "${method}". Use one of: ${Array.from(MOBILE_METHODS).join(', ')}.`,
        });
      }

      const phone = normalizeZimbabwePhone(body.phone);
      if (!phone) {
        return res.status(400).json({
          error: 'Invalid Zimbabwe mobile number. Use format 0771234567 or +263771234567.',
        });
      }

      const reference = String(body.reference || generateReference()).trim();
      const total = calculateTotal(items);

      const client = getClient();
      const payment = buildPayment(client, { reference, email, items });
      const response = await client.sendMobile(payment, phone, method);

      if (!response) {
        return res.status(502).json({
          error: 'Could not reach Paynow to initiate mobile payment. Please try again.',
        });
      }

      if (!response.success) {
        return res.status(400).json({
          error: response.error || 'Paynow rejected the mobile payment request.',
        });
      }

      const innbucks =
        response.isInnbucks && Array.isArray(response.innbucks_info) && response.innbucks_info[0]
          ? {
              authorizationCode: response.innbucks_info[0].authorizationcode,
              deepLinkUrl: response.innbucks_info[0].deep_link_url,
              expiresAt: response.innbucks_info[0].expires_at,
            }
          : null;

      const tx = store.save({
        reference,
        type: 'mobile',
        method,
        phone,
        amount: total,
        email,
        items,
        status: 'sent',
        paid: false,
        pollUrl: response.pollUrl,
        instructions: response.instructions || null,
        innbucks,
        paynowReference: null,
      });

      return res.status(201).json({
        reference: tx.reference,
        amount: tx.amount,
        method: tx.method,
        phone: tx.phone,
        status: tx.status,
        instructions: tx.instructions,
        pollUrl: tx.pollUrl,
        ...(innbucks ? { innbucks } : {}),
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * GET /api/payments/:reference/status
   * Returns current transaction status. Polls Paynow automatically unless ?poll=false
   * or the transaction is already in a terminal state.
   */
  router.get('/:reference/status', requireApiKey, async (req, res, next) => {
    try {
      const reference = String(req.params.reference || '').trim();
      let tx = store.get(reference);
      if (!tx) {
        return res.status(404).json({ error: `Transaction "${reference}" not found.` });
      }

      const shouldPoll =
        req.query.poll !== 'false' &&
        Boolean(tx.pollUrl) &&
        (!TERMINAL_STATUSES.has(tx.status) || req.query.poll === 'true');

      if (shouldPoll) {
        const result = await pollUrl(tx.pollUrl);
        if (result.ok) {
          tx = store.update(reference, {
            status: result.status,
            paid: result.paid,
            paynowReference: result.paynowReference || tx.paynowReference,
          });
        }
      }

      return res.json({
        reference: tx.reference,
        amount: tx.amount,
        type: tx.type,
        method: tx.method,
        status: tx.status,
        paid: tx.paid,
        paynowReference: tx.paynowReference,
        pollUrl: tx.pollUrl,
        updatedAt: tx.updatedAt,
      });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * POST /api/payments/result
   * Paynow server-to-server status update webhook (resulturl).
   * Uses raw form-urlencoded body so parameter order is preserved for SHA-512 verification.
   */
  router.post(
    '/result',
    express.text({ type: 'application/x-www-form-urlencoded', limit: '64kb' }),
    (req, res, next) => {
      try {
        if (!config.paynow.integrationKey) {
          return res.status(503).json({
            error: 'PAYNOW_INTEGRATION_KEY is not configured.',
          });
        }

        const update = parseAndVerifyStatusUpdate(req.body, config.paynow.integrationKey);
        if (!update.ok) {
          return res.status(200).send('OK');
        }

        if (update.reference) {
          const existing = store.get(update.reference);
          if (existing) {
            store.update(update.reference, {
              status: update.status,
              paid: update.paid,
              paynowReference: update.paynowReference || existing.paynowReference,
              pollUrl: update.pollUrl || existing.pollUrl,
            });
          } else {
            store.save({
              reference: update.reference,
              type: 'unknown',
              method: 'unknown',
              amount: update.amount,
              status: update.status,
              paid: update.paid,
              paynowReference: update.paynowReference,
              pollUrl: update.pollUrl,
            });
          }
        }

        return res.status(200).send('OK');
      } catch (err) {
        return next(err);
      }
    }
  );

  /**
   * GET /api/payments/return
   * Browser redirect endpoint after a customer completes/cancels on Paynow's hosted page.
   */
  router.get('/return', (req, res) => {
    if (config.frontendReturnUrl) {
      const target = new URL(config.frontendReturnUrl);
      if (req.query.reference) {
        target.searchParams.set('reference', String(req.query.reference));
      }
      return res.redirect(302, target.toString());
    }

    return res.json({
      message: 'Returned from Paynow. Check /api/payments/:reference/status for the final payment status.',
      reference: req.query.reference || null,
    });
  });

  /**
   * GET /api/payments
   * List stored transactions (useful for quick testing; protect with API_KEY in production).
   */
  router.get('/', requireApiKey, (_req, res) => {
    return res.json({
      count: store.list().length,
      payments: store.list(),
    });
  });

  return router;
}

module.exports = { createPaymentsRouter, normalizeItems, calculateTotal };

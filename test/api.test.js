'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Paynow } = require('paynow');
const config = require('../src/config');
const { createApp } = require('../src/app');
const { createTransactionStore } = require('../src/store');
const {
  computePaynowHash,
  verifyPaynowHash,
  normalizeZimbabwePhone,
  parseAndVerifyStatusUpdate,
  pollPaynowUrl,
} = require('../src/paynowClient');

const TEST_KEY = '3e9a1f2c-1234-4567-89ab-cdef01234567';

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function buildSignedFormBody(fields, key) {
  const hash = computePaynowHash(fields, key);
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    params.append(k, String(v));
  }
  params.append('hash', hash);
  return params.toString();
}

test('normalizeZimbabwePhone normalizes valid formats and rejects invalid ones', () => {
  assert.equal(normalizeZimbabwePhone('0771234567'), '0771234567');
  assert.equal(normalizeZimbabwePhone('+263 77 123 4567'), '0771234567');
  assert.equal(normalizeZimbabwePhone('263781234567'), '0781234567');
  assert.equal(normalizeZimbabwePhone('712345678'), '0712345678');
  assert.equal(normalizeZimbabwePhone('073-111-2222'), '0731112222');
  assert.equal(normalizeZimbabwePhone('0242123456'), null);
  assert.equal(normalizeZimbabwePhone('not-a-phone'), null);
  assert.equal(normalizeZimbabwePhone(''), null);
});

test('computePaynowHash matches official paynow SDK generateHash', () => {
  const sdk = new Paynow('12345', TEST_KEY, 'https://a.test/r', 'https://a.test/ret');
  const sample = {
    reference: 'ORD-100',
    paynowreference: '998877',
    amount: '15.00',
    status: 'Paid',
    pollurl: 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=abc',
  };
  const sdkHash = sdk.generateHash(sample, TEST_KEY);
  const ourHash = computePaynowHash(sample, TEST_KEY);
  assert.equal(ourHash, sdkHash);
  assert.equal(verifyPaynowHash({ ...sample, hash: sdkHash }, TEST_KEY), true);
  assert.equal(verifyPaynowHash({ ...sample, amount: '99.00', hash: sdkHash }, TEST_KEY), false);
  assert.equal(verifyPaynowHash({ ...sample }, TEST_KEY), false);
});

test('pollPaynowUrl rejects non-Paynow and suffix-spoofed URLs', async () => {
  await assert.rejects(
    () => pollPaynowUrl('https://evilpaynow.co.zw/poll', TEST_KEY),
    /non-Paynow URL/
  );
  await assert.rejects(
    () => pollPaynowUrl('http://www.paynow.co.zw/poll', TEST_KEY),
    /non-Paynow URL/
  );
});

test('GET /health and GET / return service status', async () => {
  const app = createApp();
  await withServer(app, async (baseUrl) => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.service, 'paynow-backend');

    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    const root = await rootRes.json();
    assert.ok(root.endpoints.webhook);
  });
});

test('POST /api/payments/web validates input and creates a transaction', async () => {
  const store = createTransactionStore();
  const mockClient = {
    createPayment(reference, email) {
      return {
        reference,
        authEmail: email,
        items: [],
        add(title, amount, quantity = 1) {
          this.items.push({ title, amount, quantity });
          return this;
        },
      };
    },
    async send(payment) {
      assert.equal(payment.items.length, 2);
      return {
        success: true,
        pollUrl: 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=web-1',
        redirectUrl: 'https://www.paynow.co.zw/Payment/ConfirmPayment/web-1',
      };
    },
  };

  const app = createApp({ store, getClient: () => mockClient });

  await withServer(app, async (baseUrl) => {
    const badRes = await fetch(`${baseUrl}/api/payments/web`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: -5 }),
    });
    assert.equal(badRes.status, 400);

    const okRes = await fetch(`${baseUrl}/api/payments/web`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reference: 'WEB-1',
        email: 'buyer@example.co.zw',
        items: [
          { title: 'Book', amount: 10, quantity: 2 },
          { title: 'Pen', amount: 1.5, quantity: 1 },
        ],
      }),
    });
    assert.equal(okRes.status, 201);
    const data = await okRes.json();
    assert.equal(data.reference, 'WEB-1');
    assert.equal(data.amount, 21.5);
    assert.equal(data.status, 'sent');
    assert.equal(data.redirectUrl, 'https://www.paynow.co.zw/Payment/ConfirmPayment/web-1');
  });
});

test('POST /api/payments/mobile handles EcoCash and InnBucks payments', async () => {
  const store = createTransactionStore();
  let lastCall = null;
  const mockClient = {
    createPayment(reference, email) {
      return {
        reference,
        authEmail: email,
        items: [],
        add(title, amount, quantity = 1) {
          this.items.push({ title, amount, quantity });
          return this;
        },
      };
    },
    async sendMobile(payment, phone, method) {
      lastCall = { reference: payment.reference, phone, method };
      if (method === 'innbucks') {
        return {
          success: true,
          pollUrl: 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=inn-1',
          instructions: 'Use code in InnBucks app',
          isInnbucks: true,
          innbucks_info: [
            {
              authorizationcode: '123456',
              deep_link_url: 'schinn.wbpycode://innbucks.co.zw?pymInnCode=123456',
              expires_at: '2026-12-22 12:15',
            },
          ],
        };
      }
      return {
        success: true,
        pollUrl: 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=eco-1',
        instructions: 'Confirm EcoCash prompt on phone',
        isInnbucks: false,
      };
    },
  };

  const app = createApp({ store, getClient: () => mockClient });

  await withServer(app, async (baseUrl) => {
    const ecoRes = await fetch(`${baseUrl}/api/payments/mobile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reference: 'ECO-1',
        email: 'user@example.co.zw',
        phone: '+263771111111',
        method: 'ecocash',
        amount: 5,
        description: 'Airtime',
      }),
    });
    assert.equal(ecoRes.status, 201);
    const eco = await ecoRes.json();
    assert.equal(lastCall.phone, '0771111111');
    assert.equal(eco.phone, '0771111111');
    assert.equal(eco.innbucks, undefined);

    const innRes = await fetch(`${baseUrl}/api/payments/mobile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reference: 'INN-1',
        email: 'user@example.co.zw',
        phone: '0771111111',
        method: 'innbucks',
        amount: 12.5,
      }),
    });
    assert.equal(innRes.status, 201);
    const inn = await innRes.json();
    assert.equal(inn.innbucks.authorizationCode, '123456');
    assert.equal(inn.innbucks.expiresAt, '2026-12-22 12:15');

    const badMethod = await fetch(`${baseUrl}/api/payments/mobile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'user@example.co.zw',
        phone: '0771111111',
        method: 'crypto',
        amount: 5,
      }),
    });
    assert.equal(badMethod.status, 400);
  });
});

test('POST /api/payments/result verifies SHA-512 webhook and GET status polls Paynow', async () => {
  const prevKey = config.paynow.integrationKey;
  config.paynow.integrationKey = TEST_KEY;
  try {
    const store = createTransactionStore();
    store.save({
      reference: 'WH-1',
      type: 'mobile',
      method: 'ecocash',
      amount: 10,
      status: 'sent',
      paid: false,
      pollUrl: 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=wh-1',
      paynowReference: null,
    });
    store.save({
      reference: 'POLL-1',
      type: 'web',
      method: 'web',
      amount: 20,
      status: 'sent',
      paid: false,
      pollUrl: 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=poll-1',
      paynowReference: null,
    });

    const app = createApp({
      store,
      pollUrl: async () => ({
        ok: true,
        reference: 'POLL-1',
        amount: 20,
        paynowReference: 'PN-777',
        status: 'paid',
        paid: true,
      }),
    });

    await withServer(app, async (baseUrl) => {
      // Invalid hash must fail with 400
      const badBody = 'reference=WH-1&paynowreference=PN-1&amount=10.00&status=Paid&hash=BADHASH';
      const badRes = await fetch(`${baseUrl}/api/payments/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: badBody,
      });
      assert.equal(badRes.status, 400);
      assert.equal(store.get('WH-1').paid, false);

      // Valid signed webhook must update store and return 200 OK
      const validBody = buildSignedFormBody(
        {
          reference: 'WH-1',
          paynowreference: 'PN-12345',
          amount: '10.00',
          pollurl: 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=wh-1',
          status: 'Paid',
        },
        TEST_KEY
      );
      const okRes = await fetch(`${baseUrl}/api/payments/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: validBody,
      });
      assert.equal(okRes.status, 200);
      assert.equal(store.get('WH-1').paid, true);
      assert.equal(store.get('WH-1').paynowReference, 'PN-12345');

      // Polling status updates POLL-1
      const pollRes = await fetch(`${baseUrl}/api/payments/POLL-1/status`);
      assert.equal(pollRes.status, 200);
      const polled = await pollRes.json();
      assert.equal(polled.paid, true);
      assert.equal(polled.status, 'paid');
      assert.equal(polled.paynowReference, 'PN-777');
    });
  } finally {
    config.paynow.integrationKey = prevKey;
  }
});

test('parseAndVerifyStatusUpdate rejects tampered raw body', () => {
  const raw = buildSignedFormBody(
    { reference: 'X-1', amount: '5.00', status: 'Paid' },
    TEST_KEY
  );
  const parsed = parseAndVerifyStatusUpdate(raw, TEST_KEY);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.paid, true);

  assert.throws(
    () => parseAndVerifyStatusUpdate(raw.replace('5.00', '50.00'), TEST_KEY),
    /Invalid Paynow hash/
  );
});

test('API_KEY protects payment endpoints while leaving /health and webhook public', async () => {
  const prevApiKey = config.apiKey;
  const prevKey = config.paynow.integrationKey;
  config.apiKey = 'super-secret-token';
  config.paynow.integrationKey = TEST_KEY;
  try {
    const app = createApp();
    await withServer(app, async (baseUrl) => {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);

      const unauthRes = await fetch(`${baseUrl}/api/payments`);
      assert.equal(unauthRes.status, 401);

      const authRes = await fetch(`${baseUrl}/api/payments`, {
        headers: { 'x-api-key': 'super-secret-token' },
      });
      assert.equal(authRes.status, 200);

      const webhookBody = buildSignedFormBody(
        { reference: 'SEC-1', amount: '1.00', status: 'Paid' },
        TEST_KEY
      );
      const webhookRes = await fetch(`${baseUrl}/api/payments/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: webhookBody,
      });
      assert.equal(webhookRes.status, 200);
    });
  } finally {
    config.apiKey = prevApiKey;
    config.paynow.integrationKey = prevKey;
  }
});

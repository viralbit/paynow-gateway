# Paynow Zimbabwe Backend (Render-ready)

A minimal, production-ready Node.js + Express backend for **Paynow Zimbabwe**, designed for easy deployment on [Render](https://render.com).

Supports:
- **Web Checkout** (`POST /api/payments/web`) — Redirects customers to Paynow's hosted page (Visa/Mastercard, EcoCash, OneMoney, etc.)
- **Express Mobile Checkout** (`POST /api/payments/mobile`) — EcoCash, OneMoney, InnBucks (returns `authorizationCode` & `deepLinkUrl`), Omari, Telecash
- **Status Checking & Polling** (`GET /api/payments/:reference/status`) — Polls Paynow directly with full `StatusResponse` fields (`reference`, `amount`, `paynowReference`, `status`, `paid`)
- **Webhook Handler** (`POST /api/payments/result`) — Verifies Paynow's SHA-512 signature in constant time using the raw form body to preserve parameter order
- **Return Redirect** (`GET /api/payments/return`) — Optional redirect back to your frontend app
- **Optional API Key Protection** — Set `API_KEY` to require `x-api-key` on payment creation/status/list endpoints while keeping `/health`, `/api/payments/result`, and `/api/payments/return` public

## Quick Start (Local)

```bash
npm install
cp .env.example .env
# Fill in PAYNOW_INTEGRATION_ID, PAYNOW_INTEGRATION_KEY, PAYNOW_RESULT_URL, PAYNOW_RETURN_URL
npm run dev
```

Run tests:

```bash
npm test
```

## Deploy to Render

1. Push this directory (`paynow-backend`) to a GitHub repository.
2. In Render Dashboard, click **New +** → **Blueprint** (auto-detects `render.yaml`) **or** **New Web Service**:
   - **Build Command:** `npm ci`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. Set these **Environment Variables** in Render:
   | Variable | Required | Example |
   | --- | --- | --- |
   | `PAYNOW_INTEGRATION_ID` | Yes | `12345` |
   | `PAYNOW_INTEGRATION_KEY` | Yes | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
   | `PAYNOW_RESULT_URL` | Yes | `https://your-app.onrender.com/api/payments/result` |
   | `PAYNOW_RETURN_URL` | Yes | `https://your-app.onrender.com/api/payments/return` |
   | `FRONTEND_RETURN_URL` | No | `https://your-frontend.com/payment-complete` |
   | `CORS_ORIGIN` | No | `https://your-frontend.com` (default `*`) |
   | `API_KEY` | No | Strong random string (protects `/api/payments/*`) |
4. Copy your deployed Render URL into `PAYNOW_RESULT_URL` and `PAYNOW_RETURN_URL`.

> **Paynow Test Mode Tip:** On Paynow, an integration stays in Test Mode until you request live activation. While in Test Mode, use your merchant account email (`authemail`) and Paynow's test phone numbers (`0771111111` success, `0772222222` delayed success, `0773333333` user cancelled, `0774444444` insufficient balance).

> **Persistence Note:** Transactions are currently kept in an in-memory `Map` in `src/store.js`. On Render's free tier, instances sleep after inactivity and reset on deploy. Swap `src/store.js` for PostgreSQL (Render Postgres), MongoDB, or SQLite when you need durable history.

## API Reference

### 1. Health Check
`GET /health`

### 2. Initiate Web Payment
`POST /api/payments/web`

```json
{
  "reference": "ORDER-1001",
  "email": "customer@example.co.zw",
  "items": [
    { "title": "Solar Lamp", "amount": 15.0, "quantity": 1 }
  ]
}
```
*(Or shorthand: `{ "amount": 15.0, "description": "Solar Lamp", "email": "customer@example.co.zw" }`)*

Response (`201`):
```json
{
  "reference": "ORDER-1001",
  "amount": 15,
  "status": "sent",
  "redirectUrl": "https://www.paynow.co.zw/Payment/ConfirmPayment/...",
  "pollUrl": "https://www.paynow.co.zw/Interface/CheckPayment/?guid=..."
}
```

### 3. Initiate Mobile Express Checkout (EcoCash / OneMoney / InnBucks)
`POST /api/payments/mobile`

```json
{
  "reference": "ORDER-1002",
  "email": "customer@example.co.zw",
  "phone": "0771111111",
  "method": "ecocash",
  "amount": 5.0,
  "description": "Airtime Top-Up"
}
```
Supported `method` values: `ecocash`, `onemoney`, `innbucks`, `omari`, `telecash`.
Phone numbers in `07xxxxxxxx`, `7xxxxxxxx`, `2637xxxxxxxx`, or `+2637xxxxxxxx` format are normalized automatically.

Response (`201`):
```json
{
  "reference": "ORDER-1002",
  "amount": 5,
  "method": "ecocash",
  "phone": "0771111111",
  "status": "sent",
  "instructions": "Enter PIN on your phone...",
  "pollUrl": "https://www.paynow.co.zw/Interface/CheckPayment/?guid=..."
}
```
For `innbucks`, the response also includes an `innbucks` object with `authorizationCode`, `deepLinkUrl`, and `expiresAt`.

### 4. Check Transaction Status
`GET /api/payments/:reference/status`

Polls Paynow automatically unless the transaction is already in a terminal state (`paid`, `cancelled`, `failed`, etc.) or `?poll=false` is passed. Use `?poll=true` to force a fresh poll.

### 5. Paynow Webhook (Result URL)
`POST /api/payments/result`

Receives `application/x-www-form-urlencoded` status updates directly from Paynow, verifies the SHA-512 `hash` field against `PAYNOW_INTEGRATION_KEY`, updates the transaction, and replies `200 OK`.

### 6. List Transactions
`GET /api/payments`

Returns all transactions stored in memory (send `x-api-key` if `API_KEY` is configured).

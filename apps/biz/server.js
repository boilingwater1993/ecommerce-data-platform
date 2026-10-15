const express = require('express');
const path = require('path');
const { config } = require('../../lib/env');
const { createPool } = require('../../lib/pg');
const domain = require('./domain');

const pool = createPool();
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/users', asyncRoute(async (_req, res) => {
  res.json(await domain.listUsers(pool));
}));

app.get('/api/orders', asyncRoute(async (_req, res) => {
  res.json(await domain.listOrders(pool));
}));

app.post('/api/orders', asyncRoute(async (req, res) => {
  const order = await domain.createOrder(pool, req.body || {});
  res.status(201).json(order);
}));

app.post('/api/orders/:id/cancel', asyncRoute(async (req, res) => {
  res.json(await domain.cancelOrder(pool, Number(req.params.id)));
}));

app.post('/api/orders/:id/pay', asyncRoute(async (req, res) => {
  res.json(await domain.payOrder(pool, Number(req.params.id)));
}));

app.post('/api/orders/:id/refund', asyncRoute(async (req, res) => {
  const amount = req.body && req.body.amount_cents;
  res.json(await domain.refundOrder(pool, Number(req.params.id), amount));
}));

app.use((error, _req, res, _next) => {
  const status = error.status || 500;
  if (status >= 500) {
    console.error(error);
  }
  res.status(status).json({ error: error.message || '服务异常' });
});

async function main() {
  await domain.migrate(pool);
  const port = config().port;
  app.listen(port, '0.0.0.0', () => {
    console.log(`biz listening on ${port}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

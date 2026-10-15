const fs = require('fs');
const path = require('path');
const { createPool, withTransaction } = require('../../lib/pg');

const CHANNELS = new Set(['app', 'h5', 'mini_program']);

class BizError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function poolFrom(existing) {
  return existing || createPool();
}

async function migrate(pool) {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', '001_init.sql'), 'utf8');
  await pool.query(sql);
}

async function insertOutbox(client, eventType, order, extra) {
  const inserted = await client.query(
    `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
     VALUES ('order', $1, $2, '{}'::jsonb)
     RETURNING id`,
    [String(order.id), eventType]
  );
  const eventId = String(inserted.rows[0].id);
  const payload = {
    event_id: eventId,
    event_type: eventType,
    occurred_at: extra.occurred_at,
    order_id: order.id,
    user_id: order.user_id,
    channel: order.channel,
    ...extra,
  };
  await client.query('UPDATE outbox SET payload = $2::jsonb WHERE id = $1', [
    inserted.rows[0].id,
    JSON.stringify(payload),
  ]);
  return payload;
}

function assertItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new BizError(400, '至少需要一行商品');
  }
  return items.map((item) => {
    const qty = Number(item.qty);
    const priceCents = Number(item.price_cents);
    if (!item.sku || !item.category || !Number.isInteger(qty) || qty <= 0) {
      throw new BizError(400, '商品行不完整');
    }
    if (!Number.isInteger(priceCents) || priceCents <= 0) {
      throw new BizError(400, '单价必须是正整数分');
    }
    return {
      sku: String(item.sku),
      category: String(item.category),
      qty,
      price_cents: priceCents,
    };
  });
}

async function createOrder(pool, input) {
  const channel = input.channel;
  if (!CHANNELS.has(channel)) {
    throw new BizError(400, '渠道必须是 app、h5 或 mini_program');
  }
  const items = assertItems(input.items);
  const amountCents = items.reduce((sum, item) => sum + item.qty * item.price_cents, 0);
  const createdAt = input.createdAt ? new Date(input.createdAt) : new Date();

  return withTransaction(pool, async (client) => {
    const user = await client.query('SELECT id FROM users WHERE id = $1', [input.user_id]);
    if (user.rowCount === 0) {
      throw new BizError(400, '买家不存在');
    }
    const orderResult = await client.query(
      `INSERT INTO orders (user_id, channel, status, amount_cents, created_at)
       VALUES ($1, $2, 'created', $3, $4)
       RETURNING *`,
      [input.user_id, channel, amountCents, createdAt]
    );
    const order = orderResult.rows[0];
    for (const item of items) {
      await client.query(
        `INSERT INTO order_items (order_id, sku, category, qty, price_cents)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.sku, item.category, item.qty, item.price_cents]
      );
    }
    await insertOutbox(client, 'order.created', order, {
      occurred_at: createdAt.toISOString(),
      amount_cents: amountCents,
      status: 'created',
    });
    return order;
  });
}

async function lockOrder(client, orderId) {
  const result = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  if (result.rowCount === 0) {
    throw new BizError(404, '订单不存在');
  }
  return result.rows[0];
}

async function cancelOrder(pool, orderId, cancelledAt) {
  const when = cancelledAt ? new Date(cancelledAt) : new Date();
  return withTransaction(pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (order.status !== 'created') {
      throw new BizError(409, '只有未支付订单可以取消');
    }
    const updated = await client.query(
      `UPDATE orders SET status = 'cancelled', cancelled_at = $2 WHERE id = $1 RETURNING *`,
      [orderId, when]
    );
    const next = updated.rows[0];
    await insertOutbox(client, 'order.cancelled', next, {
      occurred_at: when.toISOString(),
      amount_cents: next.amount_cents,
      status: 'cancelled',
    });
    return next;
  });
}

async function payOrder(pool, orderId, paidAt) {
  const when = paidAt ? new Date(paidAt) : new Date();
  return withTransaction(pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (order.status !== 'created') {
      throw new BizError(409, '只有未支付订单可以支付');
    }
    const payment = await client.query(
      `INSERT INTO payments (order_id, amount_cents, status, paid_at)
       VALUES ($1, $2, 'succeeded', $3)
       RETURNING *`,
      [orderId, order.amount_cents, when]
    );
    const updated = await client.query(
      `UPDATE orders SET status = 'paid' WHERE id = $1 RETURNING *`,
      [orderId]
    );
    const next = updated.rows[0];
    await insertOutbox(client, 'payment.succeeded', next, {
      occurred_at: when.toISOString(),
      payment_id: payment.rows[0].id,
      amount_cents: payment.rows[0].amount_cents,
      paid_at: when.toISOString(),
    });
    return { order: next, payment: payment.rows[0] };
  });
}

async function refundOrder(pool, orderId, amountCents, refundedAt) {
  const amount = Number(amountCents);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new BizError(400, '退款金额必须是正整数分');
  }
  const when = refundedAt ? new Date(refundedAt) : new Date();
  return withTransaction(pool, async (client) => {
    const order = await lockOrder(client, orderId);
    if (order.status !== 'paid' && order.status !== 'refunded') {
      throw new BizError(409, '只有已支付订单可以退款');
    }
    const payment = await client.query('SELECT * FROM payments WHERE order_id = $1 FOR UPDATE', [orderId]);
    if (payment.rowCount === 0) {
      throw new BizError(409, '订单没有支付记录');
    }
    const refunded = await client.query(
      'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM refunds WHERE order_id = $1',
      [orderId]
    );
    const already = Number(refunded.rows[0].total);
    if (already + amount > payment.rows[0].amount_cents) {
      throw new BizError(409, '累计退款不能超过支付金额');
    }
    const refund = await client.query(
      `INSERT INTO refunds (payment_id, order_id, amount_cents, status, refunded_at)
       VALUES ($1, $2, $3, 'succeeded', $4)
       RETURNING *`,
      [payment.rows[0].id, orderId, amount, when]
    );
    const fullyRefunded = already + amount === payment.rows[0].amount_cents;
    const updated = await client.query(
      `UPDATE orders SET status = $2 WHERE id = $1 RETURNING *`,
      [orderId, fullyRefunded ? 'refunded' : 'paid']
    );
    const next = updated.rows[0];
    await insertOutbox(client, 'refund.succeeded', next, {
      occurred_at: when.toISOString(),
      refund_id: refund.rows[0].id,
      payment_id: payment.rows[0].id,
      amount_cents: amount,
      refunded_at: when.toISOString(),
    });
    return { order: next, refund: refund.rows[0] };
  });
}

async function listUsers(pool) {
  const result = await pool.query('SELECT id, nickname FROM users ORDER BY id');
  return result.rows;
}

async function listOrders(pool) {
  const result = await pool.query(
    `SELECT o.id, o.user_id, u.nickname, o.channel, o.status, o.amount_cents, o.created_at, o.cancelled_at,
            p.id AS payment_id, p.paid_at,
            COALESCE(r.refunded_cents, 0) AS refunded_cents
     FROM orders o
     JOIN users u ON u.id = o.user_id
     LEFT JOIN payments p ON p.order_id = o.id
     LEFT JOIN (
       SELECT order_id, SUM(amount_cents) AS refunded_cents
       FROM refunds
       GROUP BY order_id
     ) r ON r.order_id = o.id
     ORDER BY o.id DESC
     LIMIT 50`
  );
  return result.rows;
}

module.exports = {
  BizError,
  CHANNELS,
  poolFrom,
  migrate,
  createOrder,
  cancelOrder,
  payOrder,
  refundOrder,
  listUsers,
  listOrders,
};

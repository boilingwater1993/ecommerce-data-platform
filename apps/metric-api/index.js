const express = require('express');
const path = require('path');
const { config } = require('../../lib/env');
const { createClickHouse, isMissingTable } = require('../../lib/clickhouse');
const { loadMetrics, derive } = require('../../lib/metrics');
const { TZ, shanghaiDateString, addDays } = require('../../lib/time');

const clickhouse = createClickHouse();
const definition = loadMetrics(path.resolve(process.cwd(), config().metricsPath));
const app = express();

app.use((_req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
});

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

async function queryRows(sql, params) {
  try {
    const result = await clickhouse.query({
      query: sql,
      query_params: params,
      format: 'JSONEachRow',
    });
    return await result.json();
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

function presentOffline(row, requestedDate) {
  const metrics = derive(definition, row);
  return {
    date: row.stat_date,
    requested_date: requestedDate,
    fallback: row.stat_date !== requestedDate,
    freshness: 't+1',
    built_at: row.built_at,
    available: true,
    ...metrics,
  };
}

async function overviewRow(date) {
  const rows = await queryRows(
    `SELECT
       toString(stat_date) AS stat_date,
       gmv_cents,
       order_cnt,
       pay_amount_cents,
       pay_order_cnt,
       refund_amount_cents,
       toString(built_at) AS built_at
     FROM ads_trade_overview_1d
     WHERE ads_trade_overview_1d.stat_date = {date:Date}`,
    { date }
  );
  if (rows == null) return null;
  return rows[0] || null;
}

async function todayRefundCents(date) {
  const rows = await queryRows(
    `SELECT sum(latest_amount) AS refund_amount_cents
     FROM (
       SELECT
         refund_id,
         argMax(rt_refund.amount_cents, rt_refund.ingested_at) AS latest_amount
       FROM rt_refund
       WHERE toDate(rt_refund.refunded_at) = {date:Date}
       GROUP BY refund_id
     )`,
    { date }
  );
  if (rows == null) return 0;
  return Number((rows[0] && rows[0].refund_amount_cents) || 0);
}

async function todayRefundsByPayment(date) {
  const rows = await queryRows(
    `SELECT
       latest_payment_id AS payment_id,
       sum(latest_amount) AS refunded_cents
     FROM (
       SELECT
         refund_id,
         argMax(rt_refund.payment_id, rt_refund.ingested_at) AS latest_payment_id,
         argMax(rt_refund.amount_cents, rt_refund.ingested_at) AS latest_amount
       FROM rt_refund
       WHERE toDate(rt_refund.refunded_at) = {date:Date}
       GROUP BY refund_id
     )
     GROUP BY latest_payment_id`,
    { date }
  );
  const byPayment = new Map();
  for (const row of rows || []) {
    byPayment.set(Number(row.payment_id), Number(row.refunded_cents || 0));
  }
  return byPayment;
}

async function latestOverview(notAfter) {
  const rows = await queryRows(
    `SELECT
       toString(stat_date) AS stat_date,
       gmv_cents,
       order_cnt,
       pay_amount_cents,
       pay_order_cnt,
       refund_amount_cents,
       toString(built_at) AS built_at
     FROM ads_trade_overview_1d
     WHERE ads_trade_overview_1d.stat_date <= {date:Date}
     ORDER BY ads_trade_overview_1d.stat_date DESC
     LIMIT 1`,
    { date: notAfter }
  );
  if (rows == null) return null;
  return rows[0] || null;
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/overview', asyncRoute(async (_req, res) => {
  const today = shanghaiDateString();
  const yesterday = addDays(today, -1);
  const realtimeRows = await queryRows(
    `SELECT
       sum(latest_amount) AS pay_amount_cents,
       count() AS pay_order_cnt
     FROM (
       SELECT
         payment_id,
         argMax(rt_payment.amount_cents, rt_payment.ingested_at) AS latest_amount
       FROM rt_payment
       WHERE toDate(rt_payment.paid_at) = {date:Date}
       GROUP BY payment_id
     )`,
    { date: today }
  );
  const realtime = realtimeRows && realtimeRows[0] ? realtimeRows[0] : { pay_amount_cents: 0, pay_order_cnt: 0 };
  const refundCents = await todayRefundCents(today);
  const live = derive(definition, {
    pay_amount_cents: Number(realtime.pay_amount_cents || 0),
    pay_order_cnt: Number(realtime.pay_order_cnt || 0),
    refund_amount_cents: refundCents,
  });
  const todayRow = await overviewRow(today);
  const offlineSource = todayRow || await latestOverview(today);
  const yesterdayRow = await overviewRow(yesterday);
  res.json({
    timezone: TZ,
    today,
    realtime: {
      date: today,
      freshness: 'realtime',
      pay_amount_cents: live.pay_amount_cents,
      pay_order_cnt: live.pay_order_cnt,
      pay_amount_yuan: live.pay_amount_yuan,
      refund_amount_cents: live.refund_amount_cents,
      refund_amount_yuan: live.refund_amount_yuan,
      net_amount_cents: live.net_amount_cents,
      net_amount_yuan: live.net_amount_yuan,
    },
    offline: offlineSource
      ? presentOffline(offlineSource, today)
      : { date: null, requested_date: today, fallback: true, freshness: 't+1', available: false },
    yesterday: yesterdayRow
      ? presentOffline(yesterdayRow, yesterday)
      : { date: yesterday, requested_date: yesterday, fallback: false, freshness: 't+1', available: false },
  });
}));

app.get('/api/offline', asyncRoute(async (req, res) => {
  const date = String(req.query.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: 'date 必须是 YYYY-MM-DD' });
    return;
  }
  const row = await overviewRow(date);
  if (!row) {
    res.status(404).json({ error: '该统计日尚未产出' });
    return;
  }
  res.json(presentOffline(row, date));
}));

app.get('/api/trend', asyncRoute(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days || 7), 1), 31);
  const latest = await latestOverview(shanghaiDateString());
  const end = latest ? latest.stat_date : addDays(shanghaiDateString(), -1);
  const start = addDays(end, -(days - 1));
  const rows = await queryRows(
    `SELECT
       toString(stat_date) AS stat_date,
       gmv_cents,
       order_cnt,
       pay_amount_cents,
       pay_order_cnt,
       refund_amount_cents,
       toString(built_at) AS built_at
     FROM ads_trade_overview_1d
     WHERE ads_trade_overview_1d.stat_date BETWEEN {start:Date} AND {end:Date}
     ORDER BY ads_trade_overview_1d.stat_date`,
    { start, end }
  );
  const byDate = new Map((rows || []).map((row) => [row.stat_date, row]));
  const points = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
    const row = byDate.get(cursor) || {
      stat_date: cursor,
      gmv_cents: 0,
      order_cnt: 0,
      pay_amount_cents: 0,
      pay_order_cnt: 0,
      refund_amount_cents: 0,
      built_at: null,
    };
    points.push(presentOffline(row, cursor));
  }
  res.json({ start, end, days, points });
}));

app.get('/api/channels', asyncRoute(async (req, res) => {
  let date = String(req.query.date || '');
  if (!date) {
    const latest = await latestOverview(shanghaiDateString());
    date = latest ? latest.stat_date : '';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.json({ date: null, channels: [] });
    return;
  }
  const rows = await queryRows(
    `SELECT
       channel,
       gmv_cents,
       order_cnt,
       pay_amount_cents,
       pay_order_cnt,
       refund_amount_cents
     FROM ads_trade_channel_1d
     WHERE ads_trade_channel_1d.stat_date = {date:Date}
     ORDER BY pay_amount_cents DESC, channel`,
    { date }
  );
  res.json({
    date,
    channels: (rows || []).map((row) => ({
      channel: row.channel,
      ...derive(definition, row),
    })),
  });
}));

app.get('/api/payments/recent', asyncRoute(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit || 20), 1), 100);
  const rows = await queryRows(
    `SELECT
       payment_id,
       latest_order_id AS order_id,
       latest_channel AS channel,
       latest_amount AS amount_cents,
       toString(latest_paid_at) AS paid_at
     FROM (
       SELECT
         payment_id,
         argMax(rt_payment.order_id, rt_payment.ingested_at) AS latest_order_id,
         argMax(rt_payment.channel, rt_payment.ingested_at) AS latest_channel,
         argMax(rt_payment.amount_cents, rt_payment.ingested_at) AS latest_amount,
         argMax(rt_payment.paid_at, rt_payment.ingested_at) AS latest_paid_at
       FROM rt_payment
       GROUP BY payment_id
     )
     ORDER BY latest_paid_at DESC
     LIMIT {limit:UInt32}`,
    { limit }
  );
  const refundedByPayment = await todayRefundsByPayment(shanghaiDateString());
  res.json({
    payments: (rows || []).map((row) => {
      const refundedCents = refundedByPayment.get(Number(row.payment_id)) || 0;
      return {
        payment_id: Number(row.payment_id),
        order_id: Number(row.order_id),
        channel: row.channel,
        amount_cents: Number(row.amount_cents),
        amount_yuan: Number((Number(row.amount_cents) / 100).toFixed(2)),
        refunded_cents: refundedCents,
        refunded_yuan: Number((refundedCents / 100).toFixed(2)),
        paid_at: row.paid_at,
      };
    }),
  });
}));

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(503).json({ error: 'warehouse_unavailable' });
});

const port = Number(process.env.PORT || 3001);
app.listen(port, '0.0.0.0', () => {
  console.log(`metric-api listening on ${port}`);
});

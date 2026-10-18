const { createPool } = require('../lib/pg');
const { createClickHouse } = require('../lib/clickhouse');
const { shanghaiDateString, addDays, shanghaiDateTime } = require('../lib/time');
const domain = require('../apps/biz/domain');

const CATALOG = [
  { sku: 'BOOK-01', category: '图书', price_cents: 4590 },
  { sku: 'HOME-02', category: '日用', price_cents: 2990 },
  { sku: 'FOOD-03', category: '食品', price_cents: 1590 },
];
const CHANNELS = ['app', 'h5', 'mini_program'];

function mulberry32(seed) {
  let state = seed;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rand, list) {
  return list[Math.floor(rand() * list.length)];
}

async function reset(pool, clickhouse) {
  await domain.migrate(pool);
  await pool.query('TRUNCATE refunds, payments, order_items, orders, outbox RESTART IDENTITY');
  try {
    await clickhouse.command({
      query: `
        CREATE TABLE IF NOT EXISTS rt_payment (
          event_id String,
          payment_id UInt64,
          order_id UInt64,
          user_id UInt64,
          channel LowCardinality(String),
          amount_cents Int64,
          paid_at DateTime64(3, 'Asia/Shanghai'),
          ingested_at DateTime64(3, 'Asia/Shanghai') DEFAULT now64(3)
        ) ENGINE = ReplacingMergeTree(ingested_at)
        ORDER BY payment_id
      `,
    });
    await clickhouse.command({ query: 'TRUNCATE TABLE rt_payment' });
    await clickhouse.command({
      query: `
        CREATE TABLE IF NOT EXISTS rt_refund (
          event_id String,
          refund_id UInt64,
          payment_id UInt64,
          order_id UInt64,
          user_id UInt64,
          channel LowCardinality(String),
          amount_cents Int64,
          refunded_at DateTime64(3, 'Asia/Shanghai'),
          ingested_at DateTime64(3, 'Asia/Shanghai') DEFAULT now64(3)
        ) ENGINE = ReplacingMergeTree(ingested_at)
        ORDER BY refund_id
        COMMENT '退款成功实时明细：一笔退款一行，按退款成功时间归属，重复投递按 refund_id 保留最新写入'
      `,
    });
    await clickhouse.command({ query: 'TRUNCATE TABLE rt_refund' });
  } catch (error) {
    console.log(`跳过实时层清理：${error.message}`);
  }
}

async function main() {
  const pool = createPool();
  const clickhouse = createClickHouse();
  const rand = mulberry32(20261014);
  await reset(pool, clickhouse);
  const users = await domain.listUsers(pool);
  const today = shanghaiDateString();
  const start = addDays(today, -14);
  const end = addDays(today, -1);

  for (let date = start; date <= end; date = addDays(date, 1)) {
    for (const channel of CHANNELS) {
      const count = 4 + Math.floor(rand() * 3);
      for (let index = 0; index < count; index += 1) {
        const user = pick(rand, users);
        const item = pick(rand, CATALOG);
        const qty = 1 + Math.floor(rand() * 2);
        const createdAt = shanghaiDateTime(date, 9 + Math.floor(rand() * 10), Math.floor(rand() * 60), Math.floor(rand() * 60));
        const order = await domain.createOrder(pool, {
          user_id: user.id,
          channel,
          items: [{ ...item, qty }],
          createdAt,
        });
        const roll = rand();
        if (roll < 0.1) {
          await domain.cancelOrder(pool, order.id, new Date(createdAt.getTime() + 15 * 60 * 1000));
          continue;
        }
        if (roll < 0.2) continue;
        const paidAt = new Date(createdAt.getTime() + (5 + Math.floor(rand() * 40)) * 60 * 1000);
        await domain.payOrder(pool, order.id, paidAt);
        if (roll >= 0.85) {
          const portion = roll >= 0.93 ? order.amount_cents : Math.max(1, Math.floor(order.amount_cents / 2));
          await domain.refundOrder(
            pool,
            order.id,
            portion,
            new Date(paidAt.getTime() + 2 * 60 * 60 * 1000)
          );
        }
      }
    }
  }

  const summary = await pool.query(
    `SELECT to_char((paid_at AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS stat_date,
            SUM(amount_cents)::bigint AS pay_amount_cents
     FROM payments
     GROUP BY 1
     ORDER BY 1 DESC
     LIMIT 1`
  );
  const latest = summary.rows[0];
  console.log(`seeded ${start} .. ${end}`);
  if (latest) {
    console.log(`reconcile date: ${latest.stat_date} pay_amount_cents=${latest.pay_amount_cents}`);
  }
  await pool.end();
  await clickhouse.close();
}

main().catch(async (error) => {
  console.error(error);
  process.exit(1);
});

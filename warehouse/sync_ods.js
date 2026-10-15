const { createPool } = require('../lib/pg');
const { createClickHouse } = require('../lib/clickhouse');
const { formatClickHouseDateTime } = require('../lib/time');

const pool = createPool();
const clickhouse = createClickHouse();

const TABLES = [
  {
    name: 'ods_users',
    comment: '买家贴源快照：业务库 users 的全量拷贝',
    ddl: `
      CREATE TABLE IF NOT EXISTS ods_users (
        id UInt64,
        nickname String,
        created_at DateTime64(3, 'Asia/Shanghai'),
        synced_at DateTime64(3, 'Asia/Shanghai')
      ) ENGINE = MergeTree ORDER BY id
    `,
    query: 'SELECT id, nickname, created_at FROM users ORDER BY id',
    map: (row, syncedAt) => ({
      id: row.id,
      nickname: row.nickname,
      created_at: formatClickHouseDateTime(row.created_at),
      synced_at: syncedAt,
    }),
  },
  {
    name: 'ods_orders',
    comment: '订单贴源快照：业务库 orders 的全量拷贝，含未支付和已取消，不做口径过滤',
    ddl: `
      CREATE TABLE IF NOT EXISTS ods_orders (
        id UInt64,
        user_id UInt64,
        channel LowCardinality(String),
        status LowCardinality(String),
        amount_cents Int64,
        created_at DateTime64(3, 'Asia/Shanghai'),
        cancelled_at Nullable(DateTime64(3, 'Asia/Shanghai')),
        synced_at DateTime64(3, 'Asia/Shanghai')
      ) ENGINE = MergeTree ORDER BY id
    `,
    query: 'SELECT id, user_id, channel, status, amount_cents, created_at, cancelled_at FROM orders ORDER BY id',
    map: (row, syncedAt) => ({
      id: row.id,
      user_id: row.user_id,
      channel: row.channel,
      status: row.status,
      amount_cents: row.amount_cents,
      created_at: formatClickHouseDateTime(row.created_at),
      cancelled_at: row.cancelled_at ? formatClickHouseDateTime(row.cancelled_at) : null,
      synced_at: syncedAt,
    }),
  },
  {
    name: 'ods_order_items',
    comment: '订单商品行贴源快照：用于回溯主单金额构成，第一期不参与指标',
    ddl: `
      CREATE TABLE IF NOT EXISTS ods_order_items (
        id UInt64,
        order_id UInt64,
        sku String,
        category String,
        qty Int32,
        price_cents Int64,
        synced_at DateTime64(3, 'Asia/Shanghai')
      ) ENGINE = MergeTree ORDER BY id
    `,
    query: 'SELECT id, order_id, sku, category, qty, price_cents FROM order_items ORDER BY id',
    map: (row, syncedAt) => ({
      id: row.id,
      order_id: row.order_id,
      sku: row.sku,
      category: row.category,
      qty: row.qty,
      price_cents: row.price_cents,
      synced_at: syncedAt,
    }),
  },
  {
    name: 'ods_payments',
    comment: '支付成功贴源快照：业务库 payments 的全量拷贝',
    ddl: `
      CREATE TABLE IF NOT EXISTS ods_payments (
        id UInt64,
        order_id UInt64,
        amount_cents Int64,
        status LowCardinality(String),
        paid_at DateTime64(3, 'Asia/Shanghai'),
        synced_at DateTime64(3, 'Asia/Shanghai')
      ) ENGINE = MergeTree ORDER BY id
    `,
    query: 'SELECT id, order_id, amount_cents, status, paid_at FROM payments ORDER BY id',
    map: (row, syncedAt) => ({
      id: row.id,
      order_id: row.order_id,
      amount_cents: row.amount_cents,
      status: row.status,
      paid_at: formatClickHouseDateTime(row.paid_at),
      synced_at: syncedAt,
    }),
  },
  {
    name: 'ods_refunds',
    comment: '退款成功贴源快照：业务库 refunds 的全量拷贝',
    ddl: `
      CREATE TABLE IF NOT EXISTS ods_refunds (
        id UInt64,
        payment_id UInt64,
        order_id UInt64,
        amount_cents Int64,
        status LowCardinality(String),
        refunded_at DateTime64(3, 'Asia/Shanghai'),
        synced_at DateTime64(3, 'Asia/Shanghai')
      ) ENGINE = MergeTree ORDER BY id
    `,
    query: 'SELECT id, payment_id, order_id, amount_cents, status, refunded_at FROM refunds ORDER BY id',
    map: (row, syncedAt) => ({
      id: row.id,
      payment_id: row.payment_id,
      order_id: row.order_id,
      amount_cents: row.amount_cents,
      status: row.status,
      refunded_at: formatClickHouseDateTime(row.refunded_at),
      synced_at: syncedAt,
    }),
  },
];

async function waitForDeps() {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      await clickhouse.query({ query: 'SELECT 1', format: 'JSONEachRow' });
      return;
    } catch (error) {
      console.log(`等待数据库 (${attempt}/30): ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (attempt === 30) throw error;
    }
  }
}

async function replaceTable(table, syncedAt) {
  await clickhouse.command({ query: table.ddl });
  await clickhouse.command({
    query: `ALTER TABLE ${table.name} MODIFY COMMENT '${table.comment}'`,
  });
  const { rows } = await pool.query(table.query);
  await clickhouse.command({ query: `TRUNCATE TABLE ${table.name}` });
  if (rows.length === 0) {
    console.log(`${table.name} 0 rows`);
    return;
  }
  await clickhouse.insert({
    table: table.name,
    values: rows.map((row) => table.map(row, syncedAt)),
    format: 'JSONEachRow',
  });
  console.log(`${table.name} ${rows.length} rows`);
}

async function main() {
  await waitForDeps();
  const syncedAt = formatClickHouseDateTime(new Date());
  for (const table of TABLES) {
    await replaceTable(table, syncedAt);
  }
  await pool.end();
  await clickhouse.close();
}

main().catch(async (error) => {
  console.error(error);
  try { await pool.end(); } catch (_err) { /* ignore */ }
  process.exit(1);
});

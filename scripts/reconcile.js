const { createPool } = require('../lib/pg');
const { config } = require('../lib/env');

async function main() {
  const date = process.argv[2];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
    console.error('用法: node scripts/reconcile.js YYYY-MM-DD');
    process.exit(1);
  }
  const pool = createPool();
  const result = await pool.query(
    `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS pay_amount_cents
     FROM payments
     WHERE (paid_at AT TIME ZONE 'Asia/Shanghai')::date = $1::date`,
    [date]
  );
  const left = Number(result.rows[0].pay_amount_cents);
  await pool.end();

  const response = await fetch(`${config().metricApiUrl}/api/offline?date=${date}`);
  if (response.status === 404) {
    console.error(`${date} 的离线指标尚未产出`);
    process.exit(1);
  }
  if (!response.ok) {
    console.error(`指标 API 返回 ${response.status}`);
    process.exit(1);
  }
  const body = await response.json();
  const right = Number(body.pay_amount_cents);
  const delta = left - right;
  console.log(`date=${date} business=${left} metric_api=${right} delta=${delta}`);
  if (delta !== 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

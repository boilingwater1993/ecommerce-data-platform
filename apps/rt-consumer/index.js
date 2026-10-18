const { createKafka, ensureTradeTopic } = require('../../lib/kafka');
const { createClickHouse } = require('../../lib/clickhouse');
const { formatClickHouseDateTime } = require('../../lib/time');

const kafka = createKafka('rt-consumer');
const clickhouse = createClickHouse();

const RT_PAYMENT_DDL = `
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
COMMENT '支付成功实时明细：一笔支付一行，重复投递按 payment_id 保留最新写入'
`;

const RT_REFUND_DDL = `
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
`;

async function ensureTable() {
  await clickhouse.command({ query: RT_PAYMENT_DDL });
  await clickhouse.command({ query: RT_REFUND_DDL });
}

async function writePayment(event) {
  await clickhouse.insert({
    table: 'rt_payment',
    values: [{
      event_id: String(event.event_id),
      payment_id: Number(event.payment_id),
      order_id: Number(event.order_id),
      user_id: Number(event.user_id),
      channel: event.channel,
      amount_cents: Number(event.amount_cents),
      paid_at: formatClickHouseDateTime(new Date(event.paid_at)),
    }],
    format: 'JSONEachRow',
  });
}

async function writeRefund(event) {
  await clickhouse.insert({
    table: 'rt_refund',
    values: [{
      event_id: String(event.event_id),
      refund_id: Number(event.refund_id),
      payment_id: Number(event.payment_id),
      order_id: Number(event.order_id),
      user_id: Number(event.user_id),
      channel: event.channel,
      amount_cents: Number(event.amount_cents),
      refunded_at: formatClickHouseDateTime(new Date(event.refunded_at)),
    }],
    format: 'JSONEachRow',
  });
}

async function main() {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      await ensureTradeTopic(kafka);
      await ensureTable();
      break;
    } catch (error) {
      console.log(`等待依赖 (${attempt}/30): ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (attempt === 30) throw error;
    }
  }

  const consumer = kafka.consumer({ groupId: 'rt-payment' });
  await consumer.connect();
  await consumer.subscribe({ topic: 'trade.events', fromBeginning: true });
  console.log('rt-consumer started');
  await consumer.run({
    eachBatchAutoResolve: false,
    eachBatch: async ({ batch, resolveOffset, heartbeat, isRunning, isStale }) => {
      for (const message of batch.messages) {
        if (!isRunning() || isStale()) break;
        const event = JSON.parse(message.value.toString());
        if (event.event_type === 'payment.succeeded') {
          await writePayment(event);
          console.log(`payment ${event.payment_id} ingested`);
        } else if (event.event_type === 'refund.succeeded') {
          await writeRefund(event);
          console.log(`refund ${event.refund_id} ingested`);
        }
        resolveOffset(message.offset);
        await heartbeat();
      }
    },
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

const { createPool } = require('../../lib/pg');
const { createKafka, ensureTradeTopic } = require('../../lib/kafka');

const pool = createPool();
const kafka = createKafka('relay');
const producer = kafka.producer();

async function publishBatch() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pending = await client.query(
      `SELECT id, event_type, payload
       FROM outbox
       WHERE published_at IS NULL
       ORDER BY id
       LIMIT 100
       FOR UPDATE SKIP LOCKED`
    );
    if (pending.rowCount === 0) {
      await client.query('COMMIT');
      return 0;
    }
    await producer.send({
      topic: 'trade.events',
      messages: pending.rows.map((row) => ({
        key: String(row.payload.order_id),
        value: JSON.stringify(row.payload),
        headers: { event_type: row.event_type },
      })),
    });
    const ids = pending.rows.map((row) => row.id);
    await client.query('UPDATE outbox SET published_at = now() WHERE id = ANY($1::bigint[])', [ids]);
    await client.query('COMMIT');
    return pending.rowCount;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      await ensureTradeTopic(kafka);
      await producer.connect();
      break;
    } catch (error) {
      console.log(`等待 Kafka (${attempt}/30): ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (attempt === 30) throw error;
    }
  }
  console.log('relay started');
  for (;;) {
    try {
      const count = await publishBatch();
      if (count > 0) console.log(`published ${count}`);
      await new Promise((resolve) => setTimeout(resolve, count > 0 ? 200 : 1000));
    } catch (error) {
      console.error(error);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

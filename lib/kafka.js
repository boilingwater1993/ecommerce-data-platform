const { Kafka } = require('kafkajs');
const { config } = require('./env');

function createKafka(clientId) {
  const cfg = config();
  return new Kafka({
    clientId,
    brokers: cfg.kafkaBrokers,
    connectionTimeout: 10_000,
    retry: { retries: 8 },
  });
}

async function ensureTradeTopic(kafka) {
  const admin = kafka.admin();
  await admin.connect();
  try {
    await admin.createTopics({
      waitForLeaders: true,
      topics: [{ topic: 'trade.events', numPartitions: 1, replicationFactor: 1 }],
    });
  } finally {
    await admin.disconnect();
  }
}

module.exports = { createKafka, ensureTradeTopic };

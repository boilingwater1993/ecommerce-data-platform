const { createClient } = require('@clickhouse/client');
const { config } = require('./env');

function createClickHouse() {
  const cfg = config();
  return createClient({
    url: cfg.clickhouseUrl,
    username: cfg.clickhouseUser,
    password: cfg.clickhousePassword,
    database: cfg.clickhouseDatabase,
    request_timeout: 60_000,
  });
}

function isMissingTable(error) {
  const message = String(error && (error.message || error));
  return message.includes('UNKNOWN_TABLE') || message.includes('Code: 60') || message.includes("doesn't exist");
}

module.exports = { createClickHouse, isMissingTable };

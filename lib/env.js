const pg = require('pg');

pg.types.setTypeParser(20, (value) => Number(value));

function required(name, fallback) {
  const value = process.env[name] || fallback;
  if (!value) {
    throw new Error(`缺少环境变量 ${name}`);
  }
  return value;
}

function config() {
  return {
    databaseUrl: required('DATABASE_URL', 'postgres://app:app@localhost:5432/commerce'),
    kafkaBrokers: (process.env.KAFKA_BROKERS || 'localhost:19092').split(','),
    clickhouseUrl: process.env.CLICKHOUSE_URL || 'http://localhost:8123',
    clickhouseUser: process.env.CLICKHOUSE_USER || 'default',
    clickhousePassword: process.env.CLICKHOUSE_PASSWORD || 'clickhouse',
    clickhouseDatabase: process.env.CLICKHOUSE_DATABASE || 'warehouse',
    metricApiUrl: process.env.METRIC_API_URL || 'http://localhost:3001',
    metricsPath: process.env.METRICS_PATH || 'metrics/metrics.yaml',
    port: Number(process.env.PORT || 3000),
  };
}

module.exports = { config };

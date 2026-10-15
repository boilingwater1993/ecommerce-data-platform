#!/bin/sh
# 在仓库根目录拉起全链路：业务库、Kafka、ClickHouse、批处理、指标 API 和大屏。
set -eu
cd "$(dirname "$0")/.."

docker compose up -d --build

echo "等待业务服务就绪..."
ready=0
i=0
while [ "$i" -lt 60 ]; do
  if docker compose exec -T biz node -e "process.exit(0)"; then
    ready=1
    break
  fi
  i=$((i + 1))
  sleep 5
done
if [ "$ready" -ne 1 ]; then
  echo "业务服务未就绪" >&2
  exit 1
fi

docker compose exec -T biz node scripts/seed.js
docker compose exec -T batch node /app/warehouse/sync_ods.js
docker compose exec -T batch dbt build --project-dir /app/warehouse/dbt --profiles-dir /app/warehouse/dbt

echo "交易台 http://localhost:3000"
echo "经营看板 http://localhost:3002"
echo "对账示例: docker compose exec biz node scripts/reconcile.js <种子输出的统计日>"

#!/bin/sh
set -eu
cd /app
while true; do
  if node warehouse/sync_ods.js && dbt build --project-dir /app/warehouse/dbt --profiles-dir /app/warehouse/dbt; then
    echo "batch ok, sleep 24h"
    sleep 86400
  else
    echo "batch failed, retry in 60s"
    sleep 60
  fi
done

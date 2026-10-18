# 06 管道与事件契约

## Outbox 事件

`outbox.payload` 是 JSON，字段如下。`event_id` 等于 outbox 行的 id 字符串。`occurred_at` 是业务时间，不是投递时间。

公共字段：`event_id`、`event_type`、`occurred_at`、`order_id`、`user_id`、`channel`。

| event_type | 额外字段 | occurred_at 取自 |
|---|---|---|
| order.created | amount_cents, status=`created` | 下单时间 |
| order.cancelled | amount_cents, status=`cancelled` | 取消时间 |
| payment.succeeded | payment_id, amount_cents, paid_at | 支付时间 |
| refund.succeeded | refund_id, payment_id, amount_cents, refunded_at | 退款时间 |

Kafka topic：`trade.events`。key：`order_id` 的十进制字符串。value：上述 JSON。Header `event_type` 与正文一致，方便以后按类型分流。

Relay 规则：

1. 按 `id` 升序取 `published_at IS NULL` 的行，每批最多 100 条。
2. 生产成功后才把 `published_at` 设为当前时间。
3. 生产失败则停止本批并重试，避免跳号导致消费端长时间缺事件。
4. 空闲时每秒轮询一次。

rt-consumer 规则：

1. 消费组 `rt-payment`，手动提交。
2. `payment.succeeded` 写入 `rt_payment` 后提交位移。
3. `refund.succeeded` 写入 `rt_refund` 后提交位移。
4. 其他 `event_type` 直接提交位移。
5. 写入失败不提交，下次重放。`ReplacingMergeTree` 保证同一 `payment_id` 或 `refund_id` 最终一行。

## 批同步

脚本 `warehouse/sync_ods.js`：

1. 等待 PostgreSQL 与 ClickHouse。
2. 在 ClickHouse 建 ODS 表（若不存在）。
3. 对五张 ODS 表：读出业务库全量，`TRUNCATE` 后批量插入，并写同一 `synced_at`。
4. 订单、支付、退款的时间列转换成上海时区的 `DateTime64`。

全量覆盖适合第一期的演示数据量。增量水位是下一期的事，不改变 ODS 的列。

## dbt

项目目录 `warehouse/dbt`，profile 目标库 `warehouse`。

执行顺序由 dbt 依赖决定：

1. `dwd_trade_order`、`dwd_payment`、`dwd_refund` 依赖 ODS source。
2. `dws_trade_channel_1d` 依赖三张 DWD。
3. `ads_trade_overview_1d`、`ads_trade_channel_1d` 依赖 DWS。

物化方式为 `table`，每次批处理整表重建。模型里的度量列名与 `metrics/metrics.yaml` 的 `column` 一致。

## 调度

`batch` 容器启动后立即执行一次「同步 + `dbt build`」，然后每 24 小时重复。失败时打印日志并在 60 秒后重试当前轮，不跳过对账所需的重建。

手工补跑：

```bash
docker compose run --rm batch node /app/warehouse/sync_ods.js
docker compose run --rm batch dbt build --project-dir /app/warehouse/dbt --profiles-dir /app/warehouse/dbt
```

## 对账

`scripts/reconcile.js` 接收一个统计日 `YYYY-MM-DD`（上海日期）：

- 左边：业务库该支付日的支付成功金额合计。
- 右边：指标 API `GET /api/offline?date=` 返回的 `pay_amount_cents`。
- 两边相等则退出码 0，否则退出码 1，并打印差额。

对账只比较 T+1 支付金额，不比较实时层。实时层用「支付后流水出现」做验收。种子数据生成的历史日都可以对账；当天如果批处理还没跑，对账会失败并说明 ADS 没有该日。

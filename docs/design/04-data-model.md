# 04 数据模型

金额均为分。时间在 PostgreSQL 使用 `timestamptz`，在 ClickHouse 使用 `DateTime64(3, 'Asia/Shanghai')`。统计日是该时区下的自然日。

## 业务库

详见 `apps/biz/sql/001_init.sql`。要点：

- `orders.amount_cents`：买家这一单应付金额，等于明细合计。
- `orders.channel`：成交渠道，枚举 `app` / `h5` / `mini_program`。
- `orders.status`：`created` 未支付，`paid` 已支付（含部分退款），`refunded` 已全额退款，`cancelled` 支付前取消。
- `payments.order_id` 唯一：一笔订单一笔支付。
- `outbox.published_at`：Relay 确认 Kafka 写入的时间，空表示待投递。

## 实时层

`rt_payment`：支付成功事件的可重放明细。粒度是一笔支付。引擎 `ReplacingMergeTree(ingested_at)`，排序键 `payment_id`，重复投递保留后写入的一行。

`rt_refund`：退款成功事件的可重放明细。粒度是一笔退款，按退款成功时间归属，不回写原支付日。引擎和去重方式与 `rt_payment` 相同，排序键是 `refund_id`。列包括 `event_id`、`refund_id`、`payment_id`、`order_id`、`user_id`、`channel`、`amount_cents`、`refunded_at`、`ingested_at`。

| 列 | 含义 |
|---|---|
| event_id | Outbox 事件 id，字符串 |
| payment_id | 业务库支付主键 |
| order_id | 业务库订单主键 |
| user_id | 买家 |
| channel | 下单渠道 |
| amount_cents | 本笔支付金额 |
| paid_at | 支付成功时间 |
| ingested_at | 进入实时层的时间 |

查询今日支付金额和支付订单数时对 `payment_id` 去重后再汇总。

## ODS

每次批处理全量覆盖。表与业务库同构，并增加 `synced_at`（本批同步时间）。

- `ods_users`：买家快照
- `ods_orders`：订单快照，含取消时间
- `ods_order_items`：商品行快照。第一期不进入指标，保留是为了订单金额可回溯
- `ods_payments`：支付成功快照
- `ods_refunds`：退款成功快照

ODS 不做口径过滤，取消单和未支付单都保留。

## DWD

粒度与清洗规则：

- `dwd_trade_order`：一行一单。增加 `order_date`（下单日）和 `is_cancelled`。不过滤取消单。
- `dwd_payment`：一行一笔支付。带上订单渠道和 `pay_date`（支付日）。
- `dwd_refund`：一行一笔退款。带上订单渠道和 `refund_date`（退款成功日）。

日期都按 `Asia/Shanghai` 截断。支付、退款的渠道来自订单，不在支付表上另存一份可变口径。

## DWS

`dws_trade_channel_1d`：粒度是统计日 + 渠道。同一天的下单、支付、退款按各自业务时间归日，再按渠道拼成一行。某渠道当天只有退款、没有下单时，该行仍然存在。

可加列：

| 列 | 含义 |
|---|---|
| gmv_cents | 该日该渠道未取消订单的下单金额 |
| order_cnt | 该日该渠道未取消订单数 |
| pay_amount_cents | 该日该渠道支付成功金额 |
| pay_order_cnt | 该日该渠道支付成功订单数 |
| refund_amount_cents | 该日该渠道退款成功金额 |

## ADS

- `ads_trade_overview_1d`：把 DWS 按统计日相加，粒度是一天。比率不在这里落地。
- `ads_trade_channel_1d`：与 DWS 同粒度，供渠道排行直接读取。

两张表都带 `built_at`，表示这批 dbt 的完成时间。指标 API 用它判断离线数据新鲜度。

## 主键与去重

| 表 | 主键 | 刷新 |
|---|---|---|
| rt_payment | payment_id | 追加，替换重复支付 |
| rt_refund | refund_id | 追加，替换重复退款 |
| ods_* | 业务主键 | 全量覆盖 |
| dwd_* | 业务主键 | dbt 重建表 |
| dws_trade_channel_1d | stat_date + channel | dbt 重建表 |
| ads_trade_overview_1d | stat_date | dbt 重建表 |
| ads_trade_channel_1d | stat_date + channel | dbt 重建表 |

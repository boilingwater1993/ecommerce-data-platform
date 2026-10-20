# 表结构

金额在所有库里都是整数分。PostgreSQL 的时间是 `timestamptz`，ClickHouse 的时间是 `DateTime64(3, 'Asia/Shanghai')`。统计日是上海时区的自然日。

业务库是交易事实的来源。分析查询不打这套库。比率（实收、客单价、支付转化率）不落表，由指标 API 按 `metrics/metrics.yaml` 计算。

## 业务库 PostgreSQL

脚本：`apps/biz/sql/001_init.sql`。

关系：一个买家有多张订单；一张订单有多行商品；一张订单最多一笔支付；一笔支付可以有多笔退款，退款合计不能超过支付金额。`outbox` 不挂外键，用 `aggregate_id` 记下订单 id。

### users

买家。第一期没有登录，交易台从这张表里选人。

| 列 | 含义 |
|---|---|
| id | 买家主键 |
| nickname | 页面上显示的买家称呼 |
| created_at | 这条买家记录的创建时间 |

### orders

一次购买意向。`amount_cents` 等于该订单商品行 `qty * price_cents` 之和。

| 列 | 含义 |
|---|---|
| id | 订单主键 |
| user_id | 买家，引用 `users.id` |
| channel | 成交渠道，只能是 `app`、`h5`、`mini_program` |
| status | `created` 未支付；`paid` 已支付，含部分退款；`refunded` 已全额退款；`cancelled` 支付前取消 |
| amount_cents | 本单应付金额，单位分 |
| created_at | 下单时间。GMV 和下单订单数按这个时间的上海日期归属 |
| cancelled_at | 支付前取消的时间。未取消为空 |

### order_items

订单金额由哪些商品构成。第一期指标不按商品拆，这张表用来回溯主单金额。

| 列 | 含义 |
|---|---|
| id | 商品行主键 |
| order_id | 所属订单，引用 `orders.id` |
| sku | 商品编码 |
| category | 商品类目 |
| qty | 件数，必须大于 0 |
| price_cents | 单件价格，单位分 |

### payments

支付成功记录。写入即成功，没有待支付状态。`order_id` 唯一，保证一笔订单一笔支付。

| 列 | 含义 |
|---|---|
| id | 支付主键 |
| order_id | 被支付的订单，引用 `orders.id` |
| amount_cents | 实际支付金额，单位分，等于订单应付金额 |
| status | 固定为 `succeeded` |
| paid_at | 支付成功时间。支付金额和支付订单数按这个时间的上海日期归属 |

### refunds

退款成功记录。同一订单可以多笔，允许部分退。写入即成功。

| 列 | 含义 |
|---|---|
| id | 退款主键 |
| payment_id | 被退的支付，引用 `payments.id` |
| order_id | 被退的订单，引用 `orders.id` |
| amount_cents | 本次退款金额，单位分 |
| status | 固定为 `succeeded` |
| refunded_at | 退款成功时间。退款金额按这个时间的上海日期归属，不改原支付日 |

### outbox

已经和业务变更一起提交、但还没确认送到 Kafka 的交易事件。

| 列 | 含义 |
|---|---|
| id | 事件主键。事件正文里的 `event_id` 就是这个 id |
| aggregate_type | 聚合类型。第一期固定为订单 |
| aggregate_id | 订单 id 的文本 |
| event_type | `order.created`、`order.cancelled`、`payment.succeeded`、`refund.succeeded` |
| payload | 事件正文 |
| created_at | 事件写入时间 |
| published_at | Relay 确认 Kafka 写入的时间。空表示还待投递 |

## 实时层 ClickHouse

由 `apps/rt-consumer` 写入。引擎都是 `ReplacingMergeTree(ingested_at)`：同一业务主键重复投递时，保留最后写入的一行。查询今日金额时要先按主键取最新一行再汇总。

### rt_payment

支付成功的实时明细。粒度是一笔支付。排序键 `payment_id`。只收 `payment.succeeded`。

| 列 | 含义 |
|---|---|
| event_id | Outbox 事件 id |
| payment_id | 业务库支付主键，去重键 |
| order_id | 业务库订单主键 |
| user_id | 买家 |
| channel | 下单渠道 |
| amount_cents | 本笔支付金额，单位分 |
| paid_at | 支付成功时间 |
| ingested_at | 进入实时层的时间 |

### rt_refund

退款成功的实时明细。粒度是一笔退款，按退款成功时间归属，不回写原支付日。排序键 `refund_id`。只收 `refund.succeeded`。

| 列 | 含义 |
|---|---|
| event_id | Outbox 事件 id |
| refund_id | 业务库退款主键，去重键 |
| payment_id | 业务库支付主键 |
| order_id | 业务库订单主键 |
| user_id | 买家 |
| channel | 下单渠道 |
| amount_cents | 本次退款金额，单位分 |
| refunded_at | 退款成功时间 |
| ingested_at | 进入实时层的时间 |

## ODS

批同步从业务库全量覆盖进来，取消单和未支付单都保留，不做口径过滤。每张表比业务表多一列 `synced_at`，表示这一批的同步时间。主键沿用业务主键。

| 表 | 业务含义 | 来源 |
|---|---|---|
| ods_users | 买家贴源快照 | `users` |
| ods_orders | 订单贴源快照，含未支付和已取消 | `orders` |
| ods_order_items | 商品行贴源快照。第一期不参与指标，用来回溯主单金额 | `order_items` |
| ods_payments | 支付成功贴源快照 | `payments` |
| ods_refunds | 退款成功贴源快照 | `refunds` |

`outbox` 不进入 ODS。

## DWD

一行一笔业务事实。日期按上海时区从对应时间截出来。支付和退款的渠道取自订单，不在支付表或退款表上另存一份。

### dwd_trade_order

交易订单明细。取消单保留，用 `is_cancelled` 决定是否计入 GMV。排序键 `order_id`。

| 列 | 含义 |
|---|---|
| order_id | 订单主键 |
| user_id | 买家 |
| channel | 成交渠道 |
| status | 订单状态，取值同业务库 |
| amount_cents | 本单应付金额，单位分 |
| created_at | 下单时间 |
| cancelled_at | 支付前取消时间，未取消为空 |
| order_date | 下单日。GMV 和下单订单数按这一天归属 |
| is_cancelled | 1 表示已取消，不计入 GMV 和下单订单数；0 表示计入 |

### dwd_payment

支付成功明细。排序键 `payment_id`。

| 列 | 含义 |
|---|---|
| payment_id | 支付主键 |
| order_id | 订单主键 |
| user_id | 买家 |
| channel | 订单上的成交渠道 |
| amount_cents | 支付金额，单位分 |
| paid_at | 支付成功时间 |
| pay_date | 支付日。支付金额和支付订单数按这一天归属 |

### dwd_refund

退款成功明细。排序键 `refund_id`。退款按退款成功日归属，不回写原支付日。

| 列 | 含义 |
|---|---|
| refund_id | 退款主键 |
| payment_id | 支付主键 |
| order_id | 订单主键 |
| channel | 订单上的成交渠道 |
| amount_cents | 本次退款金额，单位分 |
| refunded_at | 退款成功时间 |
| refund_date | 退款日。退款金额按这一天归属 |

## DWS 与 ADS

`dws_trade_channel_1d` 的粒度是统计日加渠道。同一天的下单、支付、退款按各自的业务日归集，再拼成一行。某渠道当天只有退款、没有下单时，这一行仍然在。

| 列 | 含义 |
|---|---|
| stat_date | 统计日 |
| channel | 成交渠道 |
| gmv_cents | 该日该渠道未取消订单的下单金额 |
| order_cnt | 该日该渠道未取消订单数 |
| pay_amount_cents | 该日该渠道支付成功金额 |
| pay_order_cnt | 该日该渠道支付成功订单数 |
| refund_amount_cents | 该日该渠道退款成功金额 |

`ads_trade_overview_1d` 把上面的度量按统计日加总，粒度是一天，供概览、趋势和离线对账读取。`ads_trade_channel_1d` 与 DWS 同粒度，供渠道排行读取。两张表都多一列 `built_at`，表示这批 dbt 的完成时间。

实收、客单价、支付转化率不在这三张表里。实收是支付金额减去退款金额；客单价是支付金额除以支付订单数；支付转化率是支付订单数除以下单订单数。

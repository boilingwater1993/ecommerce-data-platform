# 07 指标服务与大屏

大屏、对账脚本以及以后的 Superset 都通过指标 API 取已定义指标。API 读取 `metrics/metrics.yaml`，不在代码里另写一套指标名称。

## 接口

基址 `http://localhost:3001`。金额字段同时给 `*_cents` 和 `*_yuan`（元，两位小数的数字）。

### GET /api/overview

返回今日实时支付，以及离线指标块。

```json
{
  "timezone": "Asia/Shanghai",
  "today": "2026-10-14",
  "realtime": {
    "date": "2026-10-14",
    "freshness": "realtime",
    "pay_amount_cents": 0,
    "pay_order_cnt": 0,
    "refund_amount_cents": 0,
    "net_amount_cents": 0
  },
  "offline": {
    "date": "2026-10-13",
    "requested_date": "2026-10-14",
    "fallback": true,
    "freshness": "t+1",
    "built_at": "2026-10-14T00:30:00+08:00",
    "gmv_cents": 0,
    "order_cnt": 0,
    "pay_amount_cents": 0,
    "pay_order_cnt": 0,
    "refund_amount_cents": 0,
    "net_amount_cents": 0,
    "aov_cents": null,
    "pay_conversion_rate": null
  },
  "yesterday": {
    "date": "2026-10-13",
    "available": true,
    "freshness": "t+1"
  }
}
```

`yesterday` 的度量字段与 `offline` 相同。昨天没有 ADS 行时 `available: false`，度量字段省略。

### GET /api/trend?days=7

截至最近一个已产出统计日，向前 `days` 天（默认 7，最大 31）。来源 `ads_trade_overview_1d`。每天包含 YAML 中的可加列，以及 API 计算的实收、客单价、支付转化率。没有数据的日期补 0，比率为 `null`。

### GET /api/channels?date=YYYY-MM-DD

该统计日各渠道的 GMV、支付金额、实收，按支付金额降序。`date` 缺省时用最近一个已产出日。来源 `ads_trade_channel_1d`。

### GET /api/payments/recent?limit=20

实时层最近支付，按 `paid_at` 降序。`limit` 默认 20，最大 100。字段：`payment_id`、`order_id`、`channel`、`amount_cents`、`paid_at`。若该支付在今天有退款，另给 `refunded_cents`，金额是今日退款合计。

### GET /api/offline?date=YYYY-MM-DD

单日离线指标，不做“回退到上一天”。该日没有 ADS 行时返回 404。对账脚本使用这个接口。

### GET /api/health

返回 `{ "ok": true }`。

## 比率计算

API 启动时加载 YAML。对 `formula.type = difference` 的指标做减法，对 `formula.type = ratio` 的指标做除法。除法分母为 0 时结果为 `null`。客单价结果单位仍是分，四舍五入到整数分；转化率保留 4 位小数。

## 大屏模块

一页，只请求上述接口，每 5 秒刷新实时部分（overview 的 realtime 与支付流水），每 60 秒刷新趋势和渠道。

| 模块 | 接口 | 展示 |
|---|---|---|
| 今日支付 | `/api/overview` 的 `realtime` | 支付金额、支付订单数、退款金额、实收，标注「实时」和日期。支付金额不因退款减少 |
| 离线经营 | `/api/overview` 的 `offline` | GMV、实收、客单价、支付转化率。若 `fallback`，标题写实际统计日，并注明不是今日 |
| 昨日 | `/api/overview` 的 `yesterday` | 同一组离线指标。未产出时显示「昨日尚未产出」 |
| 近 7 日趋势 | `/api/trend?days=7` | 折线：GMV 与支付金额 |
| 渠道排行 | `/api/channels` | 按支付金额排序的渠道列表 |
| 支付流水 | `/api/payments/recent` | 时间、订单、渠道、金额。今天有退款时，金额旁标出已退金额 |

渠道显示名：`app` → App，`h5` → H5，`mini_program` → 小程序。

## 错误

下游 ClickHouse 不可用时，接口返回 503 和 `{ "error": "warehouse_unavailable" }`。大屏保留上一帧数据，并显示获取失败。

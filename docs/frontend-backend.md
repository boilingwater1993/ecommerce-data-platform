# 前后端关系

这个项目有两个页面，各自只访问自己的后端。交易台不读指标，经营看板不写订单。

```text
交易台 :3000  -->  业务服务 :3000  -->  PostgreSQL
                                      |
                                      v
                                    Outbox --> Relay --> Kafka
                                                         |
                         +-------------------------------+
                         v                               v
              rt-consumer --> ClickHouse 实时层     批同步 --> ODS --> dbt --> ADS
                                         \                        /
                                          --> 指标 API :3001 <----
                                                    ^
                                                    |
                                          经营看板 :3002
```

## 交易台

页面是 `apps/biz/public/index.html`，由 `apps/biz/server.js` 在 3000 端口同时提供页面和接口。浏览器只请求同源的 `/api/*`，不访问 ClickHouse，也不访问指标 API。

| 页面动作 | 接口 | 写入 |
|---|---|---|
| 打开页面，加载买家和最近订单 | `GET /api/users`、`GET /api/orders` | 不写 |
| 下单 | `POST /api/orders` | `orders`、`order_items`，以及 `order.created` |
| 支付 | `POST /api/orders/:id/pay` | `payments`，订单改为已支付，以及 `payment.succeeded` |
| 支付前取消 | `POST /api/orders/:id/cancel` | 订单改为已取消，以及 `order.cancelled` |
| 退款（金额按元输入，提交前换成分） | `POST /api/orders/:id/refund` | `refunds`；退完则订单改为已退完，以及 `refund.succeeded` |

下单、取消、支付、退款都在同一个数据库事务里写业务表和 `outbox`。业务服务到此为止，不负责把事件送进 Kafka。

## 经营看板

页面是 `apps/dashboard/public/index.html`，由 `apps/dashboard/server.js` 在 3002 端口提供。这个进程只做两件事：托管页面，以及用 `/config.js` 告诉页面指标 API 的地址（默认 `http://localhost:3001`）。它不查询 PostgreSQL 或 ClickHouse。

页面每 5 秒刷新今日数字和支付流水，每 60 秒刷新趋势和渠道排行。全部来自指标 API：

| 看板上的块 | 接口 | 数据从哪来 |
|---|---|---|
| 今日支付金额、支付订单数、退款金额、实收 | `GET /api/overview` 的 `realtime` | 当天 `rt_payment`、`rt_refund`。实收由指标定义计算，不另写公式 |
| 离线经营、昨日 | `GET /api/overview` 的 `offline`、`yesterday` | `ads_trade_overview_1d`。当天批次还没有时，离线块标明实际统计日，不能当成今日 |
| 近 7 日趋势 | `GET /api/trend?days=7` | `ads_trade_overview_1d` |
| 渠道排行 | `GET /api/channels` | `ads_trade_channel_1d` |
| 支付流水 | `GET /api/payments/recent` | `rt_payment`；该支付今天有退款时带上已退金额 |

指标 API 只读 ClickHouse 和 `metrics/metrics.yaml`。对账脚本 `scripts/reconcile.js` 也读这个 API 的 `GET /api/offline`，不读看板页面。

## 两边怎么接到一起

交易台写入的支付和退款，要过两段不同速度的链路才会出现在看板上。

- 准实时：Relay 把未投递的 `outbox` 发到 Kafka 主题 `trade.events`。`payment.succeeded` 进入 `rt_payment`，`refund.succeeded` 进入 `rt_refund`。今日卡和支付流水读这两张表，所以退款后几秒内退款金额和实收会变，支付金额不扣退款。
- T+1：批同步把业务表全量拷进 ODS，dbt 产出 DWD、DWS、ADS。趋势、渠道排行、离线经营和昨日读 ADS。今天在交易台发生的支付和退款，不会改这些历史块。

口径、事件字段和接口字段见 `docs/design/`。表和列见 `docs/tables.md`。

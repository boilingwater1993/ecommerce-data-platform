# 01 总览

本文档定义电商数据中台第一期的目标、边界和验收方式。后续文档和代码都以这里的决定为准。

## 目标

打通一条从业务系统到指标展示的链路：

1. 业务页可以下单、支付、退款。
2. 支付成功在事务内写入 Outbox，再进入 Kafka，准实时出现在经营大屏。
3. 每日批处理把业务库快照同步到 ODS，由 dbt 产出 DWD、DWS、ADS。
4. 经营大屏只读指标 API，不直连业务库或 ClickHouse。

架构按企业中台来写：贴源、明细、汇总、应用分层，指标口径只有一份。第一期只实现电商交易这一个主题。

## 第一期运行的组件

| 组件 | 职责 |
|---|---|
| PostgreSQL | 业务库，含 Outbox |
| 业务服务 `apps/biz` | 下单、支付、退款页面和 API |
| Relay `apps/relay` | 把已提交的 Outbox 投递到 Kafka |
| Kafka | 交易事件总线，topic 为 `trade.events` |
| 实时消费 `apps/rt-consumer` | 把 `payment.succeeded` 写入 `rt_payment`，把 `refund.succeeded` 写入 `rt_refund` |
| ClickHouse | ODS、明细、汇总、应用层和实时支付明细 |
| 批同步 + dbt | T+1 快照入 ODS，再按层建模 |
| 指标 API `apps/metric-api` | 按 `metrics/metrics.yaml` 对外提供指标 |
| 经营大屏 `apps/dashboard` | 一页看板 |

本机用 Docker Compose 一次拉起。统计时区为 `Asia/Shanghai`。金额在库内用分（整数），展示时转成元。

## 第一期明确不做

- 不安装 Debezium。接入方式按 CDC 设计，实现用 Outbox，事件契约可原样换成 CDC。
- 不安装 Superset。BI 的位置、数据集和与指标层的关系写在架构文档里，下一期再装。
- 不安装 Dagster。本期用批处理容器里的定时命令充当调度器，文档里保留 Dagster 的接替位置。
- 不安装 Cube。语义层用 `metrics/metrics.yaml` 加自研指标 API。
- 不做登录、主题权限、血缘产品化和指标字典页面。
- 不做对账页面。对账是可重复执行的 `scripts/reconcile.js`。

## 验收

- 种子数据包含三个渠道，以及未支付、已取消、已支付、已退款订单。
- 对某一历史日，业务库支付成功金额与指标 API 的 T+1 支付金额一致。
- 在业务页完成一笔支付后，大屏支付流水和今日支付金额在不刷新批处理的情况下更新。
- GMV 含未支付、不含已取消；已支付再退款的订单仍计入 GMV，实收则扣掉退款。

## 如何运行

在仓库根目录执行：

```bash
docker compose up -d --build
docker compose exec biz node scripts/seed.js
docker compose exec batch node /app/warehouse/sync_ods.js
docker compose exec batch dbt build --project-dir /app/warehouse/dbt --profiles-dir /app/warehouse/dbt
docker compose exec biz node scripts/reconcile.js <种子输出的统计日>
```

业务页是 `http://localhost:3000`，经营大屏是 `http://localhost:3002`。种子数据停在昨天，今天的支付靠业务页产生，用来验收准实时。

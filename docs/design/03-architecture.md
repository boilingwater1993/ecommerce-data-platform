# 03 架构

## 分层

```text
业务系统 PostgreSQL
    -> Outbox / Relay -> Kafka trade.events
                          -> 实时消费 -> ClickHouse rt_payment、rt_refund
    -> T+1 快照同步 -> ODS
                          -> dbt DWD -> DWS -> ADS
实时层 + ADS -> 指标 API（口径来自 metrics/metrics.yaml）
指标 API -> 经营大屏
```

| 层 | 存什么 | 谁写入 | 刷新 |
|---|---|---|---|
| 业务库 | 交易与 Outbox | 业务服务 | 操作当时 |
| 实时层 `rt_payment`、`rt_refund` | 支付成功明细、退款成功明细 | rt-consumer | 秒级 |
| ODS | 业务表全量快照 | 批同步 | T+1，本期每次全量覆盖 |
| DWD | 订单、支付、退款明细，已对齐时区 | dbt | 随批处理 |
| DWS | 按统计日 + 渠道的可加总度量 | dbt | 随批处理 |
| ADS | 按统计日的主题宽表，供指标 API | dbt | 随批处理 |
| 指标层 | 指标定义与查询结果 | 指标 API 读取 YAML 和数仓 | 查询时 |

指标层是口径的唯一出口。dbt 模型里的列名与 YAML 中的度量列对齐，但大屏不直接读这些表。

## 组件职责

- **业务服务**：校验状态机，在一个事务中写业务表和 Outbox。提供简单页面。
- **Relay**：按 `id` 顺序读取 `published_at IS NULL` 的 Outbox，写入 Kafka 后回填 `published_at`。只投递已提交事务，因此不会发出回滚前的事件。
- **Kafka**：单机、Kafka 协议兼容的 broker。主题 `trade.events`，消息 key 为 `order_id`，保证同一订单有序。
- **rt-consumer**：消费组 `rt-payment`。投影 `payment.succeeded` 和 `refund.succeeded`。其他事件提交位移后忽略，契约仍保留，供以后做实时 GMV。
- **批同步**：从 PostgreSQL 全量读取五张业务表，覆盖写入 ClickHouse ODS。
- **dbt**：以 ODS 为 source，重建 DWD、DWS、ADS。
- **调度器**：批处理容器启动时先跑一轮，之后每 24 小时跑一轮。这是 Dagster 上线前的调度器，不负责任务编排 UI。
- **指标 API**：概览、趋势、渠道、支付流水。比率类指标在 API 内按 YAML 的分子分母计算。
- **经营大屏**：只请求指标 API。

## CDC 替换点

本期事件来源是 Outbox，不是数据库日志。替换成 Debezium 时保持不变的部分：

- topic 名 `trade.events`
- 事件类型：`order.created`、`order.cancelled`、`payment.succeeded`、`refund.succeeded`
- 消息 key：`order_id`
- 正文里的业务字段（见管道文档）

替换时去掉 Relay，由 Debezium 从 PostgreSQL WAL 生产同等事件。rt-consumer 不改投影逻辑。批同步不依赖 Outbox，CDC 上线后仍然保留，因为离线分层以业务表快照为准。

## 下一期组件的位置

- **Dagster**：替代批处理容器，管理「同步 ODS → dbt → 对账」依赖和失败重跑。任务边界与现在的三步一致。
- **Superset**：连接指标 API 的结果表，或只读 ADS。数据集不得重新书写 GMV、实收公式。自助分析使用 ADS 已落地的列。
- **Cube**：若引入，导入 `metrics/metrics.yaml` 的同一批指标，不另起口径。

## 运行拓扑

Compose 网络内的服务名：`postgres`、`kafka`、`clickhouse`、`biz`、`relay`、`rt-consumer`、`batch`、`metric-api`、`dashboard`。

对外端口：业务页 3000，指标 API 3001，大屏 3002，PostgreSQL 5432，ClickHouse HTTP 8123，Kafka 外部监听 19092。

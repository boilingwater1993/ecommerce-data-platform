# 电商数据中台演示

一条电商交易链路：业务页下单、支付、退款，Outbox 进入 Kafka 做支付准实时，dbt 做 T+1 分层，指标 API 供经营大屏使用。页面和接口的对应关系在 `docs/frontend-backend.md`，表和字段在 `docs/tables.md`，指标口径在 `docs/design/`。

## 直接部署

需要 Docker Compose。在仓库根目录执行：

```bash
sh scripts/bootstrap.sh
```

脚本会依次执行：

```bash
docker compose up -d --build
docker compose exec biz node scripts/seed.js
docker compose exec batch node /app/warehouse/sync_ods.js
docker compose exec batch dbt build --project-dir /app/warehouse/dbt --profiles-dir /app/warehouse/dbt
```

启动后：

- 交易台：http://localhost:3000
- 经营看板：http://localhost:3002

种子数据停在昨天。今天的支付在交易台产生，用来看准实时。对账某一历史日：

```bash
docker compose exec biz node scripts/reconcile.js <种子输出的统计日>
```

## 文档

- [前后端关系](docs/frontend-backend.md)：交易台和经营看板各自调哪个接口、写入或读取哪一层。
- [表结构](docs/tables.md)：业务库、实时层和数仓每张表的列，以及这些列的业务含义。
- [设计文档](docs/design/01-overview.md)：目标、业务过程、架构、数据模型、指标口径、管道和指标接口。

## 在 GitHub 上打开

仓库配有 Codespaces。在 GitHub 仓库页选择 **Code → Codespaces**，创建后会自动执行 `scripts/bootstrap.sh`，并转发 3000、3001、3002 端口。

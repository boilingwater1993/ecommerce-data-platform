-- 买家：订单的下单主体。第一期没有登录，页面从这张表里选人。
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  nickname TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE users IS '买家：可以被订单引用的下单主体';
COMMENT ON COLUMN users.nickname IS '页面展示用的买家称呼';

-- 交易主单：一次购买意向。金额是明细合计，单位为分。
CREATE TABLE IF NOT EXISTS orders (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id),
  channel TEXT NOT NULL CHECK (channel IN ('app', 'h5', 'mini_program')),
  status TEXT NOT NULL CHECK (status IN ('created', 'paid', 'cancelled', 'refunded')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ
);
COMMENT ON TABLE orders IS '交易主单：一次购买意向，金额为明细合计，单位分';
COMMENT ON COLUMN orders.channel IS '成交渠道，仅 app、h5、mini_program';
COMMENT ON COLUMN orders.status IS 'created 未支付，paid 已支付含部分退款，refunded 已全额退款，cancelled 支付前取消';
COMMENT ON COLUMN orders.amount_cents IS '本单应付金额，单位分，等于明细 qty 乘 price_cents 之和';
COMMENT ON COLUMN orders.cancelled_at IS '支付前取消的时间；未取消为空';

-- 订单商品行：说明主单金额由哪些商品构成。第一期指标不按商品拆。
CREATE TABLE IF NOT EXISTS order_items (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders (id),
  sku TEXT NOT NULL,
  category TEXT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0),
  price_cents BIGINT NOT NULL CHECK (price_cents > 0)
);
COMMENT ON TABLE order_items IS '订单商品行：主单金额的构成，跟随订单存在';
COMMENT ON COLUMN order_items.price_cents IS '单件价格，单位分';

-- 支付成功记录：一笔订单最多一笔，写入即成功。
CREATE TABLE IF NOT EXISTS payments (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL UNIQUE REFERENCES orders (id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  status TEXT NOT NULL CHECK (status = 'succeeded'),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE payments IS '支付成功记录：一笔订单一笔支付，没有中间态';
COMMENT ON COLUMN payments.amount_cents IS '实际支付金额，单位分，等于订单应付金额';
COMMENT ON COLUMN payments.paid_at IS '支付成功时间，支付金额按这个时间的上海日期归属';

-- 退款成功记录：同一订单可多笔，累计不得超过支付金额。
CREATE TABLE IF NOT EXISTS refunds (
  id BIGSERIAL PRIMARY KEY,
  payment_id BIGINT NOT NULL REFERENCES payments (id),
  order_id BIGINT NOT NULL REFERENCES orders (id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  status TEXT NOT NULL CHECK (status = 'succeeded'),
  refunded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE refunds IS '退款成功记录：针对已支付订单，允许部分退，写入即成功';
COMMENT ON COLUMN refunds.amount_cents IS '本次退款金额，单位分';
COMMENT ON COLUMN refunds.refunded_at IS '退款成功时间，退款金额按这个时间的上海日期归属';

-- 待投递事件：与业务变更在同一事务提交，Relay 确认写入 Kafka 后才填 published_at。
CREATE TABLE IF NOT EXISTS outbox (
  id BIGSERIAL PRIMARY KEY,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
COMMENT ON TABLE outbox IS '事务外盒：已提交但尚未确认投递到 Kafka 的交易事件';
COMMENT ON COLUMN outbox.payload IS '事件正文，event_id 与本行 id 一致';
COMMENT ON COLUMN outbox.published_at IS 'Relay 确认 Kafka 写入的时间，空表示待投递';

CREATE INDEX IF NOT EXISTS outbox_unpublished_id_idx ON outbox (id) WHERE published_at IS NULL;
CREATE INDEX IF NOT EXISTS payments_paid_at_idx ON payments (paid_at);

INSERT INTO users (nickname)
SELECT nickname
FROM (VALUES ('林夏'), ('周衡'), ('陈舟'), ('苏晚'), ('何川'), ('赵清'), ('吴宁'), ('郑雨')) AS v(nickname)
WHERE NOT EXISTS (SELECT 1 FROM users);

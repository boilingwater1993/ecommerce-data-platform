{{ config(
  materialized='table',
  engine='MergeTree()',
  order_by='(stat_date, channel)',
  post_hook="ALTER TABLE {{ this }} MODIFY COMMENT '交易日渠道汇总：下单、支付、退款按各自业务日归集后的可加度量'"
) }}

-- 同一统计日的下单、支付、退款不是同一批订单，按各自业务时间归日后再按渠道拼行。
WITH keys AS (
  SELECT order_date AS stat_date, channel FROM {{ ref('dwd_trade_order') }}
  UNION DISTINCT
  SELECT pay_date AS stat_date, channel FROM {{ ref('dwd_payment') }}
  UNION DISTINCT
  SELECT refund_date AS stat_date, channel FROM {{ ref('dwd_refund') }}
),
orders AS (
  SELECT
    order_date AS stat_date,
    channel,
    sumIf(amount_cents, is_cancelled = 0) AS gmv_cents,
    countIf(is_cancelled = 0) AS order_cnt
  FROM {{ ref('dwd_trade_order') }}
  GROUP BY stat_date, channel
),
pays AS (
  SELECT
    pay_date AS stat_date,
    channel,
    sum(amount_cents) AS pay_amount_cents,
    count() AS pay_order_cnt
  FROM {{ ref('dwd_payment') }}
  GROUP BY stat_date, channel
),
refunds AS (
  SELECT
    refund_date AS stat_date,
    channel,
    sum(amount_cents) AS refund_amount_cents
  FROM {{ ref('dwd_refund') }}
  GROUP BY stat_date, channel
)
SELECT
  k.stat_date AS stat_date,
  k.channel AS channel,
  ifNull(o.gmv_cents, 0) AS gmv_cents,
  ifNull(o.order_cnt, 0) AS order_cnt,
  ifNull(p.pay_amount_cents, 0) AS pay_amount_cents,
  ifNull(p.pay_order_cnt, 0) AS pay_order_cnt,
  ifNull(r.refund_amount_cents, 0) AS refund_amount_cents
FROM keys AS k
LEFT JOIN orders AS o ON k.stat_date = o.stat_date AND k.channel = o.channel
LEFT JOIN pays AS p ON k.stat_date = p.stat_date AND k.channel = p.channel
LEFT JOIN refunds AS r ON k.stat_date = r.stat_date AND k.channel = r.channel

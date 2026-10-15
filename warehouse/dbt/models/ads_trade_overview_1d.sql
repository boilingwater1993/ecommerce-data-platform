{{ config(
  materialized='table',
  engine='MergeTree()',
  order_by='(stat_date)',
  post_hook="ALTER TABLE {{ this }} MODIFY COMMENT '交易日经营宽表：按统计日加总渠道度量，供指标 API 读取，不含比率'"
) }}

-- 比率在指标 API 中按口径文件计算，避免这张表把客单价做成可加列。
SELECT
  stat_date,
  sum(gmv_cents) AS gmv_cents,
  sum(order_cnt) AS order_cnt,
  sum(pay_amount_cents) AS pay_amount_cents,
  sum(pay_order_cnt) AS pay_order_cnt,
  sum(refund_amount_cents) AS refund_amount_cents,
  now64(3) AS built_at
FROM {{ ref('dws_trade_channel_1d') }}
GROUP BY stat_date

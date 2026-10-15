{{ config(
  materialized='table',
  engine='MergeTree()',
  order_by='(stat_date, channel)',
  post_hook="ALTER TABLE {{ this }} MODIFY COMMENT '交易日渠道经营宽表：供渠道排行读取，度量与日渠道汇总一致'"
) }}

-- 与 DWS 同粒度，单独落地是为了指标 API 只读 ADS。
SELECT
  stat_date,
  channel,
  gmv_cents,
  order_cnt,
  pay_amount_cents,
  pay_order_cnt,
  refund_amount_cents,
  now64(3) AS built_at
FROM {{ ref('dws_trade_channel_1d') }}

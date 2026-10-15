{{ config(
  materialized='table',
  engine='MergeTree()',
  order_by='(refund_id)',
  post_hook="ALTER TABLE {{ this }} MODIFY COMMENT '退款成功明细：一行一笔退款，渠道取自订单，refund_date 为上海退款日'"
) }}

-- 退款成功明细。退款按退款成功日归属，不回写到原支付日。
SELECT
  r.id AS refund_id,
  r.payment_id AS payment_id,
  r.order_id AS order_id,
  o.channel AS channel,
  r.amount_cents AS amount_cents,
  r.refunded_at AS refunded_at,
  toDate(r.refunded_at) AS refund_date
FROM {{ source('ods', 'ods_refunds') }} AS r
INNER JOIN {{ source('ods', 'ods_orders') }} AS o ON r.order_id = o.id

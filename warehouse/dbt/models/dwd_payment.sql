{{ config(
  materialized='table',
  engine='MergeTree()',
  order_by='(payment_id)',
  post_hook="ALTER TABLE {{ this }} MODIFY COMMENT '支付成功明细：一行一笔支付，渠道取自订单，pay_date 为上海支付日'"
) }}

-- 支付成功明细。渠道不单独存放在支付表，避免和订单渠道出现两套口径。
SELECT
  p.id AS payment_id,
  p.order_id AS order_id,
  o.user_id AS user_id,
  o.channel AS channel,
  p.amount_cents AS amount_cents,
  p.paid_at AS paid_at,
  toDate(p.paid_at) AS pay_date
FROM {{ source('ods', 'ods_payments') }} AS p
INNER JOIN {{ source('ods', 'ods_orders') }} AS o ON p.order_id = o.id

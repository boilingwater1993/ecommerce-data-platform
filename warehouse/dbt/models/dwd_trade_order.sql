{{ config(
  materialized='table',
  engine='MergeTree()',
  order_by='(order_id)',
  post_hook="ALTER TABLE {{ this }} MODIFY COMMENT '交易订单明细：一行一笔订单，保留取消单，is_cancelled 标记是否计入 GMV'"
) }}

-- 交易订单明细：按下单时间转换成上海日期，取消单保留在明细里。
SELECT
  id AS order_id,
  user_id,
  channel,
  status,
  amount_cents,
  created_at,
  cancelled_at,
  toDate(created_at) AS order_date,
  if(status = 'cancelled', 1, 0) AS is_cancelled
FROM {{ source('ods', 'ods_orders') }}

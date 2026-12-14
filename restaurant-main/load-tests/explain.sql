-- Run against a staging copy with representative volumes and ANALYZE first.
EXPLAIN (ANALYZE,BUFFERS) SELECT id FROM public.orders ORDER BY created_at DESC LIMIT 100;
EXPLAIN (ANALYZE,BUFFERS) SELECT id FROM public.orders
WHERE table_id=1 AND status IN ('received','ready') ORDER BY created_at DESC;
EXPLAIN (ANALYZE,BUFFERS) SELECT id FROM public.order_items
WHERE order_id=(SELECT id FROM public.orders ORDER BY created_at DESC LIMIT 1);
EXPLAIN (ANALYZE,BUFFERS) SELECT order_id,amount_paise,refunded_paise
FROM public.bill_payments WHERE order_id=(SELECT id FROM public.orders ORDER BY created_at DESC LIMIT 1);
EXPLAIN (ANALYZE,BUFFERS) SELECT id FROM public.reviews ORDER BY created_at DESC LIMIT 6;
